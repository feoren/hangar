---
title: "0050: Kimi Code team sessions through a switched entry in its own configuration"
type: decision
tags: [kimi, gate, hooks, team, settings]
sources: ["[[kimi-gate-live-measurement]]"]
created: 2026-12-22
updated: 2026-12-22
---

# 0050: Kimi Code team sessions through a switched entry in its own configuration

Status: accepted (2026-12-22).

## Context

Kimi Code takes hooks only from `config.toml` in `KIMI_CODE_HOME` (else `~/.kimi-code`) or from
installed plugins. Moving `KIMI_CODE_HOME` would take the sign-in and the history along. Its
`PreToolUse` hook holds edits ([[kimi-gate-live-measurement]]).

## Decision

The one exception to "a session's hooks never touch the person's files" ([[agent-gate-adapters]]),
and only on request: a switch under _Settings > Security_, off by default.

- The entry holds no path and no secret. It runs `$HANGAR_GATE_EXE`, which only a Kimi team
  session sets, so it is inert elsewhere, also after Hangar was moved, updated or removed, and in
  an AppImage, whose own path changes with every start.
- `kimi_hook.rs` appends and removes text, keeps every other byte and line ending, writes
  atomically, and checks the result with a TOML parser. A file that is unreadable (a link that
  leads nowhere included), not TOML, or holds a value or hook Kimi would reject is never written.
  It keeps its own permissions (`ReplaceFileW` on Windows, the mode on Unix), and it is read
  again right before it is replaced. If Windows fails halfway, a `.tmp` or `.tmp.bak` copy can stay
  beside it, rather than losing the file.
- A file without a final line break gets one with the entry and loses it again on removal; the
  block itself then ends without one.
- The file is the state; Hangar stores no switch of its own.
- Without the current entry in the file the session's profile reads, Kimi is not offered for team
  sessions, and a team session, also a restarted one, does not start. "Current" means every entry
  of Hangar's: Kimi runs one command once, so a changed duplicate could win.
- The start reads the file from the child's own environment, right before the process starts. A
  keychain `KIMI_CODE_HOME`, the hidden `--worktree` and `--environment` options and an
  administrator's `policy.toml` (which can drop the person's hooks) refuse the start.
- Kimi reloads its configuration while it runs, so an agent's edit of `.kimi-code/config.toml`,
  or of the file a session reads, is held like an edit of Hangar's own settings.
- Switching off is refused while a Kimi team session runs, because Kimi reloads its hooks.
- Offered from 2.10.2; the Python `kimi-cli` 1.x reads another file and is below the floor.

## Consequences

- Uninstalling Hangar leaves the entry; it does nothing.
- The person can remove or break the entry while a session runs, and another Hangar instance can
  switch it off; the session then runs unguarded. The file watcher stays the second line.
- As with the other command hooks, an unreachable Hangar lets edits through; shell commands write
  without a path. A shell command can also rewrite the configuration in ways the check does not
  see.
- Another `PreToolUse` hook of the person can change the path through `updatedInput` after
  Hangar's check.
- The known events (`KIMI_EVENTS`) and hook fields are those of 2.10.2: a newer event in the
  file blocks team sessions until Hangar knows it.

## Rejected

- Moving `KIMI_CODE_HOME` per session: loses sign-in and history.
- A plugin: installed per user as well, with more files to keep.
- The program's path in the entry: stale after a move, and a quoting problem per shell.
