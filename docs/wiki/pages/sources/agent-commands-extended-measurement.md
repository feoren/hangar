---
title: "Measurement: slash command tables of Claude Code 2.1.337 and Codex CLI 0.174.0"
type: source
tags: [agents, claude-code, codex, slash-commands, measurement, windows]
sources: []
raw: raw/2026-12-05-agent-commands-extended-measurement.md
url: none
retrieved: 2026-12-05
created: 2026-12-05
updated: 2026-12-06
---

# Measurement: slash command tables of Claude Code 2.1.337 and Codex CLI 0.174.0

Own measurement on Windows 11 (build 26300): strings of the installed Claude Code and Codex
executables, to pick more commands for the session menu than the first five
([[agent-commands-measurement]]). No session was started and no command was typed.

## Key points

- **Claude Code 2.1.337:** besides `/compact`, `/context`, `/usage`, `/model` and `/clear` the
  bundle holds command objects for `/effort`, `/plan`, `/diff`, `/memory`, `/mcp`, `/permissions`,
  `/rewind` (aliases `checkpoint`, `undo`), `/resume` (alias `continue`), `/status`, `/config`,
  `/export`, `/hooks`, `/init`, `/rename`, `/tasks`, `/copy`, `/branch`, `/release-notes` and
  `/help`. `/clear` says "the old one stays in /resume". `/doctor` appears only as a name with the
  alias `checkup`.
- **Not present as commands in Claude Code 2.1.337:** `/review`, `/security-review` (only a name
  among bundled skills), `/todos`; `/agents` is marked "(removed)" and hidden.
- **Codex CLI 0.174.0:** the popup descriptions cover `/model`, `/permissions`, `/review`, `/new`,
  `/resume`, `/fork`, `/init`, `/compact`, `/plan`, `/diff`, `/mention`, `/status`, `/mcp`,
  `/clear`; the welcome text lists `/init`, `/status`, `/permissions`, `/model`, `/review`.
  `/mention` needs a file, so it cannot run without input.
- Which commands ask for input without an argument comes from argument hints only: `/effort`,
  `/resume` and `/rewind` take an optional or no argument (a chooser opens).

`/doctor`, `/login` and `/exit` as commands of the same binary and the owner's use of the
commands are measured in [[claude-code-menu-commands-measurement]] (2026-12-06).

## Significance for Hangar

The built-in lists of Claude Code (10 commands since 2026-12-06) and Codex (11) in
[[agent-commands]] come from this table. Gemini CLI is unchanged.
