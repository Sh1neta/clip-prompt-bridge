// Runs the bridge once against the fake servers, so you can see it work without LM Studio or ComfyUI.
// Usage: node test/demo.mjs [good|bad-rules|invalid-json|slow]
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fakeLm, fakeComfy } from './mocks.mjs';

const mode = process.argv[2] || 'good';
const lm = await fakeLm({ mode }), comfy = await fakeComfy();
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const idea = 'lantern moves a bit in the wind';
console.log(`$ node bridge.mjs --image examples/lantern.png --idea "${idea}" --workflow examples/workflow.example.json   (fake LM Studio: ${mode})`);
const child = spawn(process.execPath, [at('../bridge.mjs'), '--image', at('../examples/lantern.png'), '--idea', idea,
  '--workflow', at('../examples/workflow.example.json'), '--lm', lm.url, '--comfy', comfy.url, '--timeout', '1000'], { stdio: 'inherit' });
child.on('close', async (code) => {
  console.log(`exit code ${code}`);
  await lm.close(); await comfy.close();
});
