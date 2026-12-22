---
title: "Measurement: local model servers per agent, adapters and resume"
type: source
tags: [measurement, local-llm, agents, opencode, pi, omp, goose, qwen, aider, vibe, hermes, copilot, windows]
sources: []
raw: raw/2026-12-22-local-adapter-measurement.md
url: https://github.com/anomalyco/opencode
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: local model servers per agent, adapters and resume

Twelve agent programs on Windows 11 against a local probe server
(`raw/2026-12-22-local-adapter-measurement.md`).

## Key points
- OpenCode, Pi and Oh My Pi can take a local model per session: a provider in
  `OPENCODE_CONFIG_CONTENT`, or an extension loaded with `-e`.
- OpenCode silently answers with another model (a cloud one among them) when the user's
  `enabled_providers` or `disabled_providers` shut the provider out. `opencode models` shows it.
- A resumed conversation keeps its earlier model in Goose (without `--model`), in Vibe (always)
  and in OpenCode's `run` (without agent models).
- Hermes keeps the environment of its background gateway, so a variable set for one session does
  not reach it once the gateway runs.
- Aider's `AIDER_*` variables win over its configuration file.

> [!warning] Contradiction
> [[local-models-per-agent]] reported on 2026-11-27 that Hermes answered through Ollama with
> `CUSTOM_BASE_URL`. That holds for a first chat; with a running gateway the value of that gateway
> counts. Decided on 2026-12-22: Hermes is no longer offered.

Later measurement of side models, sub-agents and project files: [[local-leak-measurement]].
Hermes again, with a start form that holds the address: [[hermes-session-route-measurement]].

## Significance for Hangar
[[0022-models-and-local-llm-servers]] (amendment "adapters"), [[local-models-per-agent]].
