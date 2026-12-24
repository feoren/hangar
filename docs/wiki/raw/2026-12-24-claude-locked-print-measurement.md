# Raw notes: agent programs as a plain model, 2026-12-24

Windows 11. Claude Code 2.1.357 (native program), Gemini CLI 0.72.0, Codex CLI 0.180.0. Every run
had its own configuration folder, a dummy key, a proxy that refuses, and a fake provider on
127.0.0.1 that logged each request. No request reached a real provider.

Markers were planted in the user's and the project's instruction files, a skill, a sub-agent, an MCP
server, hooks for every event, and files inside and outside the working folder.

## Claude Code

Arguments: `-p --model haiku --output-format stream-json --verbose --include-partial-messages
--tools "" --safe-mode --restricted --strict-mcp-config --setting-sources ""
--disable-slash-commands --no-session-persistence --no-chrome --permission-mode dontAsk
--system-prompt "<fixed>"`, text on stdin, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.

| Run | Tools in the request | Hooks ran | MCP | Markers in the request | Transcript |
| --- | --- | --- | --- | --- | --- |
| `-p` alone (control) | 14 | yes | yes | all | yes |
| arguments above | none | none | none | none | none |

- Start report: `system/init` with `tools: []` and `mcp_servers: []`. A `system/ui_invalidate` line
  may come before it.
- stdin text `... @in.txt ...` with that file in the working folder: its content was in the request
  although no tool was offered. A file outside the working folder was not read.
- The same text as JSON with `@` written as `\u0040`: not read.
- The request still names the working folder, the operating system and the date.
- `claude auth status`: `"loggedIn": false` with exit 1; `true` with exit 0.
- Without a sign-in: `assistant` line with `error: "authentication_failed"`, then `result` with
  `is_error: true`, exit 1.
- 1 MB of text went out whole. 6 MB: `status: "compacting"`, then "Prompt is too long",
  `terminal_reason: "blocking_limit"`, no request sent.
- Hooks on `UserPromptSubmit` and `Stop` given with `--settings`, without the lock: nothing about
  them in the stream. With `--include-hook-events`: `system/hook_started` and
  `system/hook_response` with `hook_event`, the one for the prompt before `system/init`.
- The app's own code against the fake provider (`the_installed_program_stays_locked`): one
  request, no tools, the escaped `@` unchanged, the working folder empty afterwards.

## Gemini CLI

- In an untrusted folder the workspace settings are ignored: hooks ran, 8 tools were sent.
- In a trusted folder with everything switched off in the workspace settings: no tools, no hooks, no
  MCP, but the user's `GEMINI.md` was in the request, and
  `~/.gemini/tmp/<project>/chats/session-*.jsonl` held the whole text. `ChatRecordingService`
  has no switch for that.

## Codex CLI

With `--ephemeral --ignore-user-config --ignore-rules` and every stable feature disabled by name: no
tools, no hooks, no MCP, but the user's `AGENTS.md` was in the request.

## Ollama (source, github.com/ollama/ollama)

- `openai/openai.go` maps `/v1/chat/completions` onto the chat request and sets no `truncate`; the
  default drops the oldest messages that do not fit.
- `ChatRequest` has `truncate` and `shift` in v0.12.6, not in v0.12.5.

## OpenRouter (public model list)

Listed on this day: `google/gemini-3.5-flash-lite`, `google/gemini-3.1-flash-lite`,
`google/gemini-2.5-flash-lite`.
