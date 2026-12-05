---
title: "Measurement: OpenRouter and local servers through a probe server"
type: source
tags: [measurement, openrouter, copilot, hermes, pi, opencode, catalog, windows]
sources: []
raw: raw/2026-12-05-provider-probe-measurement.md
url: https://openrouter.ai/docs/cookbook/coding-agents/hermes-integration.md
retrieved: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
---

# Measurement: OpenRouter and local servers through a probe server

Copilot CLI 1.0.121, Hermes Agent 0.22.2, Pi 1.8.0 and OpenCode 2.4.4 on Windows 11, each started
with the arguments and variables a catalog entry would give it, against a small local server that
records how the request arrives (path, model id, masked `Authorization`). Dummy keys, an isolated
home per program, no outside traffic except one incident noted below. Record:
`raw/2026-12-05-provider-probe-measurement.md`.

## Key points

- **Copilot CLI:** `--model <id>` with `COPILOT_PROVIDER_BASE_URL` and `COPILOT_PROVIDER_API_KEY`
  reaches `POST <base>/chat/completions` with the id unchanged (`probe/model:free`,
  `qwen/qwen3-coder:free`), the key as a Bearer token and no GitHub sign-in, headless and in a
  pseudo console. No wire API variable: chat completions. For an id outside its catalog it warns
  and uses default token limits. The `COPILOT_PROVIDER_TYPE` variable is not needed.
- **Hermes Agent:** `chat --cli --provider openrouter -m <id>` with `OPENROUTER_API_KEY` and
  `OPENROUTER_BASE_URL` starts without the setup question and sends the id unchanged. A key in
  `<HERMES_HOME>/.env` wins over the environment (measured), so a user's own key there is used.
  A fresh data root first installs Hermes' own Python runtime (about 1.2 GB), a one-time cost of
  the program.
- **Pi:** `--model openrouter/<id>` with `OPENROUTER_API_KEY` sends the id unchanged, also with `/`
  and `:free`; an id outside its list gets a warning ("Using custom model id") and works. Only
  suffixes it names as thinking levels (`:high`) are cut. It has no variable for the address, so
  the probe redirected it through a test `models.json`.
- **OpenCode 2.4.4:** `model` in `OPENCODE_CONFIG_CONTENT` works for an id in OpenCode's own list
  and silently starts another model for one that is not (`stepfun/step-5` for
  `qwen/qwen3-coder:free`).

## Significance for Hangar

Copilot CLI, Hermes Agent and Pi are offered for OpenRouter ([[cloud-models-per-agent]]). OpenCode
is not, for OpenRouter, Ollama or LM Studio: the silent substitution, the shared
`OPENCODE_CONFIG_CONTENT` with the gate's JSON, the 1.x and 2.x schemas and the catalog's
placeholder rule (`{` and `}`) together exceed what a catalog entry can carry
([[local-models-per-agent]], [[0038-cloud-model-providers]]).

> [!question] Unverified
> Oh My Pi and Kimi Code CLI are not installed here; their OpenRouter entries rest on their docs.
> Pi's own OpenRouter base address was not measured (the probe replaced it); a typed prompt in
> Copilot's TUI was blocked by its folder trust question, so only the headless request shows the
> path.

> [!warning] Incident
> One interactive Pi run in a scratch home without the `models.json` sent a dummy key to the real
> `openrouter.ai` once and got `401`. Nothing else left the machine.
