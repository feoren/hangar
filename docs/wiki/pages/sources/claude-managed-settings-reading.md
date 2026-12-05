---
title: "Reading: Claude Code managed settings, precedence and CLAUDE_CONFIG_DIR"
type: source
tags: [claude-code, settings, skills, managed]
sources: []
raw: raw/2026-12-05-claude-managed-settings-reading.md
url: https://code.claude.com/docs/en/managed-settings.md
retrieved: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
---

# Reading: managed settings and where Claude Code keeps its files

Record: `raw/2026-12-05-claude-managed-settings-reading.md`.

## Key points
- `managed-settings.json` and a `managed-settings.d/` folder lie in a system folder:
  `/Library/Application Support/ClaudeCode` (macOS), `/etc/claude-code` (Linux, WSL),
  `C:\Program Files\ClaudeCode` (Windows). MDM, registry and server-managed settings are other
  sources and are not files.
- Managed settings stand above everything the person sets (command line, project local, shared
  project, user); a key set higher overrides the same key lower.
- `CLAUDE_CONFIG_DIR` moves settings, sessions and plugins; `~/.claude.json` is Claude Code's own
  state file.

## Significance for Hangar
[[skills-area]]: a skill the managed `skillOverrides` names gets no Hangar switch, only the note
"set by your organization"; the scan and the switch follow `CLAUDE_CONFIG_DIR` and `CODEX_HOME`.
Project settings can still set `skillOverrides` differently, which the window says beside the
switches.
