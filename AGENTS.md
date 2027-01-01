# clip-prompt-bridge

Agent skill: drawing and rough idea -> checked prompt from LM Studio -> job in ComfyUI. One script, no dependencies.

- Test: `npm test`. Demo against fake servers: `npm run demo`.
- `bridge.mjs`: everything. `SKILL.md`: what an agent reads. `test/mocks.mjs`: fake LM Studio and ComfyUI.
- Tests never contact a real LM Studio or ComfyUI.
- A failed model answer must never stop the job: the user's own idea is used instead.
- Only loopback addresses, unless the user passes `--allow-remote`. Never overwrite a file in ComfyUI's input folder.

## Rules
- Work on a branch and open a pull request. Never push straight to `main`.
- No new dependencies. Every change to the logic gets a test.
- Simple English in texts for users. Claim only what you ran; write down what you did not check.
- Never commit keys, e-mail addresses or paths of your own computer.
