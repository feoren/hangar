---
title: "Kimi Code 2.10.2: its hook holds edits, with a scripted model"
type: source
tags: [kimi, hooks, gate, measurement, windows]
sources: []
raw: raw/2026-12-22-kimi-gate-live-measurement.md
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Kimi Code 2.10.2: its hook holds edits, with a scripted model

Run on Windows 11 with a local probe server as the model; no account and no real model.

- `PreToolUse` blocks `Write` and `Edit`, also a sub-agent's, headless and in the terminal
  interface: exit 2, or `permissionDecision: deny` with exit 0.
- The path field is `tool_input.path`, as the model wrote it (`~/x`, on Windows `/tmp/x`, `/c/x`).
- Fail open: another exit code, a timeout (at most 600 s), an unreadable `config.toml`, and one
  invalid `[[hooks]]` entry, which drops all of them.
- Hooks reload while Kimi runs: removing the entry unprotects a running session.
- Hangar's entry does nothing without its variables and never exits with 2 in another shell.
- [UNVERIFIED]: macOS, Linux, the release build of the helper, managed enterprise policies.

This replaces "not possible" in [[agent-hooks-remaining-agents-research]]: there is no per-session
route, but the hook itself works. See [[0050-kimi-gate-entry]].
