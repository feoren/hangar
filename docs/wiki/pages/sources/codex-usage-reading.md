---
title: Codex CLI token usage in rollout files
type: source
tags: [costs, codex, tokens, gemini]
sources: []
raw: raw/2026-12-05-codex-usage-reading.md
url: https://developers.openai.com/codex
retrieved: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
---

# Codex CLI token usage in rollout files

Own measurement of a previous session with Codex CLI 0.174.0 on Windows 11, taken over here.

## Key points

- `token_count` is an `event_msg`; `payload.info` holds `total_token_usage` (cumulative) and
  `last_token_usage` (per response). The model is `turn_context.model`.
- No reliable link from a Hangar session to its rollout: hooks need a trust bypass and
  `logs_2.sqlite` is internal.
- `codex exec` writes the value of `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` as `originator` in
  `session_meta`. Whether the TUI does the same is open.
- Gemini CLI documents telemetry (`GEMINI_TELEMETRY_OUTFILE`, `session.id`); it was not installed,
  so nothing was measured.

## Significance for Hangar

Hangar does not read Codex or Gemini usage; the cost dialog names such running programs as not
counted ([[costs-and-handover]]). OpenAI's prices are not taken into the price table while no
reader needs them.

> [!question] Unverified
> - That `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` reaches the TUI's `session_meta`, and that the
>   backend accepts a foreign `originator` header without side effects.
> - The Gemini CLI telemetry file's shape and its use on Windows.
