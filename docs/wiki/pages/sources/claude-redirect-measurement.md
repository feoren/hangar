---
title: "Measurement: what sends Claude Code to another address"
type: source
tags: [claude-code, hangar-note, security, privacy, measurement, windows]
sources: []
raw: raw/2026-12-24-claude-redirect-measurement.md
retrieved: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
---

# Measurement: what sends Claude Code to another address

Which settings move the request of a locked Claude Code away from Anthropic while it still reports a
sign-in. Fake provider on 127.0.0.1 (`raw/2026-12-24-claude-redirect-measurement.md`).

## Key points
- **Claude Code 2.1.358 needs no variable for it.** The `env` block of its state file (`.claude.json`, or
  the older `.config.json` in its folder) and a profile of Anthropic's tools with a `base_url` are enough,
  also with `--setting-sources ""` and `--safe-mode`.
- **The `env` block wins over the environment**, so setting the official address beforehand is no
  protection. Only the state file of the folder in use counts; an `env` below a project does not.
- **Profiles** lie in `ANTHROPIC_CONFIG_DIR`, else `%APPDATA%\Anthropic` on Windows and
  `~/.config/anthropic` elsewhere (documentation). A key in the environment goes before them.
- **The `env` block can also move the folder of the profiles** (`ANTHROPIC_CONFIG_DIR`, `APPDATA`), but
  not that of the state file. A relative `CLAUDE_CONFIG_DIR` counts from the working folder, and the
  home folder is the one `USERPROFILE` names.
- **`NODE_TLS_REJECT_UNAUTHORIZED=0` lets any server answer**; only the value `0` does.
- `env` in the user's `settings.json` has no effect with `--setting-sources ""`.

> [!question] Unverified
> The OAuth variables (`CLAUDE_CODE_CUSTOM_OAUTH_URL`, `USE_LOCAL_OAUTH` and their like) were measured
> with a key only, not with a stored sign-in. macOS and Linux were not measured.

## Used by
- [[0052-ai-in-a-note]]
