---
title: "Measurement: Hermes Agent without a key and with fallback providers"
type: source
tags: [measurement, hermes, openrouter, windows]
sources: []
raw: raw/2026-12-25-hermes-key-and-fallback-measurement.md
url: https://github.com/NousResearch/hermes-agent
retrieved: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
---

# Measurement: Hermes Agent without a key and with fallback providers

Hermes Agent 0.22.2 on Windows 11 with an own home and loopback servers
(`raw/2026-12-25-hermes-key-and-fallback-measurement.md`).

## Key points
- `hermes auth list openrouter` ends well with an empty output when Hermes holds no key, and names
  the key otherwise. A key for OpenRouter kept as `OPENAI_API_KEY` works too, but shows only under
  `hermes auth list openai-api`.
- `hermes auth remove` takes a key off the list, yet Hermes still uses the same key from the
  environment or from its `.env`: an empty list is then no proof.
- When OpenRouter answers 402 or 500, Hermes goes to the user's `fallback_providers` and answers
  with their model. It says so after the answer ("Model fallback: ..."). Without
  `fallback_providers` nothing changes hands.
- No start option or variable turns the fallback off for one session.

## Significance for Hangar
Hangar asks both lists before a start with an OpenRouter model and stops when both are empty and the
session's environment holds no key either. The fallback stays the user's own setting: [[0038-cloud-model-providers]] (amendment 2026-12-25).
