---
title: "Measurement: Hermes Agent against OpenRouter with its own key"
type: source
tags: [measurement, hermes, openrouter, gateway, windows]
sources: []
raw: raw/2026-12-24-hermes-openrouter-measurement.md
url: https://github.com/NousResearch/hermes-agent
retrieved: 2026-12-24
created: 2026-12-24
updated: 2026-12-25
---

# Measurement: Hermes Agent against OpenRouter with its own key

Hermes Agent 0.22.2 on Windows 11 against probe servers
(`raw/2026-12-24-hermes-openrouter-measurement.md`).

## Key points
- `hermes chat --cli --provider openrouter -m <model>` holds provider and model per session, also in
  a gateway that already runs and beside a session with another model. The user's settings and tools
  stay.
- The key is the one stored in Hermes (`.env` or `hermes auth add openrouter`). None has to be handed
  over, which was the reason OpenRouter was left out ([[hermes-session-route-measurement]]).
- Without a key in Hermes the start fails with a vague message; nothing goes to another provider.
- With `provider: custom` and a `base_url` in the user's config, Hermes ignores a key stored by
  `hermes auth add`; one in `.env` works. The same holds for `auto` in the code (not measured).

> [!question] Unverified
> A typed message in the interactive screen.

The user's `fallback_providers` do answer when OpenRouter fails
([[hermes-key-and-fallback-measurement]]).

## Significance for Hangar
[[0038-cloud-model-providers]] (amendment 2026-12-24), [[cloud-models-per-agent]].
