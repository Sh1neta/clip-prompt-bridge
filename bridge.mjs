#!/usr/bin/env node
// clip-prompt-bridge: drawing + rough idea -> checked image-to-video prompt -> ComfyUI job.
// No dependencies. Needs Node 20+.
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULTS = {
  lm: 'http://127.0.0.1:1234',
  comfy: 'http://127.0.0.1:8188',
  timeout: 60000,
  minWords: 12,
  maxWords: 80,
};

const SYSTEM = `You write prompts for an image-to-video model. You get one drawing and a rough idea.
Answer with JSON only, no other text: {"prompt": "...", "motion": "...", "still": ["..."]}
Rules:
- "motion" is the ONE thing that moves, as one short clause (max 8 words, no "and").
- "still" lists what stays still (at least one item).
- "prompt" is 12 to 80 words, describes only things already in the drawing, contains the motion,
  says what stays still, and says the camera is static.
- Never move the camera (no pan, zoom, dolly, orbit, tilt, tracking).
- Never add new objects, people or text. Nothing appears, enters or emerges.`;

// Camera must stay locked. "pan" (a frying pan), "tilt" and "orbit" only count with a camera or a direction next to them.
const CAMERA_MOVES = /\b(zoom(s|ing|ed)?|doll(y|ies|ying)|panning|pans? (left|right|up|down|across)|(slow|gentle|smooth|quick|whip) pans?|(crane|tracking|orbit|tilt) shot|handheld|push(es)?[- ]in|pull(s)?[- ]back|(camera|view|shot|viewpoint) (?:(?!(?:as|while|when|stays?|remains?|is|static|fixed|locked|still)\b)\w+ ){0,3}(pans?|tilts?|tilting|orbits?|orbiting|mov(es?|ing)|follow(s|ing)?|rotat(es?|ing)|circl(es?|ing)|travel(s|ling|ing)?|fl(ies|ying)|drift(s|ing)?|shak(es?|ing)|glid(es?|ing)|track(s|ing)?|turn(s|ing)?|ris(es?|ing)|push(es|ing)?|pull(s|ing)?))\b/i;
// shortcut: a word list cannot prove no new object is added; it only catches the usual ways models add them.
const NEW_THINGS = /\b(appears?|appearing|enters?|entering|emerges?|emerging|materiali[sz]es?|spawns?|pops? up|suddenly|arrives?|new)\b/i;
const SEQUENCE = /\b(then|after that|afterwards|meanwhile|while also)\b/i;
// shortcut: a word list again; it catches a second movement only when the verb is on it.
const MOVEMENTS = /\b(sways?|spins?|rotates?|jumps?|flies|walks?|drifts?|floats?|bounces?|swings?|flickers?|rises?|turns?|blinks?|nods?|shakes?|rolls?|moves?|flaps?|wobbles?|slides?)\b/i;
// "no zoom", "without any pan or tilt", "nothing new appears" forbid something: drop that part up to the end of the clause.
const withoutNegated = (s) => s.replace(/\b(no|without|never|not|nor|nothing|none|don't|doesn't)\b.*?(?=[.;!?]|,\s*(?:the|a|an|then|but|and)\b|\bbut\b|$)/gis, ' ');
const STILL_WORDS = /\b(still|motionless|unmoving|does not move|do not move|stays?|remains?|static|fixed)\b/i;

const why = (e) => e.cause?.code || e.cause?.message || e.message;
const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;

/** Returns a list of broken rules; empty list means the answer is usable. */
export function checkAnswer(ans, opts = {}) {
  const { minWords = DEFAULTS.minWords, maxWords = DEFAULTS.maxWords } = opts;
  const errors = [];
  if (!ans || typeof ans !== 'object') return ['answer is not a JSON object'];
  const { prompt, motion, still } = ans;
  if (typeof prompt !== 'string' || !prompt.trim()) return ['missing "prompt"'];
  const n = words(prompt);
  if (n < minWords || n > maxWords) errors.push(`prompt has ${n} words, allowed ${minWords}-${maxWords}`);
  if (typeof motion !== 'string' || !motion.trim()) errors.push('missing "motion"');
  else {
    if (words(motion) > 8) errors.push('motion is longer than 8 words');
    if (/\band\b|[,;]/i.test(motion)) errors.push('motion describes more than one movement');
    if (!prompt.toLowerCase().includes(motion.trim().toLowerCase().replace(/[.!]$/, '')))
      errors.push('prompt does not contain the motion');
  }
  if (!Array.isArray(still) || !still.some((s) => typeof s === 'string' && s.trim()))
    errors.push('"still" must list what stays still');
  if (!STILL_WORDS.test(prompt)) errors.push('prompt does not say what stays still');
  if (SEQUENCE.test(prompt)) errors.push('prompt describes a sequence of movements');
  const said = withoutNegated(prompt);
  const cam = said.match(CAMERA_MOVES);
  if (cam) errors.push(`camera movement: "${cam[0]}"`);
  const neu = said.match(NEW_THINGS);
  if (neu) errors.push(`possible new object: "${neu[0]}"`);
  if (!cam && typeof motion === 'string') {
    const more = said.toLowerCase().replace(motion.trim().toLowerCase().replace(/[.!]$/, ''), ' ').match(MOVEMENTS);
    if (more) errors.push(`second movement: "${more[0]}"`);
  }
  return errors;
}

/** Pulls the first JSON object out of a model reply (models like to wrap it in ``` fences). */
export function parseAnswer(text) {
  if (typeof text !== 'string') throw new Error('reply has no text');
  const end = text.lastIndexOf('}') + 1;
  // reasoning models may write braces before the answer, so try every "{"
  for (let i = text.indexOf('{'); i >= 0 && i < end; i = text.indexOf('{', i + 1)) {
    try { return JSON.parse(text.slice(i, end)); } catch { /* next brace */ }
  }
  throw new Error('reply contains no JSON object');
}

export function assertLocal(url, allowRemote) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const local = host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
  if (!local && !allowRemote) throw new Error(`refusing non-loopback address ${url} (use --allow-remote)`);
}

async function http(url, init, timeout) {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  const text = await res.text();
  let body;
  try { body = (text && JSON.parse(text)) || {}; } catch { throw new Error(`${url} sent invalid JSON (HTTP ${res.status})`); }
  return { ok: res.ok, status: res.status, body };
}

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** Asks the vision model. Returns { prompt, source, reasons, model }. Never throws: falls back to the idea. */
export async function improvePrompt({ image, imageBytes, idea, lm, model, timeout }) {
  const fallback = (reasons, loaded = model || null) => ({ prompt: idea, source: 'fallback', reasons, model: loaded });
  try {
    const dataUrl = `data:${MIME[extname(image).toLowerCase()]};base64,${imageBytes.toString('base64')}`;
    const { ok, status, body } = await http(`${lm}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: model || undefined,
        temperature: 0.3,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: [
            { type: 'text', text: `Rough idea: ${idea}` },
            { type: 'image_url', image_url: { url: dataUrl } },
          ] },
        ],
      }),
    }, timeout);
    if (!ok) return fallback([`LM Studio answered HTTP ${status}`]);
    const loaded = body.model || model || null;
    let ans;
    try { ans = parseAnswer(body.choices?.[0]?.message?.content); } catch (e) { return fallback([`LM Studio: ${e.message}`], loaded); }
    const reasons = checkAnswer(ans);
    if (reasons.length) return fallback(reasons, loaded);
    return { prompt: ans.prompt.trim(), source: 'model', reasons: [], model: loaded };
  } catch (e) {
    return fallback([e.name === 'TimeoutError' ? `LM Studio timed out after ${timeout} ms` : `LM Studio: ${why(e)}`]);
  }
}

/** Best effort: ask LM Studio to unload the model so ComfyUI gets the graphics memory. */
export async function unloadModel({ lm, model, timeout }) {
  if (!model) return false;
  try {
    const r = await http(`${lm}/api/v1/models/unload`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instance_id: model }),
    }, Math.min(timeout, 10000));
    return r.ok;
  } catch { return false; }
}

/** Puts prompt and image name into every "{{PROMPT}}" / "{{IMAGE}}" string of the workflow. */
export function fillWorkflow(workflow, prompt, imageName) {
  const walk = (v) => {
    if (typeof v === 'string') return v.replaceAll('{{PROMPT}}', prompt).replaceAll('{{IMAGE}}', imageName);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(workflow);
}

export async function queueInComfy({ comfy, workflow, image, imageBytes, prompt, timeout }) {
  const form = new FormData();
  form.append('image', new Blob([imageBytes]), basename(image));
  const up = await http(`${comfy}/upload/image`, { method: 'POST', body: form }, timeout);
  if (!up.ok || !up.body.name) throw new Error(`ComfyUI refused the image upload (HTTP ${up.status})`);
  const imageName = up.body.subfolder ? `${up.body.subfolder}/${up.body.name}` : up.body.name;
  const job = await http(`${comfy}/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: fillWorkflow(workflow, prompt, imageName), client_id: 'clip-prompt-bridge' }),
  }, timeout);
  if (!job.ok || !job.body.prompt_id) {
    const why = job.body.error?.message || JSON.stringify(job.body.node_errors || job.body).slice(0, 300);
    throw new Error(`ComfyUI refused the job (HTTP ${job.status}): ${why}`);
  }
  return { prompt_id: job.body.prompt_id, image: imageName };
}

const HELP = `Usage: node bridge.mjs --image drawing.png --idea "rough idea" --workflow workflow_api.json [options]
  --lm URL          LM Studio server (default ${DEFAULTS.lm})
  --comfy URL       ComfyUI server (default ${DEFAULTS.comfy})
  --model ID        LM Studio model id (default: whatever is loaded)
  --timeout MS      per request (default ${DEFAULTS.timeout})
  --keep-model      do not unload the LM Studio model before ComfyUI gets the job
  --dry-run         improve the prompt only, do not contact ComfyUI (the model stays loaded)
  --allow-remote    allow addresses that are not loopback
Exit codes: 0 ok, 1 bad input, 2 ComfyUI error.`;

export function parseArgs(argv) {
  const flags = new Set(['keep-model', 'dry-run', 'allow-remote', 'help']), values = new Set(['image', 'idea', 'workflow', 'lm', 'comfy', 'model', 'timeout']);
  const out = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(.+)$/.exec(argv[i]);
    if (!m) throw new Error(`unexpected argument ${argv[i]}`);
    if (flags.has(m[1])) out[m[1]] = true;
    else if (!values.has(m[1])) throw new Error(`unknown option --${m[1]}`);
    else if (i + 1 < argv.length) out[m[1]] = argv[++i];
    else throw new Error(`--${m[1]} needs a value`);
  }
  out.timeout = Number(out.timeout);
  if (!(out.timeout > 0)) throw new Error('--timeout must be a positive number');
  out.lm = out.lm.replace(/\/+(v1\/*)?$/, '');
  out.comfy = out.comfy.replace(/\/+$/, '');
  return out;
}

export async function main(argv) {
  let a;
  try {
    a = parseArgs(argv);
    if (a.help) { console.log(HELP); return 0; }
    for (const k of ['image', 'idea', ...(a['dry-run'] ? [] : ['workflow'])]) if (!a[k]) throw new Error(`--${k} is required`);
    if (!MIME[extname(a.image).toLowerCase()]) throw new Error('--image must be a PNG, JPG or WebP file');
    assertLocal(a.lm, a['allow-remote']);
    if (!a['dry-run']) assertLocal(a.comfy, a['allow-remote']);
  } catch (e) { console.error(`error: ${e.message}\n\n${HELP}`); return 1; }

  let imageBytes, workflow;
  try {
    imageBytes = await readFile(a.image);
    if (!a['dry-run']) workflow = JSON.parse((await readFile(a.workflow, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (e) { console.error(`error: ${e.message}`); return 1; }
  if (workflow) {
    const bad = Object.entries(workflow).find(([, n]) => !n?.class_type);
    const missing = ['{{PROMPT}}', '{{IMAGE}}'].find((p) => !JSON.stringify(workflow).includes(p));
    if (bad) { console.error(`error: "${bad[0]}" in the workflow is not a node (no class_type); use ComfyUI's Export (API)`); return 1; }
    if (missing) { console.error(`error: workflow has no "${missing}" placeholder`); return 1; }
  }

  const result = await improvePrompt({ ...a, imageBytes });
  if (result.source === 'fallback') console.error(`note: using your original idea (${result.reasons.join('; ')})`);
  const out = { prompt: result.prompt, source: result.source, reasons: result.reasons, unloaded: false };
  // a dry run keeps the model, because the real run comes next
  if (result.model && !a['keep-model'] && !a['dry-run']) out.unloaded = await unloadModel({ ...a, model: result.model });

  if (!a['dry-run']) {
    try {
      Object.assign(out, await queueInComfy({ ...a, workflow, imageBytes, prompt: result.prompt }));
    } catch (e) {
      console.error(`error: ${e.name === 'TimeoutError' ? `ComfyUI timed out after ${a.timeout} ms` : e.cause ? `ComfyUI: ${why(e)}` : e.message}`);
      console.log(JSON.stringify(out, null, 2));
      return 2;
    }
  }
  console.log(JSON.stringify(out, null, 2));
  return 0;
}

// realpath: Node resolves links for import.meta.url but not for argv[1]
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
