---
title: "Measurement: Claude Code's StopFailure hook after a failing API server"
type: source
tags: [claude-code, hooks, notices, local-llm, lm-studio, measurement, windows]
sources: []
raw: raw/2026-12-04-claude-stopfailure-measurement.md
url: https://code.claude.com/docs/en/hooks.md
retrieved: 2026-12-04
created: 2026-12-04
updated: 2026-12-04
---

# Measurement: Claude Code's StopFailure hook after a failing API server

Two runs of `claude -p` (Claude Code 2.1.337, Windows 11) against a mock server on 127.0.0.1
whose `/v1/messages` answers with LM Studio's broken chat template text ("Error rendering prompt
with jinja template ... System message must be at the beginning."), once as HTTP 500 in LM
Studio's shape, once as HTTP 400 in Anthropic's shape, with an http `StopFailure` hook
(`raw/2026-12-04-claude-stopfailure-measurement.md`).

## Key points
- `StopFailure` fires in print mode over an http hook; `Stop` does **not** fire for such a turn.
  `UserPromptSubmit` came before it as usual.
- HTTP 500: Claude Code retried 10 times over about 3 minutes (11 requests, waits growing from
  1 s to 33 to 39 s), then sent `error: "server_error"`.
- HTTP 400: no retry with the same body (six requests within one second, two body sizes), then
  `error: "unknown"`, not `invalid_request`.
- `error_details` was absent in both runs.
- `last_assistant_message` carries the server's text: `API Error: <status> <body>`. For the JSON
  body of run 1 the body is quoted as sent and followed by Claude Code's own advice ("This is a
  server-side issue, usually temporary ... check your inference gateway (127.0.0.1:<port>)."); for
  Anthropic's shape in run 2 only the error's `message` follows the status.
- The body also holds `session_id`, `transcript_path`, `cwd` and `prompt_id`; `hook_event_name`
  comes before `error` and `last_assistant_message`. The StopFailure body was 1070 bytes.

## Significance for Hangar
- A turn that ends on an API error must count as ended like `Stop`; Hangar registers
  `StopFailure` among the notice hooks and treats it as "at prompt" ([[0016-permission-notices]],
  "Failed turns").
- The server's words reach Hangar, so the failure notice can show them and recognise the
  template case from them. Hangar takes the JSON body's message (`error` as text, `error.message`
  or `message`) out of the line, else the text after the status, and drops Claude Code's own
  advice that only follows a JSON body.
- The `error` kind alone cannot tell the template case: it was `server_error` for HTTP 500 and
  `unknown` for HTTP 400. Only the text can.
- A repeated `server_error` costs the person about 3 minutes of retries before the hook fires;
  nothing in Hangar can shorten that.

> [!question] Unverified
> Interactive mode, a real LM Studio server, rate limits (429, where the docs name
> `error_details` such as "429 Too Many Requests") and authentication errors were not run. That
> the interactive mode sends the same fields is assumed from the hooks reference, which does not
> distinguish the modes.
