# Measurement: Magnitude 0.3.48 as a local model server on Windows

- Date: 2026-12-22
- Paths and keys are masked or generic.

## Setup

- Release `@magnitudedev/cli@0.3.48` (commit `4c7278c7613905b07f7d133cd89a98fe9f3ad002`, published 2026-12-21), Apache-2.0. The npm package 0.0.15 is outdated and was not used.
- Asset `magnitude-cli-only-windows-x64-msvc.tar.gz`, sha256 `896d26e460d506042171546962cce977152f02997d1b540c4d9533a6d72878db`, equal to the entry in `magnitude-release.json` and the GitHub asset digest.
- Windows 11 Pro 10.0.26300, RTX 4070 12 GB, 64 GB RAM, driver 621.47.
- Model `unsloth/Qwen3.5-0.8B-GGUF:Q4_K_M` (738 MB with projector).
- Home, data and cache folders redirected; no installer, no PATH or autostart change, no `connections connect`.
- Telemetry: no analytics SDK found in the TypeScript sources (search for telemetry, posthog, sentry, analytics; only opt-in OTLP through `MAGNITUDE_OTEL_ENDPOINT`). The Rust engine was not audited and no traffic was captured [UNVERIFIED]. Network targets named in the code: huggingface.co, github.com, magnitude.dev (updates). `autoDownloadUpdates: false` was set before the first start.

## Install layout and start

- CLI only: `%USERPROFILE%\.magnitude\cli\<version>\`, `current` names the version, the launcher is copied to `%LOCALAPPDATA%\Programs\Magnitude CLI\magnitude.exe` (install.ps1). Desktop: `%LOCALAPPDATA%\Programs\Magnitude\Magnitude.exe` with `resources\magnitude.exe`.
- macOS: `Magnitude.app` in `/Applications` or `~/Applications`, CLI only `~/.magnitude/bin/magnitude`. Linux: `/usr/bin/magnitude-desktop`, `/usr/lib/magnitude-desktop/resources/magnitude`, CLI only `~/.magnitude/bin/magnitude`. (From sources and docs, not measured.)
- Data: `~/.magnitude` (config.json, models/, logs/, cache/).
- `magnitude serve` runs in the foreground until Ctrl+C. There is no command that stops the server. On Windows it refuses to run outside a kill-on-close job without breakaway, which the launcher provides; the launcher resolves the profile folder with `SHGetKnownFolderPath`, so it cannot be redirected by variables. The test used a small job wrapper with `MAGNITUDE_CLI_LAUNCHER_PROTOCOL=1` instead.
- The desktop app takes over from a headless `serve`; only one serves per computer (docs).
- The engine (`icn-base`, 189 MB) is downloaded at the first start. The first start and every pull benchmark and compile on the GPU for several minutes (100 % load observed).
- Test-only pitfall: in the very deep sandbox path the engine, started by the service, ended with `0xC0000409` before ready, repeatedly; a copy of the same engine folder in a short path (`MAGNITUDE_ICN_PATH`) started. Path length is the likely cause [UNVERIFIED]; a normal profile path is about 70 characters shorter.

## Port, detection, access

- Default `127.0.0.1:10100` (`MAGNITUDE_PORT`, `network.port`). The engine listens on a random loopback port with its own token.
- `GET /health` (no key): `{"service":"magnitude-acn","version":"0.3.48","revision":119,"id":..,"pid":..,"state":{"hardware":{..},"_tag":"Ready"},"rpcVersion":31}`. `service == "magnitude-acn"` identifies it.
- Every unknown GET path outside `/inference` answers 200 with the web app's HTML (also `/api/tags`, `/api/v1/models`, `/v1/models`), so a status code alone proves nothing.
- Loopback needs no key; a wrong bearer token is accepted.
- Foreign `Host`: 421. CORS preflight from a foreign origin: 403; simple GETs answer without `Access-Control-Allow-Origin`.
- Network access is off by default; the LAN address did not answer. With `network.enabled` it needs a key (`Authorization: Bearer` or `x-api-key`), only `/inference/*` is exposed (docs, not measured).

## Model list

`GET /inference/v1/models`: `id` (`hf:<owner>/<repo>/<file>.gguf`), `name`, `owned_by`, `description`, `context_length`, `architecture.input_modalities`, `supported_parameters` (contains `tools`), `reasoning`, `top_provider.max_completion_tokens`. No size, no loaded state, no quantization field (only in the file name). A model appears while it is still compiling.

`magnitude models list --json` (CLI, about 0.5 s) adds `storageBytes`, `acquisitionState._tag` (Downloading, Optimizing, Installed), `acquisitionState.residencyState._tag` (Unloaded/Stopped, Loading, Ready), `servingState.metadata.quantization`, `capabilities.tools`, a memory assessment. The same data travels over the internal `/rpc` (versioned: `rpcVersion` 31); not a stable HTTP API.

**Substitution:** a request naming an unknown model (`nope`, `gpt-6`, `claude-opus-4-1`) is answered 200 by the active local model, and loads it when stopped.

A first request loads the model by itself; idle models unload after 60 minutes by default.

## APIs (measured)

| Route | Non-stream | Stream | Tool call |
| --- | --- | --- | --- |
| `POST /inference/v1/chat/completions` | 200 | SSE, `[DONE]` | yes, `finish_reason: tool_calls` |
| `POST /inference/v1/responses` | 200 | SSE, `response.*` events | yes, `function_call` |
| `POST /inference/anthropic/v1/messages` | 200 | SSE, Anthropic events | yes, `tool_use` |
| `.../messages/count_tokens` | 200 | | |

Reasoning comes as `reasoning_content` / `thinking`. Without `max_tokens` the 0.8B model generated for more than 4 minutes.

## Agents (measured through a logging proxy, empty homes)

| Agent | Version | Way | Result |
| --- | --- | --- | --- |
| Claude Code | 2.1.354 | `ANTHROPIC_BASE_URL=<base>/inference/anthropic`, `ANTHROPIC_AUTH_TOKEN=<any>`, `ANTHROPIC_API_KEY=""`, `CLAUDE_CODE_ATTRIBUTION_HEADER=0`, `--model <id>` | answers, Read and Glob tool round trips; warns that it assumes a 1m context for the unknown id; `HEAD .../api/hello` 404 is harmless |
| Codex CLI | 0.179.0 | `-c model_provider=magnitude -c model_providers.magnitude.{name,base_url=<base>/inference/v1,wire_api=responses} -m <id>` | answers and calls tools (executions rejected only by `exec` approval mode); "model metadata not found" warning |
| OpenCode | 2.4.6 | `OPENCODE_CONFIG_CONTENT` with an `@ai-sdk/openai-compatible` provider | answers, 12 tools sent |
| Pi | 1.8.0 | `models.json` in a redirected `PI_CODING_AGENT_DIR`, `openai-completions` | read tool round trip |
| Aider | installed | `--model openai/<id> --openai-api-base <base>/inference/v1 --openai-api-key <any>` | answers |

Not measured (not installed, judged from the catalog recipe): Copilot CLI (`COPILOT_PROVIDER_BASE_URL`, responses), Kimi, Qwen Code (OpenAI variables): likely. Goose, omp, Hermes: their local recipes use provider types bound to Ollama or LM Studio APIs; open.

## Download, load, delete

- CLI: `models pull <owner/repo[:QUANT]|HF link>` returns at once, the service downloads; progress through `models list --json`; `cancel`, `load`, `stop`, `rm`, `search`, `recommend`, `show <repo> --json`, most with `--json`; errors as `{"error":{"code","message"}}`. Measured: pull, list, show, stop, load, rm.
- `rm` removes a model Magnitude downloaded; models found in other apps' folders are only hidden.
- Only listed families run (Qwen 3.5 to 4, Gemma 4, LFM, Nemotron 3, Muse Glimmer, Inkling 2, DeepSeek V4.1, GLM-5.3 Flash, Amazon Ergo, Mistral 5). `show bartowski/Llama-3.2-1B-Instruct-GGUF` rates every variant `Unsupported`.
- Magnitude scans the Hugging Face, LM Studio, llama.cpp and Ollama model folders by itself.
- After `rm`, a 256 MB `models/.storage-probe` file remained.

## Maturity

- Repository created 2026-06-12, 23,9xx stars, 160 open issues (incl. PRs) on 2026-12-22.
- 0.3.19 (12-06) to 0.3.48 (12-21): 30 releases in 16 days, several per day. No stated API stability.
- Open Windows reports: #775 updates, #774 Oh My Pi connect, #662 rename EPERM, #676 `0xc0000409` on Intel Arc, #686 very slow on RTX 3060.
- Brand: Apache-2.0 section 6 grants no trademark rights; logo files are in `assets/brand/`; no brand guideline was found [UNVERIFIED].
