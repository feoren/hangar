---
title: LM Studio chat template rejects a system message (screenshot)
type: source
tags: [lm-studio, local-models, claude-code, chat-template]
sources: ["[[claude-stopfailure-measurement]]"]
raw: raw/2026-12-04-lmstudio-template-system-message.md
url: ""
retrieved: 2026-12-04
created: 2026-12-04
updated: 2026-12-04
---

# LM Studio chat template rejects a system message (screenshot)

The owner's screenshot of a Claude Code session against LM Studio on another computer, started
by Hangar with a server address from Settings (see [[0022-models-and-local-llm-servers]]).

## Key points

- The connection worked: the request reached LM Studio, which ran its Anthropic messages API on
  "conversation with 3 messages".
- The model's GGUF chat template (Jinja, line 106) stops with
  `raise_exception('System message must be at the beginning.')`. LM Studio answers with an error
  500, and Claude Code shows it as a temporary API error; it comes back on every prompt.
- Which message lands out of place after LM Studio's conversion from the Anthropic format is not
  visible in the log.
  > [!question] Unverified
  > Whether LM Studio's conversion puts the Anthropic `system` field after another system or
  > developer message, or whether Claude Code sends a second system block, was not measured.
- Side notes, not the cause: LM Studio falls back from reasoning `high` to `on` (conclusion from
  the log line: the model knows only on and off), and Claude Code assumes a context of 1M tokens
  for a model name it does not know.
  > [!question] Unverified
  > That Claude Code therefore compacts too late for a small local context window is a
  > conclusion from the footer, not measured.

## Significance for Hangar

- Hangar cannot fix this: the check lives in the model's template inside LM Studio. The remedies
  are on the server: remove the `raise_exception` block under the model's Prompt Template in LM
  Studio, or use a GGUF build with a more lenient template.
  > [!question] Unverified
  > That LM Studio lets the person edit a model's Prompt Template and runs the edited one, and
  > that the builds of `lmstudio-community` accept the same request, was not tested.
- Claude Code reports such a turn through its `StopFailure` hook, not `Stop`: `server_error` for
  HTTP 500 after about 3 minutes of retries, `unknown` for HTTP 400, the server's words in
  `last_assistant_message` ([[claude-stopfailure-measurement]], measured against a mock server,
  not against LM Studio itself). Since 0.21.0 Hangar counts it as the end of the turn and shows a
  failure notice above the session that explains the chat template case and says a retry does
  not help ([[0016-permission-notices]]).
