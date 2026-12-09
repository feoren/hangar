---
title: "Measurement: project plugins of OpenCode 2.4.4 and project extensions of Pi 1.8.0"
type: source
tags: [gate, plugin, opencode, pi, security, trust, windows, measurement]
sources: []
raw: raw/2026-12-06-opencode-pi-project-plugins-measurement.md
url:
retrieved: 2026-12-06
created: 2026-12-06
updated: 2026-12-09
---

# Measurement: project plugins of OpenCode 2.4.4 and project extensions of Pi 1.8.0

Whether a working folder can bring its own plugins into the agent process that also runs
Hangar's in-process gate ([[agent-gate-adapters]]). Measured on Windows 11 without any model
request: OpenCode `debug config --standalone` and Pi `--help` load plugins and extensions, and
probe plugins wrote a marker file when imported. Record:
`raw/2026-12-06-opencode-pi-project-plugins-measurement.md`.

## Key points

- **OpenCode 2.4.4 loads project plugins without asking**, also with Hangar's start
  (`--standalone` plus `OPENCODE_CONFIG_CONTENT`): `.opencode/plugin/`, `.opencode/plugins/`
  (files and folders with `index.ts`), and the `plugin` or `plugins` list of `opencode.json`,
  `opencode.jsonc` and `.opencode/opencode.json`, in the working folder and **every folder
  above it, past the git root**. Not loaded: `.claude/plugins/`, `.agents/plugins/`.
- **Order:** the user's plugins, the project's from the top down, configuration lists, and
  Hangar's plugin **last**. All share one process and `process.env` with `HANGAR_GATE`.
- **Pi 1.8.0 loads `.pi/extensions/` and `.pi/settings.json` (`extensions`, `packages`) of the
  working folder only, and only once the folder is trusted** (`--approve`, a stored decision for
  the folder or a parent in `trust.json`, `defaultProjectTrust = "always"`, or the interactive
  question). No search above the working folder. Hangar's `-e` extension always loads first and
  is never asked about. Same process and `process.env`.
- Pi's own docs call project trust no security boundary.
- Hangar also counts a non-empty `.opencode/tool/` or `.opencode/tools/` (custom tools run in the
  same process as the plugins). Not measured [unverified]; counting more is the safe direction.
- Not measured: an OpenCode session (`run`, TUI) beyond `debug`, Pi's interactive trust
  question, the user's real stored trust decisions.

## Significance for Hangar

- A plugin of the project runs beside Hangar's gate plugin in the same process: it can remove
  or change `HANGAR_GATE`, patch `node:http`, or run commands itself. For OpenCode it even runs
  first. Such a folder gets no gate (`GateStatus::RepoHooks`, `repo_hooks.rs`
  `opencode_project_plugins` and `pi_project_extensions`), as a folder with Codex hooks does.
- For Pi Hangar cannot tell whether the person will trust the folder, so any project extension
  counts.
- The gate plugin also reads `HANGAR_GATE` once at load and blocks shell commands when it is
  gone or different later; that only helps where Hangar's plugin loads first (Pi), so it is a
  second line, not the fix.
