---
title: "Measurement: npm shims on Windows and the PATH of a running process"
type: source
tags: [npm, node, windows, path, measurement]
sources: []
raw: raw/2026-12-05-npm-shim-node-measurement.md
url: https://learn.microsoft.com/en-us/windows/win32/procthread/environment-variables
retrieved: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
---

# Measurement: npm shims on Windows and the PATH of a running process

Real npm shims read on Windows 11 (10.0.26300), read only, plus a Microsoft Learn page on
environment blocks. Full text: `raw/2026-12-05-npm-shim-node-measurement.md`.

## Key points

- `%APPDATA%\npm\opencode.cmd` (`@opencode/cli`) starts `node_modules\@opencode\cli\bin\opencode.exe`
  directly: a package in npm's global folder does not always need Node.js.
- `%APPDATA%\npm\codex.cmd` (`@openai/codex`) and `cb.cmd` (codebuff) run `%dp0%\node.exe` if it
  exists next to the shim, else `node` from PATH (`SET "_prog=node"`).
- Microsoft Learn: every process has its own environment block and a child inherits its parent's;
  a registry change reaches running applications only through a `WM_SETTINGCHANGE` broadcast.

## Significance for Hangar

The Node.js check before a start reads the shim instead of trusting the folder layout, and the
texts for a missing git or Node.js ask for a restart of Hangar: [[missing-git-and-node]].
