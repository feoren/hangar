---
title: "Measurement: Magnitude 0.3.48 as a local model server"
type: source
tags: [models, local-llm, magnitude, agents, claude-code, codex, aider, measurement, windows]
sources: []
raw: raw/2026-12-22-magnitude-measurement.md
url: https://github.com/magnitudedev/magnitude
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: Magnitude 0.3.48 as a local model server

Magnitude (Apache-2.0) run on Windows 11 with a 0.8B model, its HTTP interfaces called directly and
five agent programs started against it through a logging proxy
(`raw/2026-12-22-magnitude-measurement.md`).

## Key points
- Default `http://127.0.0.1:10100`. `GET /health` answers without a key and names
  `"service": "magnitude-acn"`. Unknown paths answer 200 with a web page, so a status code alone
  proves nothing.
- **An unknown model name is not refused**: the active local model answers with 200, and is loaded
  if it was stopped.
- `GET /inference/v1/models` gives id (`hf:<owner>/<repo>/<file>.gguf`), name and
  `supported_parameters` (`tools`), but no size and no loaded state.
- OpenAI Chat Completions and Responses below `/inference/v1`, Anthropic Messages below
  `/inference/anthropic`; streaming and tool calls worked on all three.
- Claude Code 2.1.354, Codex CLI 0.179.0 and Aider answered with arguments and variables alone.
  Claude Code assumes a 1M token window for the unknown id.
- Read from the source (commit `0db3298`, `packages/acn/src/server.ts`), not measured: while the
  service starts, `/health` answers 503; another computer gets service, version and state there
  without a key, and needs the network access key for `/inference`.

> [!warning] Contradiction
> Magnitude's documentation, as quoted in the raw file, says that only `/inference/*` is exposed to
> the network. The source answers `/health` there too; Hangar relies on the source. Not measured
> from another computer.

- 30 releases in 16 days: the interface can change quickly.

## Significance for Hangar
Magnitude is the sixth local server ([[0022-models-and-local-llm-servers]],
[[local-models-per-agent]]). Because of the silent substitution, every process start first asks
whether the chosen model is still listed.
