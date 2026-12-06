---
title: "ADR 0045: Easy start (guided first start, empty views, one-click install)"
type: decision
status: accepted
superseded_by:
tags: [onboarding, usability, install, empty-states]
sources: []
created: 2026-12-06
updated: 2026-12-06
---

# ADR 0045: Easy start

## Context
A new installation showed an empty window, a "not installed" list that only offered to copy a
command, and several empty lists with a sentence but no way on. ADR 0041 already starts new
installs in simple mode (settings) and `knownUser` (`hasStoredSettings`) tells a new
installation from an old one.

## Decision
- **Guided first start** (`WelcomeDialog.tsx`, `welcome.ts`): three steps (folder, agent, first
  session), skippable at every step, Escape skips. Shown once, only when no settings were stored
  before this start (`needsWelcome`); the mark `hangar.welcomeDone` in localStorage is written when
  the dialog really shows (an effect on the open dialog), so another dialog that was open first
  does not use it up and a crash does not bring it back. Display only, hence localStorage like the
  version last seen. Step two lists installed agents (radio) and, below, missing catalog agents
  Hangar can install (at most four); with neither it says so. "Install" closes the dialog so the
  install session can be watched. No folder chosen means the usual start folder.
- **Empty views with their next step:** the sidebar list, an empty split pane and the Changes
  tab without a session get "New session"; the sub-agent list gets "Manage sub-agents"
  (settings). Notes and the project overview already had a button. The Second Brain is only
  offered with a session, so it has no empty state.
- **One-click install** (`install_run.rs`, command `create_install_session`): the catalog's
  `install_windows` / `install_unix` stay the single source (no second table). Two shapes run:
  1. a plain command without shell syntax (`npm install -g ...`), split into argv and started
     directly; `winget install <Id>` is pinned to `winget install --id <Id> --exact --source
     winget`, any other winget form stays copy-only;
  2. the vendor one-liner `curl <flags> <https url> | bash|sh` or `irm|iwr <url> | iex`
     (also inside `powershell -c "..."`, or `iex (irm <url>)`). A pipe needs an interpreter, so the
     argv is `/bin/sh -c` or Windows PowerShell by absolute path below `%SystemRoot%` (default
     `C:\Windows`, never a PATH or working-folder lookup) with `-NoProfile -ExecutionPolicy Bypass
     -Command`, plus one script argument rebuilt from a fixed template around the single URL that
     passed a strict check (ASCII, https, letters, digits and `-._~:/?=`; no control character,
     quote, backtick or space). Unix: `curl --proto '=https' --tlsv1.2 -fsSL '<url>' |
     /bin/bash|/bin/sh` (the shell the catalog names), the url quoted. The catalog text itself
     never reaches a shell. A hint with any control character, including a line break, is refused.
  Everything else stays copy-only; the catalog test lists the exceptions (`aider`, goose on
  Windows) so a new entry cannot silently drop out. The window offers the button only when the
  backend says `installable` (program missing, command accepted, `npm`/`winget`/`curl`/`sh`/
  `powershell` on the PATH). The session is kind `update` (never saved, one per program, restart
  repeats it), titled "Install: Name", runs in the home folder, and its first line is the exact
  argv. Nothing runs without the click; the click is the consent.
- **Result:** the update-result event is reused; for an install the window says "installed", "check
  / restart" or "failed" (`installNotice`) and reloads the program list.

## Consequences
- Fixed shell paths cost systems without `/bin/bash` (NixOS has only `/bin/sh`): `tools_found`
  checks that the absolute shell exists, so there the install button is not offered at all and
  only the copy button remains.
- A new PATH entry (Claude Code's installer writes `~/.local/bin`) is not seen by the running
  Hangar, see [[missing-git-and-node]]; the notice after an install that ends well but is not found
  says to restart Hangar. Vendor docs say the same for terminals (Claude Code: open a new terminal).
- `aider-install` (two commands) and goose on Windows (a script saved into the working folder)
  are copy-only on purpose.
- The catalog commands are the 2026-11-07 research; the two main ones were re-read from the
  vendors' pages on 2026-12-06 (Claude Code setup page, Codex README), the others were not.

> [!question] Unverified
> No installer was run on a real machine during this change (they alter the system); the argv is
> checked by unit tests and by a PTY test with a harmless command. macOS and Linux were not run.
> That Windows PowerShell 5.1's `irm '<url>' | iex` equals the vendors' `iwr -useb ... | iex` is
> assumed (same content string), not measured.

## Evidence
`src-tauri/src/install_run.rs` tests, `agent_catalog.rs::builtin_catalog_is_valid`,
`src-tauri/tests/pty.rs::install_session_runs_the_catalog_command_and_restart_repeats_it`,
`src/welcome.test.ts`, `src/WelcomeDialog.test.tsx`, `src/AvailableList.test.tsx`,
`src/EmptyPane.test.tsx`, `src/programUpdates.test.ts`.
