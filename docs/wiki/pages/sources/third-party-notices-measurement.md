---
title: "Measurement: cargo-about 0.9.3 and pnpm licenses for the third-party notices"
type: source
tags: [licenses, cargo-about, pnpm, measurement]
sources: []
raw: raw/2026-12-02-third-party-notices-measurement.md
url:
retrieved: 2026-12-02
created: 2026-12-02
updated: 2026-12-02
---

# Measurement: cargo-about and pnpm licenses

Own measurement on Windows 11 Pro 10.0.26300 and WSL 2, cargo-about 0.9.3, pnpm 12.18.0.

## Key points
- cargo-about 0.9.3 installs its binary only with `--features cli`.
- Its `about.toml` has no `no-clearly-defined` key; unknown keys are read as crate tables. Network
  access happens only for `git` clarifications.
- For Hangar's four targets without build and dev dependencies: 496 crates. ring 0.17.14 needs a
  clarification of its three license files; without it the scan takes C source headers as license
  texts. The built-in `ring` workaround fits the 0.16 layout only.
- 52 crates have no license file the scan accepts and get the generic SPDX text; their copyright
  lines can still come from license files the scan rejected (`windows`' indented `license-mit`).
- No crate has a NOTICE file at its root; 8 COPYRIGHT or NOTICES files exist.
- `pnpm licenses list --prod --json`: 72 packages; `@xterm/addon-serialize` and the four
  `@tauri-apps/plugin-*` packages ship no license file of their own.
- The generated file is byte for byte the same when cargo-about and the generator run under Linux.

## Significance for Hangar
Basis of [[third-party-notices]]: the generator, the ring clarification in `src-tauri/about.toml`
and the npm packages that borrow a license file (`NPM_LICENSE_FROM`).
