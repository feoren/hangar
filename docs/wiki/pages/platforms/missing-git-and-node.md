---
title: Hangar without git or Node.js
type: platform
tags: [git, node, npm, path, windows, macos, linux, contract]
sources: ["[[npm-shim-node-measurement]]"]
created: 2026-12-05
updated: 2026-12-05
---

# Hangar without git or Node.js

What the user saw before, and what Hangar does now when `git` or `node` is not on PATH
(`src-tauri/src/tools.rs`, `src/useTools.ts`, `src/tools.ts`).

## Before (read from the code on 2026-12-05)

- Every git feature runs through `Git::locate()` (`src-tauri/src/git.rs`), a PATH search per call.
  A miss is `GitError::NotFound`, sent to the window as the English text `git was not found on
  PATH`. Wrapping errors (`SessionGitError`, `ArenaError`, `SnapshotError`, `ActionError`,
  `GithubError`) send their `Display` text, so the same sentence reached the window raw.
- Raw in the window: the Changes tab (diff, commit history, timeline, claims) and the arena
  dialog. Translated since earlier: starting a worktree (`worktree.noGit`, matched by text in
  `src/worktree.ts`). Silent: the "done" count, snapshots, the project overview (errors dropped).
  Not affected: the branch line (`git_branches` reads `.git` without a process) and the GitHub
  readiness (`github_status` answers "not a repository" without git).
- A program installed through npm is a shim. On Windows `%APPDATA%\npm\<name>.cmd` of a script
  package (`codex.cmd`) runs `%dp0%\node.exe` if it exists next to the shim, else `node` from
  PATH. A package that ships a native program (`opencode.cmd` of `@opencode/cli`) starts its
  `opencode.exe` directly and needs no Node.js (both read from real shims, 2026-12-05,
  [[npm-shim-node-measurement]]). Without Node.js the terminal prints the shell's own error
  (`'node' is not recognized ...`) inside the session. On macOS and Linux the shim is a link to
  a script with an `env node` first line.

- Updates already degrade: `install_source::template` returns the command as copy text with
  `Reason::ToolMissing` when `npm` is not found, so Hangar never runs it.

> [!question] Unverified
> The macOS and Linux shim layout (a link from `<prefix>/bin/<name>` to a script whose first
> line is `#!/usr/bin/env node`) is not measured on a machine yet.

## Now

- One state: `tools::Availability { git, node }`, each `ToolState::Available | Missing`, through
  the command `tool_availability(refresh)` (main and panel window). The PATH is the process PATH,
  which `login_path.rs` already extended with the login shell's on macOS and Linux, so the
  macOS GUI case needs nothing extra.
- Remembered: a found tool stays found for the run (no search per call). A missing one is looked
  up again only with `refresh`, which the window sends when it regains focus. That finds a
  program installed into a folder the PATH already names, nothing more.
- **Limit: a new PATH entry needs a restart of Hangar.** Every process has its own environment
  block and a child inherits its parent's; the registry change of an installer reaches running
  applications only through a `WM_SETTINGCHANGE` broadcast they act on (Microsoft Learn, quoted in
  [[npm-shim-node-measurement]]). Hangar does not re-read the registry, and the processes it
  starts inherit its old PATH. The three texts (`tools.gitMissing`, `error.gitMissing`,
  `error.nodeMissing`) therefore say "install it and restart Hangar". A removed git is not
  noticed until the next start (the calls then fail with the coded error below).
- Hidden, not greyed out (rule "Only offer what works"): the Changes tab shows one calm hint
  (`tools.gitMissing`), the arena menu and the sidebar entry go, the menu entry "Clean up worktrees"
  goes, `worktreeChance` answers "no" (no team mode, no worktree in the launcher or the arena
  folders).
- Node.js: before a session starts, `manager::spawn` checks a resolved program that sits in a
  global npm install of one of the agent's npm packages (`install_source::in_npm_package`, the
  cheap filter), then reads the shim's first 1024 bytes (`tools::shim_needs_node`): a `.cmd`
  needs Node.js only with `%dp0%\node.exe` or `_prog=node` in it; elsewhere the link is followed
  and the first line must be a `#!` line naming `node`. A native shim (`opencode.cmd`), an
  unreadable file or an unknown layout never block. If Node.js is needed and no `node` is on
  PATH or next to the shim, the start fails with `ManagerError::NodeMissing`, code
  `node_missing`. Native installs, winget and brew never need it.
- Errors with codes: `[git_missing]` (`GitError::NotFound`, also through `SessionGitError`) and
  `[node_missing]`; the window translates them from `src/i18n.ts` (`backendError.ts`).

## Tests

PATH without the programs through an injected search path (`tools::probe`, `Git::locate_in`),
no change to the system: `tools.rs`, `git.rs` and `manager.rs` unit tests; `src/tools.test.ts`.

## Open questions

> [!question] Unverified
> macOS ships `/usr/bin/git` as a placeholder (it opens the Command Line Tools installer) even
> without the tools. If so, `git` always resolves there and Hangar never reports git missing on
> macOS; its calls would then fail with git's own message. Not measured on a Mac yet.
