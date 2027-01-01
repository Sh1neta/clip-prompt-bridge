import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAnswer, parseAnswer, parseArgs, assertLocal, fillWorkflow } from '../bridge.mjs';
import { fakeLm, fakeComfy } from './mocks.mjs';

const BRIDGE = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'cpb-'));
const IMAGE = join(dir, 'drawing.png');
const WF = join(dir, 'wf.json');
await writeFile(IMAGE, Buffer.from('89504e470d0a1a0a', 'hex'));
await writeFile(WF, JSON.stringify({ 1: { class_type: 'LoadImage', inputs: { image: '{{IMAGE}}' } }, 2: { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}' } } }));

function run(args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BRIDGE, ...args]);
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code, out, err, json: out ? JSON.parse(out) : null }));
  });
}
const base = (lm, comfy) => ['--image', IMAGE, '--idea', 'the lantern sways', '--workflow', WF, '--lm', lm.url, '--comfy', comfy.url];

async function withServers(lmOpts, comfyOpts, fn) {
  const lm = await fakeLm(lmOpts), comfy = await fakeComfy(comfyOpts);
  try { await fn(lm, comfy); } finally { await lm.close(); await comfy.close(); }
}

test('good model answer goes to ComfyUI with prompt and image filled in', () => withServers({}, {}, async (lm, comfy) => {
  const r = await run(base(lm, comfy));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json.source, 'model');
  assert.equal(r.json.prompt_id, 'job-0001');
  assert.equal(r.json.unloaded, true);
  const chat = JSON.parse(lm.calls.find((c) => c.url === '/v1/chat/completions').body);
  assert.match(chat.messages[1].content[1].image_url.url, /^data:image\/png;base64,/);
  const sent = JSON.parse(comfy.calls.find((c) => c.url === '/prompt').body).prompt;
  assert.match(sent[2].inputs.text, /sways gently/);
  assert.equal(sent[1].inputs.image, 'drawing.png');
  assert.ok(lm.calls.some((c) => c.url === '/api/v1/models/unload'));
  const upload = comfy.calls.find((c) => c.url === '/upload/image').body.toString('latin1');
  assert.ok(!upload.includes('overwrite')); // ComfyUI then renames instead of replacing a file of the user
}));

test('answer that breaks the rules falls back to the original idea', () => withServers({ mode: 'bad-rules' }, {}, async (lm, comfy) => {
  const r = await run(base(lm, comfy));
  assert.equal(r.code, 0);
  assert.equal(r.json.source, 'fallback');
  assert.equal(r.json.prompt, 'the lantern sways');
  assert.equal(r.json.unloaded, true); // ComfyUI needs the memory after a fallback, too
  assert.ok(r.json.reasons.some((x) => x.includes('camera')));
  assert.match(JSON.parse(comfy.calls.at(-1).body).prompt[2].inputs.text, /^the lantern sways$/);
}));

test('invalid JSON from LM Studio falls back', () => withServers({ mode: 'invalid-json' }, {}, async (lm, comfy) => {
  const r = await run(base(lm, comfy));
  assert.equal(r.json.source, 'fallback');
  assert.match(r.json.reasons[0], /invalid JSON/);
}));

test('model reply without JSON falls back', () => withServers({ reply: 'Sure! Here is a nice prompt about a lantern.' }, {}, async (lm, comfy) => {
  const r = await run(base(lm, comfy));
  assert.equal(r.json.source, 'fallback');
  assert.match(r.json.reasons[0], /no JSON/);
}));

test('HTTP error from LM Studio falls back', () => withServers({ mode: 'http-500' }, {}, async (lm, comfy) => {
  const r = await run(base(lm, comfy));
  assert.equal(r.json.source, 'fallback');
  assert.match(r.json.reasons[0], /HTTP 500/);
}));

test('LM Studio timeout falls back', () => withServers({ mode: 'slow' }, {}, async (lm, comfy) => {
  const r = await run([...base(lm, comfy), '--timeout', '300']);
  assert.equal(r.code, 0);
  assert.equal(r.json.source, 'fallback');
  assert.match(r.json.reasons[0], /timed out after 300 ms/);
}));

test('LM Studio offline falls back', () => withServers({}, {}, async (lm, comfy) => {
  await lm.close();
  const r = await run(base(lm, comfy));
  assert.equal(r.code, 0);
  assert.equal(r.json.source, 'fallback');
  assert.match(r.json.reasons[0], /ECONNREFUSED/);
}));

test('refused ComfyUI job exits 2 with the reason', () => withServers({}, { mode: 'refuse' }, async (lm, comfy) => {
  const r = await run(base(lm, comfy));
  assert.equal(r.code, 2);
  assert.match(r.err, /refused the job \(HTTP 400\): Prompt outputs failed validation/);
}));

test('invalid JSON from ComfyUI exits 2', () => withServers({}, { mode: 'invalid-json' }, async (lm, comfy) => {
  const r = await run(base(lm, comfy));
  assert.equal(r.code, 2);
  assert.match(r.err, /invalid JSON/);
}));

test('ComfyUI offline exits 2', () => withServers({}, {}, async (lm, comfy) => {
  await comfy.close();
  const r = await run(base(lm, comfy));
  assert.equal(r.code, 2);
  assert.match(r.err, /ECONNREFUSED/);
}));

test('remote addresses are refused unless --allow-remote', async () => {
  const r = await run(['--image', IMAGE, '--idea', 'x', '--workflow', WF, '--lm', 'http://192.168.1.5:1234']);
  assert.equal(r.code, 1);
  assert.match(r.err, /non-loopback/);
  assert.throws(() => assertLocal('http://example.com', false));
  assert.doesNotThrow(() => assertLocal('http://example.com', true));
  for (const u of ['http://localhost:1', 'http://127.0.0.1:1', 'http://[::1]:1', 'http://127.5.0.1']) assert.doesNotThrow(() => assertLocal(u, false));
});

test('dry run never contacts ComfyUI', () => withServers({}, {}, async (lm, comfy) => {
  const r = await run(['--image', IMAGE, '--idea', 'x', '--lm', lm.url, '--comfy', comfy.url, '--dry-run']);
  assert.equal(r.code, 0);
  assert.equal(comfy.calls.length, 0);
  assert.equal(r.json.prompt_id, undefined);
  assert.equal(r.json.unloaded, false);
}));

test('missing input and bad workflow are rejected', async () => {
  assert.equal((await run(['--idea', 'x', '--workflow', WF])).code, 1);
  const noPh = join(dir, 'noph.json');
  await writeFile(noPh, '{"1":{"class_type":"CLIPTextEncode","inputs":{"text":"fixed"}}}');
  const r = await run(['--image', IMAGE, '--idea', 'x', '--workflow', noPh]);
  assert.equal(r.code, 1);
  assert.match(r.err, /placeholder/);
  const only = async (name, nodes, re) => {
    const f = join(dir, name); await writeFile(f, '\uFEFF' + JSON.stringify(nodes));
    const x = await run(['--image', IMAGE, '--idea', 'x', '--workflow', f]); assert.equal(x.code, 1); assert.match(x.err, re);
  };
  const text = { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}' } };
  await only('noimage.json', { 1: text }, /\{\{IMAGE\}\}/);
  await only('comment.json', { _comment: '{{IMAGE}}', 1: text }, /_comment.*not a node/);
  assert.throws(() => parseArgs(['--dry-rum']), /unknown option --dry-rum/);
  assert.equal(parseArgs(['--lm', 'http://localhost:1234/v1/']).lm, 'http://localhost:1234');
});

test('camera, new-object and movement rules read the sentence, not single words', () => {
  const ans = (extra) => checkAnswer({ prompt: `A red kite tugs at its line above the hill. The hill, grass and clouds stay still. ${extra}`, motion: 'tugs at its line', still: ['hill'] });
  for (const fine of ['The camera does not move, pan or zoom.', 'Static camera without any kind of zoom or pan.', 'The frying pan stays still.', 'No new objects appear.', 'Fixed camera while the kite is in the air.', 'Nothing else moves.'])
    assert.deepEqual(ans(fine), [], fine);
  for (const move of ['The camera slowly moves closer.', 'The camera gently glides around the hill.', 'Smooth pan across the hill.', 'No zoom, the camera pans left.', 'The view slowly rotates.'])
    assert.ok(ans(move).some((e) => /camera movement/.test(e)), move);
  assert.ok(ans('The tree sways in the wind.').some((e) => /second movement/.test(e)));
  assert.ok(ans('No zoom. A bird appears.').some((e) => /new object/.test(e)));
});

test('JSON after braces in the reasoning is found', () => {
  assert.deepEqual(parseAnswer('I use {motion}. Answer: {"prompt":"x"}'), { prompt: 'x' });
});

test('checkAnswer rules', () => {
  const ok = { prompt: 'A red kite tugs at its line above the hill. The hill, grass and clouds stay still. Static camera.', motion: 'tugs at its line', still: ['hill'] };
  assert.deepEqual(checkAnswer(ok), []);
  const has = (ans, re) => assert.ok(checkAnswer({ ...ok, ...ans }).some((e) => re.test(e)), JSON.stringify(checkAnswer({ ...ok, ...ans })));
  has({ prompt: 'A kite tugs at its line.' }, /words/);
  has({ prompt: ok.prompt + ' word'.repeat(80) }, /words/);
  has({ motion: 'tugs and spins' }, /more than one/);
  has({ motion: 'floats' }, /does not contain/);
  has({ still: [] }, /stays still/);
  has({ prompt: ok.prompt.replace('Static camera.', 'Slow zoom in.') }, /camera movement/);
  assert.deepEqual(checkAnswer({ ...ok, prompt: ok.prompt + ' No zoom, without panning.' }), []);
  has({ prompt: ok.prompt + ' A bird appears.' }, /new object/);
  has({ prompt: ok.prompt + ' Then it falls.' }, /sequence/);
  has({ prompt: 'A red kite tugs at its line above the green hill near the old farm and its fence in the morning light today.' }, /what stays still/);
  assert.deepEqual(checkAnswer(null), ['answer is not a JSON object']);
});

test('parseAnswer and fillWorkflow', () => {
  assert.deepEqual(parseAnswer('text ```json\n{"a":1}\n``` more'), { a: 1 });
  assert.throws(() => parseAnswer('nothing'), /no JSON/);
  assert.deepEqual(fillWorkflow({ x: ['{{PROMPT}} / {{IMAGE}}', 3] }, 'p', 'i.png'), { x: ['p / i.png', 3] });
});
