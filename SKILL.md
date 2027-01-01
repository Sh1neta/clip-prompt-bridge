---
name: clip-prompt-bridge
description: Turn a drawing and a rough idea into a checked image-to-video prompt using a local LM Studio vision model, then queue the job in a local ComfyUI with the user's own workflow. Use when the user has a still drawing and wants a short animated clip from it, and LM Studio and ComfyUI run on this machine.
---

# clip-prompt-bridge

One script, `bridge.mjs`, no dependencies (Node 20+).

## When to use
- The user has one drawing (PNG, JPG or WebP) and a rough idea of what should move.
- LM Studio serves a vision model on `127.0.0.1:1234` and ComfyUI runs on `127.0.0.1:8188`.
- The user has exported an image-to-video workflow from ComfyUI in API format.

## Steps
1. Make sure the workflow file contains `{{PROMPT}}` where the positive prompt goes and
   `{{IMAGE}}` where the input image name goes. If not, ask the user to add them.
2. Check the prompt first without using ComfyUI:
   `node bridge.mjs --image <drawing> --idea "<idea>" --dry-run`
3. Queue the job:
   `node bridge.mjs --image <drawing> --idea "<idea>" --workflow <workflow_api.json>`
4. Read the JSON on stdout. `source` is `model` (improved prompt) or `fallback`
   (the idea was used unchanged; `reasons` says why). `prompt_id` is the ComfyUI job.

## Rules the script enforces on the model answer
- 12 to 80 words.
- One movement (the usual second ones are caught by a word list), no sequences ("then", "after that").
- Says what stays still.
- No camera movement (pan, zoom, dolly, orbit, tilt, tracking). "no zoom" is fine.
- No new objects (nothing appears, enters, emerges).
If any rule fails, or the model is offline, slow or answers with broken JSON, the
original idea is used. The script never stops because of LM Studio.

## Safety
- Only loopback addresses are contacted unless `--allow-remote` is passed. Do not pass it
  unless the user asks.
- Once the model has answered, it is unloaded (best effort; not in a dry run) so ComfyUI gets the
  graphics memory. `--keep-model` skips this.
- Exit codes: 0 ok, 1 bad input, 2 ComfyUI refused or is unreachable.
