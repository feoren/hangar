---
title: "Measurement: /doctor, /login, /exit in Claude Code 2.1.337 and the use of its commands"
type: source
tags: [agents, claude-code, slash-commands, skills, measurement, windows]
sources: []
raw: raw/2026-12-06-claude-code-menu-commands-measurement.md
url: none
retrieved: 2026-12-06
created: 2026-12-06
updated: 2026-12-06
---

# Measurement: /doctor, /login, /exit in Claude Code 2.1.337 and the use of its commands

Own measurement on Windows 11 (build 26300): strings of the installed `claude.exe` 2.1.337 and a
count of the slash commands typed in the local Claude Code transcripts since 2026-11-05. No
session was started and no command was typed.

## Key points

- `/doctor` is a registered command (`name:"doctor"`, alias `checkup`; switched off by
  `DISABLE_DOCTOR_COMMAND`) with the menu text "Health-check your setup and fix issues:
  installation, unused extensions, duplicated or bloated memory files, slow hooks, updates,
  permissions". It runs as a prompt, no chooser, so it works without an argument. The terminal
  subcommand `claude doctor` is a separate thing.
- `/login` is a command of type `local-jsx` (`name:"login"`, description "Sign in with your
  Anthropic account", "Switch Anthropic accounts" when already signed in; off with
  `DISABLE_LOGIN_COMMAND`). It opens the program's own sign-in dialog.
- `/exit` is a command of type `local-jsx` (`name:"exit"`, alias `quit`, description "Exit the
  CLI", "Detach from this background session (it keeps running)" in a background session) and runs
  immediately.
- Frontmatter keys of skills and command files in the same bundle: `user-invocable`,
  `user-invocable-only` (a `skillOverrides` value), `disable-model-invocation`, `argument-hint`
  ("Placeholder text shown after the slash command name").
- Use since 2026-11-05 (80 sessions with a typed command): `/compact` 57, `/model` 35, `/login`
  30, `/doctor` 11, `/clear` 7, `/exit` 2; `/context`, `/usage`, `/effort`, `/plan`, `/diff`,
  `/memory`, `/mcp`, `/rewind` and `/resume` 0.
- `skillUsage` in `~/.claude.json` keys own skills and commands by name, a plugin's as
  `plugin:skill`, with `usageCount` and `lastUsedAt`.

## Significance for Hangar

The Claude Code list in [[agent-commands]] follows these counts, and the section "Deine Befehle"
there reads `user-invocable`, `argument-hint` and `skillUsage` as measured here. The command table
itself is in [[agent-commands-extended-measurement]].
