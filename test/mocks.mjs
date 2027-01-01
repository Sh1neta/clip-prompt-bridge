// Tiny fake LM Studio and ComfyUI servers on random loopback ports, for tests and the demo.
import { createServer } from 'node:http';

export function serve(handler) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const call = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    calls.push(call);
    await handler(call, res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  })));
}

const json = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };

/** mode: 'good' | 'bad-rules' | 'invalid-json' | 'slow' | 'http-500'; reply overrides the answer text. */
export function fakeLm({ mode = 'good', reply } = {}) {
  return serve(async (call, res) => {
    if (call.url === '/api/v1/models/unload') return json(res, 200, { instance_id: 'fake-vision' });
    if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
    if (mode === 'http-500') return json(res, 500, { error: 'model crashed' });
    if (mode === 'invalid-json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"choices": [oops'); }
    const good = {
      prompt: 'An orange paper lantern hangs from a thin black string and sways gently from side to side. The cream background and the brown floor strip stay completely still. Static camera, no zoom.',
      motion: 'sways gently from side to side',
      still: ['cream background', 'brown floor strip'],
    };
    const bad = { prompt: 'The camera pans left as a bird suddenly appears and the lantern sways, then it spins.', motion: 'sways and spins', still: [] };
    const text = reply ?? '```json\n' + JSON.stringify(mode === 'bad-rules' ? bad : good) + '\n```';
    json(res, 200, { model: 'fake-vision', choices: [{ message: { role: 'assistant', content: text } }] });
  });
}

/** mode: 'good' | 'refuse' | 'invalid-json' */
export function fakeComfy({ mode = 'good' } = {}) {
  return serve((call, res) => {
    if (call.url === '/upload/image') return json(res, 200, { name: 'drawing.png', subfolder: '', type: 'input' });
    if (call.url === '/prompt') {
      if (mode === 'invalid-json') { res.writeHead(200); return res.end('<html>not json</html>'); }
      if (mode === 'refuse') return json(res, 400, { error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation' }, node_errors: { 3: { errors: ['missing model'] } } });
      return json(res, 200, { prompt_id: 'job-0001', number: 1, node_errors: {} });
    }
    json(res, 404, { error: 'not found' });
  });
}
