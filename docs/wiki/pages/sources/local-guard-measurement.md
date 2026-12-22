---
title: "Measurement: what a check before the start has to catch"
type: source
tags: [measurement, local-llm, agents, security, aider, kimi, goose, qwen]
sources: []
raw: raw/2026-12-22-local-guard-measurement.md
url: https://github.com/aaif-goose/goose
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: what a check before the start has to catch

Aider 0.86.2, Kimi Code 2.10.2, Goose 1.64.0 and Qwen Code 0.31.0 against a "local" and a "cloud"
probe server (`raw/2026-12-22-local-guard-measurement.md`).

## Key points
- Aider: a settings entry named like the model turns off the built-in rules for it; an
  `aider/extra_params` entry pins model and address without that.
- Qwen Code: only providers in a settings file move a session; the working folder's file counts,
  the parent's does not.
- Goose: recipes and `provider` arguments are held by the sub-agent variables, except where an agent
  file names a model and the model passes a provider.
- Kimi Code: a resumed sub-agent keeps its model, so a chosen model never resumes.

## Significance for Hangar
[[0022-models-and-local-llm-servers]] (amendment "a local session stays local"),
[[local-models-per-agent]].
