---
title: "Measurement: /clear gives Claude Code a new conversation id"
type: source
tags: [measurement, claude-code, hooks, session-id]
sources: []
raw: raw/2026-12-25-claude-clear-measurement.md
url: https://code.claude.com/docs/en/hooks
retrieved: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
---

# Measurement: /clear gives Claude Code a new conversation id

Claude Code 2.1.358 on Windows 11 against a loopback server
(`raw/2026-12-25-claude-clear-measurement.md`).

## Key points
- `/clear` ends the conversation (`SessionEnd`, reason `clear`) and starts another one in the same
  process: new `session_id`, new transcript file at once.
- The next `UserPromptSubmit` carries the new id. Each `/clear` gives another one.

## Significance for Hangar
`SessionStart` takes no http hooks, so Hangar learns the new id from the first prompt after
`/clear` (`gate_service.rs` `notice`, `SessionManager::adopt_conversation`): context, output rate,
costs, sub-agents and resuming then follow the new conversation. Until that prompt the row shows the
old numbers. `/resume` inside the program should arrive the same way.

> [!question] Unverified
> `/resume` typed inside a running session. Whether `/branch` copies earlier answers into the new
> transcript; the cost ledger would then count them under both ids.
