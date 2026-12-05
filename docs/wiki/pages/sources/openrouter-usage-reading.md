---
title: OpenRouter prices and key usage
type: source
tags: [costs, openrouter, claude-code, pricing]
sources: []
raw: raw/2026-12-05-openrouter-usage-reading.md
url: https://openrouter.ai/docs/api-reference/overview
retrieved: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
---

# OpenRouter prices and key usage

Measurements of a previous session (464 listed models, Claude Code transcripts against
OpenRouter), taken over here without a new measurement.

## Key points

- `GET /api/v1/models`: `pricing.prompt` and `pricing.completion` are US dollars per token as
  strings; `input_cache_read`, `input_cache_write` and `input_cache_write_1h` are optional. `"-1"`
  marks routers, `"0"` marks `:free` models. Hangar gives a model no price for `-1`, for a missing
  or non-numeric value, and keeps `0`.
- Claude Code started against OpenRouter writes the OpenRouter id into `message.model` and the
  usual Anthropic `usage` fields, but no cost. These tokens were counted as unpriced until the
  list's prices were used.
- `GET /api/v1/key`: `usage`, `usage_daily` (UTC day), `usage_weekly`, `usage_monthly`, in credits.

## Significance for Hangar

- `src-tauri/src/cloud_models.rs` (`ListedPrice`, `remote_prices`) turns the list into the cost
  overview's second price layer; the built-in table wins, a match needs the exact id
  ([[costs-and-handover]]).
- `src-tauri/src/provider_usage.rs` reads `/api/v1/key` for one line in the cost dialog, labelled
  in credits and never added to a session or the budget.

> [!question] Unverified
> - That one credit is one US dollar.
> - That the list's prices equal what a request is billed (provider routing, discounts, and
>   whether cache prices are always listed for models that cache).
