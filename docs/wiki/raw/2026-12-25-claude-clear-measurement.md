# Measurement: what `/clear` does to Claude Code's conversation id

Claude Code 2.1.358, Windows 11 Pro 10.0.26300, 2026-12-25. Own config folder, dummy key, a loopback
server that answers every request with 400 (a dead address keeps Claude Code retrying). Command
hooks wrote each event's body to a file. Started with `--session-id <A>`; typed: a prompt,
`/clear`, a prompt, `/clear`, a prompt.

| Step | Event | `session_id` |
| --- | --- | --- |
| prompt | `UserPromptSubmit` | A |
| `/clear` | `SessionEnd`, reason `clear` | A |
| | `SessionStart`, source `clear` | B, new |
| prompt | `UserPromptSubmit` | B |
| `/clear`, prompt | the same again | C, new |

`<B>.jsonl` exists in the project's transcript folder right after `/clear`. The process stays the
same.
