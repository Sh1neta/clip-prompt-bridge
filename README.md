# clip-prompt-bridge

A small agent skill that turns **a drawing and a rough idea** into **a clean image-to-video
prompt**, then gives the job to **ComfyUI**. It uses a vision model that runs in
**LM Studio** on your own computer. It is one Node script with no dependencies.

```
drawing + "lantern moves a bit in the wind"
        |
        v
LM Studio (vision model)  ->  better prompt  ->  hard rule check
        |                                          | fails / offline / bad JSON
        |                                          v
        |                                   use your original idea
        v
unload model (free graphics memory)  ->  ComfyUI /upload/image  ->  ComfyUI /prompt
```

## Real output

Made with `npm run demo`, which runs the real script against the small fake servers in
`test/mocks.mjs` (no LM Studio or ComfyUI needed). The drawing is `examples/lantern.png`.

Good model answer:

```
$ node bridge.mjs --image examples/lantern.png --idea "lantern moves a bit in the wind" --workflow examples/workflow.example.json   (fake LM Studio: good)
{
  "prompt": "An orange paper lantern hangs from a thin black string and sways gently from side to side. The cream background and the brown floor strip stay completely still. Static camera, no zoom.",
  "source": "model",
  "reasons": [],
  "unloaded": true,
  "prompt_id": "job-0001",
  "image": "drawing.png"
}
exit code 0
```

Model breaks the rules, so your idea is used instead (`node test/demo.mjs bad-rules`):

```
note: using your original idea (motion describes more than one movement; prompt does not contain the motion; "still" must list what stays still; prompt does not say what stays still; prompt describes a sequence of movements; camera movement: "pans"; possible new object: "suddenly")
{
  "prompt": "lantern moves a bit in the wind",
  "source": "fallback",
  ...
}
```

Model too slow (`node test/demo.mjs slow`):

```
note: using your original idea (LM Studio timed out after 1000 ms)
```

## How to start

You need Node 20 or newer. Nothing to install.

1. In LM Studio, load a vision model and start the local server (port 1234).
2. In ComfyUI, build an image-to-video workflow and use **Export (API)**. In the saved JSON,
   write `{{IMAGE}}` where the input image file name goes and `{{PROMPT}}` where the
   positive prompt goes. `examples/workflow.example.json` shows the idea.
3. Try the prompt only:

   ```
   node bridge.mjs --image my-drawing.png --idea "the cat's tail swings" --dry-run
   ```

4. Send the job:

   ```
   node bridge.mjs --image my-drawing.png --idea "the cat's tail swings" --workflow my_workflow_api.json
   ```

Options: `--lm URL`, `--comfy URL`, `--model ID`, `--timeout MS` (default 60000),
`--keep-model`, `--dry-run`, `--allow-remote`. Run `node bridge.mjs --help`.

To use it as an agent skill, copy this folder into your skills folder. `SKILL.md` tells the
agent when and how to run it.

## How it works inside

- **Ask the model.** `POST /v1/chat/completions` (OpenAI format) with the drawing as a
  base64 data URL. The model must answer JSON: `{"prompt", "motion", "still"}`.
- **Check the answer** (`checkAnswer` in `bridge.mjs`): 12 to 80 words; `motion` is one
  short clause without "and" or commas and appears in the prompt; `still` is not empty and
  the prompt says what stays still; no "then" sequences; no second movement; no camera
  movement (forbidding it, like "no zoom", is allowed); no words that bring in new things
  ("appears", "enters", "suddenly", "new" ...).
- **Fall back.** Offline, timeout, HTTP error, invalid JSON or any broken rule: your
  original idea is sent unchanged, and `reasons` in the output says why.
- **Free graphics memory.** As soon as the model has answered, good or bad, it calls LM Studio's
  `POST /api/v1/models/unload` so the model leaves the GPU before ComfyUI starts.
  This is best effort: if your LM Studio version does not have this endpoint,
  `unloaded` is `false` and the job still goes out. A dry run leaves the model loaded.
  After a timeout it can only unload the model if you named it with `--model`.
- **Hand over.** Uploads the drawing with `POST /upload/image` (never overwriting a file), fills the placeholders in
  your workflow and queues it with `POST /prompt`. If ComfyUI refuses the job, the script
  prints ComfyUI's reason and exits with code 2.
- **Loopback only.** Any address that is not `localhost`, `127.x.x.x` or `::1` is refused
  unless you pass `--allow-remote`. Redirects are refused, so a local address cannot pass
  your drawing on to another computer.

## Tests

```
npm test
```

17 tests with `node --test`. They start fake LM Studio and ComfyUI servers on random
loopback ports and cover: a good run, rule breaks, invalid JSON from both programs,
a reply without JSON, HTTP 500, timeout, LM Studio and ComfyUI offline, a refused ComfyUI
job, remote address refusal, dry run, and bad input.

## Limits

- The checks for the camera, new objects and a second movement are word lists. They catch
  the usual cases, not every one.
- It queues the job and returns. It does not wait for the video or download it.
- Tested only against fake servers, not against a real LM Studio or ComfyUI. Refusing
  redirects and starting through a link have no test yet.

## Licence

MIT, see `LICENSE`.
