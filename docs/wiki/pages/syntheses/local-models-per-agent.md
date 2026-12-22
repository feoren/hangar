---
title: Local models per agent (Ollama, LM Studio, Llama, Strata, Unsloth, Magnitude)
type: synthesis
tags: [agents, catalog, models, ollama, lm-studio, llama-app, strata, unsloth, magnitude, local-llm]
sources: ["[[0022-models-and-local-llm-servers]]", "[[provider-probe-measurement]]", "[[magnitude-measurement]]"]
created: 2026-11-27
updated: 2026-12-22
---

# Local models per agent (Ollama, LM Studio, Llama, Strata, Unsloth, Magnitude)

Cloud providers (OpenRouter) are in [[cloud-models-per-agent]].

Which catalog agents Hangar starts against a local Ollama (`{base}` = `http://127.0.0.1:11434`)
or LM Studio (`{base}` = `http://127.0.0.1:1234`) server, through the `local` field of
`src-tauri/src/agent_catalog.toml` ([[0022-models-and-local-llm-servers]], [[catalog]]). Since
2026-12-03 `{base}` is the address set in Settings > Providers when there is one (another port or
another computer in the network). An entry without `{base}` cannot follow it and is offered only
while the server keeps its default address: Codex CLI (both servers) and Hermes Agent with LM
Studio ("Server addresses" in [[0022-models-and-local-llm-servers]]).

## Rule
An agent is offered for a server only when its official docs, README or source show that the
interactive session starts against that server with a chosen model from command line arguments
and environment variables alone: no edit of the user's config files, no prior interactive setup
(login, `/connect`, onboarding), no file written by Hangar. Partial evidence means not offered.
The catalog requires `{model}` in `local.*.args` or in at least one env value
([[0022-models-and-local-llm-servers]]), so a program that takes the model only from a variable
can be offered too.

All sources were read on 2026-11-27. Source code links name the commit or tag that was read.
Nothing on this page was run against a live server.

## Table
Args are what Hangar appends after the catalog's `args`; env is set for the session.

| Agent | Ollama | LM Studio | Sources |
| --- | --- | --- | --- |
| Claude Code (`claude`) | offered: `--model {model}`; `ANTHROPIC_BASE_URL={base}`, `ANTHROPIC_AUTH_TOKEN=ollama`, `ANTHROPIC_API_KEY=` (empty) | offered: `--model {model}`; `ANTHROPIC_BASE_URL={base}`, `ANTHROPIC_AUTH_TOKEN=lmstudio`, `CLAUDE_CODE_ATTRIBUTION_HEADER=0` | [[0022-models-and-local-llm-servers]] |
| Codex CLI (`codex`) | offered: `--oss --local-provider ollama -m {model}` | offered: `--oss --local-provider lmstudio -m {model}` | [[0022-models-and-local-llm-servers]] |
| Aider (`aider`) | offered: `--model ollama_chat/{model}`; `OLLAMA_API_BASE={base}` | offered: `--model lm_studio/{model}`; `LM_STUDIO_API_BASE={base}/v1`, `LM_STUDIO_API_KEY=dummy-api-key` | [[0022-models-and-local-llm-servers]] |
| Hermes Agent (`hermes`) | offered: `chat --cli --provider ollama -m {model}`; `CUSTOM_BASE_URL={base}/v1` | offered: `chat --provider lmstudio -m {model}` | 1, 2 |
| GitHub Copilot CLI (`copilot`) | offered: `--model {model}`; `COPILOT_PROVIDER_BASE_URL={base}/v1`, `COPILOT_PROVIDER_API_KEY=` (empty), `COPILOT_PROVIDER_WIRE_API=responses` | offered: the same; GitHub takes any OpenAI-compatible server with its `/v1` URL, LM Studio serves `/v1/responses` (no page names both together) | 3, 4, 5, 25 |
| Qwen Code (`qwen`) | offered: `--auth-type openai --model {model}`; `OPENAI_BASE_URL={base}/v1`, `OPENAI_API_KEY=ollama`, `OPENAI_MODEL={model}` | offered: same args; `OPENAI_BASE_URL={base}/v1`, `OPENAI_API_KEY=lm-studio`, `OPENAI_MODEL={model}` | 6 |
| Oh My Pi (`omp`) | offered: `--model ollama/{model}`; `OLLAMA_BASE_URL={base}`, `OMP_SKIP_SETUP=1` | offered: `--model lm-studio/{model}`; `LM_STUDIO_BASE_URL={base}/v1`, `OMP_SKIP_SETUP=1` | 7 |
| Gemini CLI (`gemini`) | not offered: `GOOGLE_GEMINI_BASE_URL` only speaks the Gemini API, which neither server serves | not offered: same | 8 |
| Antigravity CLI (`agy`) | not offered: Gemini API only, an API key needs `modelProvider` in its settings file, local servers only in the SDK | not offered: same | 9 |
| Cursor CLI (`cursor-agent`) | not offered: no base URL option, sign-in required, requests go through Cursor's servers | not offered: same | 10 |
| Kimi Code CLI (`kimi`) | offered: no args; `KIMI_MODEL_NAME={model}`, `KIMI_MODEL_API_KEY=ollama`, `KIMI_MODEL_PROVIDER_TYPE=openai`, `KIMI_MODEL_BASE_URL={base}/v1` | offered: the same with `KIMI_MODEL_API_KEY=lm-studio` | 11, 26 |
| Kiro CLI (`kiro-cli`) | not offered: hosted models only, sign-in required | not offered: same | 12 |
| OpenCode (`opencode`) | not offered: 2.x has no `--model` on the full TUI (only `opencode run` and `opencode mini`); 1.x would work with `OPENCODE_CONFIG_CONTENT`, but one catalog entry serves both lines | not offered: same | 13 |
| Goose (`goose session`) | offered: no args; `GOOSE_PROVIDER=ollama`, `GOOSE_MODEL={model}`, `OLLAMA_HOST={base}` | offered: no args; `GOOSE_PROVIDER=lmstudio`, `GOOSE_MODEL={model}`, `LMSTUDIO_HOST={base}` (the provider id and host variable from the source at v1.61.1) | 14 |
| Crush (`crush`) | not offered: local providers only through its config file, no base URL variable, no model flag | not offered: same | 15 |
| Pi (`pi`) | not offered: Ollama and LM Studio only through `~/.pi/agent/models.json` | not offered: same | 16 |
| ForgeCode (`forge`) | not offered: a provider needs an entry in its credentials file; env variables are migrated into that file once | not offered: same | 17 |
| Kode CLI (`kode`) | not offered: models are profiles in `~/.kode.json`; `--model` only reaches print mode | not offered: same | 18 |
| Codebuff (`codebuff`) | not offered: no model flag, account required, own endpoints only through the interactive `/byok` | not offered: same | 19 |
| Cline CLI (`cline`) | not offered: `-P ollama -m <model>` works on the default address only (no base flag at the root) and Cline saves provider and model as its new default | not offered: same with `-P lmstudio` | 20 |
| Mistral Vibe (`vibe`) | not offered: local models need `[[providers]]` and `[[models]]` in `config.toml`; `--model` picks a configured alias | not offered: same | 21 |
| Droid (`droid`) | not offered: own models only in `customModels` of `~/.factory/settings.json` | not offered: same | 22 |
| Amp (`amp`) | not offered: hosted models only | not offered: same | 23 |
| OpenClaw (`openclaw tui --local`) | not offered: `openclaw tui` has no model or provider flag; Ollama needs `openclaw.json` | not offered: LM Studio only through `openclaw onboard`, which writes the config | 24 |

## Notes on the offered entries
- **Hermes Agent, Ollama:** local Ollama is Hermes' custom endpoint ("base URL
  `http://localhost:11434/v1`, no key"). The first entry used `--provider custom --base-url`,
  which the owner saw fail with "provider 'custom' resolved without credentials (no endpoint or
  API key configured)": in Hermes at `bb834a2cb329b27d67958036039d3e4fe9749a54` (2026-10-18)
  `chat` parses `--base-url` and `--api-key` but the classic chat never receives them
  (`_CHAT_PASSTHROUGH` and `cmd_chat` in `hermes_cli/main.py`), so the bare `custom` provider is
  left without endpoint and key (`_raise_for_credentialless_bare_custom` in
  `hermes_cli/runtime_provider.py`). The entry now uses the alias `ollama`, which resolves to the
  custom endpoint, with the endpoint from `CUSTOM_BASE_URL` (an endpoint source the resolver
  names, `_raise_if_local_alias_missing_endpoint`). Measured on Windows 11 on 2026-11-27 with
  that Hermes and Ollama serving `gemma4:12b`: `CUSTOM_BASE_URL=http://127.0.0.1:11434/v1 hermes
  chat --cli --provider ollama -m gemma4:12b -Q -q "Antworte nur mit OK"` answered `OK`; the same
  with `--provider custom` failed with the message above, with and without `--api-key ollama`.
  `--cli` keeps the classic REPL (`_resolve_use_tui`).
- **Hermes Agent, both servers:** on an install where no provider is configured at all, the
  classic chat shows its first-run prompt ("Run setup now?") before argv is used
  (`_has_any_provider_configured` and `_first_run_setup_guard` in `hermes_cli/main.py`). The
  official installer starts the setup wizard right away (source 2), so a set up Hermes is the
  normal case; Hangar offers the entries for that case.
- **Copilot CLI:** the variables are the ones Ollama's page gives; `--model` feeds the provider's
  model id before `COPILOT_MODEL` (changelog 1.0.109). GitHub calls the `COPILOT_PROVIDER_*`
  variables legacy next to `providers.json`; they take precedence over a saved `providers.json`
  unless the user's own `COPILOT_PROVIDERS_CONFIG` names a file.
- **Qwen Code:** all three `OPENAI_*` variables must be set for env auth, so the key is a dummy.
  `--auth-type openai` because a saved `security.auth.selectedType` (for example Qwen OAuth) wins
  over the environment. The interactive UI opens its auth dialog at startup only when no auth
  type is resolved (`unAuthenticated` in `packages/cli/src/ui/auth/useAuth.ts`), and
  `argv.authType` comes first in that resolution (`packages/cli/src/config/config.ts`).
- **Goose:** `GOOSE_PROVIDER` and `GOOSE_MODEL` "override the config file for that process";
  `goose session` stops with "No provider configured" only when no source has one
  (`resolve_provider_and_model` in `crates/goose-cli/src/session/builder.rs`). The documented
  `goose session` options list no `--provider` or `--model` (the source at v1.61.1 has them,
  `ModelOptions` in `crates/goose-cli/src/cli.rs`); Hangar uses the documented variables. On a
  resume, the provider and model saved with the session come before the variables (same
  function), so a resumed Goose session keeps the model it was started with.
- **Oh My Pi:** Ollama and LM Studio are built-in keyless providers discovered without
  `models.yml`; a user's own `ollama` or `lm-studio` provider in `models.yml`, or one in
  `disabledProviders`, takes precedence. Implicit Ollama uses `openai-responses`.

> [!question] Unverified
> No entry was run live. In particular: whether Oh My Pi resolves `--model ollama/...` before
> discovery ends; the lowest Ollama version with `/v1/responses` (Copilot, Oh My Pi).

- **Kimi Code CLI:** `KIMI_MODEL_*` build a provider in memory that wins over `default_model`
  and writes nothing (env-vars.md). The TUI asks for `/login` only while no model is resolved
  (`welcome.ts`), and the env overlay sets one (`envOverlay.ts`), so the first launch needs no
  login; this is read from the code, the docs do not say it. The defaults for capabilities and
  context size (`image_in,thinking`, 262144) rarely fit a local model.
- **Goose, LM Studio:** the declarative provider definition names `lmstudio`, reads
  `LMSTUDIO_HOST` (without `/v1`, it appends `/v1/chat/completions`) and needs no key; the
  environment wins over the config file.

## Open
- OpenCode 2.x was measured on 2026-12-05 ([[provider-probe-measurement]]) and is still not offered, for
  Ollama and LM Studio as for OpenRouter: the model comes from `OPENCODE_CONFIG_CONTENT`, which the gate
  already uses and a catalog entry cannot merge (JSON braces, 1.x and 2.x schemas), and an id outside its
  own list silently starts another model ([[cloud-models-per-agent]]).
- Mistral Vibe could take `VIBE_PROVIDERS`, `VIBE_MODELS` and `VIBE_ACTIVE_MODEL` as JSON in the
  environment (tests and source at v3.1.5); whether the environment reaches its app server is not
  verified.

## Llama (llama.app) and Strata (2026-12-07)
Two more local servers, offered by the same rule as above. Both speak the OpenAI API under `/v1`
(Chat Completions and Responses) and the Anthropic Messages API at `POST /v1/messages`; neither
speaks the Gemini API. Facts read on 2026-12-07:
- **Llama (llama.app)**, the desktop app of the llama.cpp team and Hugging Face (`https://llama.app/docs/api`):
  base `http://127.0.0.1:9931/v1`, `GET /v1/models`, `POST /v1/chat/completions`, `/v1/responses`,
  `/v1/completions`, `/v1/embeddings`, `POST /v1/messages` and `/v1/messages/count_tokens`, the
  native llama.cpp server paths `/health`, `/props`, `/slots`; an optional `--api-key` (Bearer).
  macOS, Windows 11 (Store), Linux only as CLI (`llama serve`). The page names no license; the
  Windows app repository (ggml-org/Llama-Windows) is MIT. Ollama's `/api/tags` is not named, so it
  is not assumed.
- **Strata** (`github.com/Niko1221/Strata`, MIT; `docs/AI_REFERENCE.md`, `docs/DETAILS.md`): default
  `http://127.0.0.1:8080` (the port can be changed), OpenAI Chat Completions and Responses at
  `/v1`, Anthropic Messages at `POST /v1/messages` with the base URL without `/v1`; `GET /v1/models`
  (OpenAI fields plus context limits, only the loaded model per one page and "unloaded" per
  another), `GET /health`, `GET /props`, `GET /metrics` (JSON, or Prometheus text with
  `?format=prometheus`, its own values under the prefix `strata:`). The `model` field of a request
  is not matched against the loaded model. An API key is optional; its header for ordinary clients
  is not named.

| Agent | Llama (llama.app) and Strata | Evidence |
| --- | --- | --- |
| Claude Code (`claude`) | offered: `--model {model}`; `ANTHROPIC_BASE_URL={base}` (no `/v1`), `ANTHROPIC_AUTH_TOKEN=llamaapp` / `strata`, `ANTHROPIC_API_KEY=` (empty), `CLAUDE_CODE_ATTRIBUTION_HEADER=0` | measured |
| Codex CLI (`codex`) | offered: `-c model_provider=<id>`, `-c model_providers.<id>.name=...`, `.base_url={base}/v1`, `.wire_api=responses`, `-m {model}`; follows an address set in Settings | measured |
| Aider (`aider`) | offered: `--model openai/{model} --openai-api-base {base}/v1 --openai-api-key <placeholder>` | measured |
| GitHub Copilot CLI (`copilot`) | offered: as for LM Studio (`COPILOT_PROVIDER_BASE_URL={base}/v1`, empty key, `COPILOT_PROVIDER_WIRE_API=responses`) | docs only |
| Kimi Code CLI (`kimi`) | offered: `KIMI_MODEL_*` with type `openai` and `{base}/v1` | docs only |
| Qwen Code (`qwen`) | offered: `--auth-type openai --model {model}`, `OPENAI_BASE_URL={base}/v1`, a placeholder key, `OPENAI_MODEL={model}` | docs only |
| Gemini CLI, Antigravity | not offered, `other_protocol` (Gemini API only) | as for LM Studio |
| Cursor, Kiro, Codebuff | not offered, `login_required` | as for LM Studio |
| Pi, Crush, Forge, Kode, Droid, OpenClaw, OpenCode, Vibe | not offered, `config_file_only` (Crush: `config_file_only` too) | as for LM Studio |
| Cline | not offered, `writes_user_settings` | as for LM Studio |
| Amp | not offered, `own_models_only` | as for LM Studio |
| Goose, Hermes Agent, Oh My Pi | not checked: their built-in routes are provider names for Ollama and LM Studio (`GOOSE_PROVIDER=lmstudio`, `--provider lmstudio`, `lm-studio/...`), a generic OpenAI route was not looked at | open |

"Measured" means run on 2026-12-07 on Windows 11 against a probe server on `127.0.0.1:9931` that
logs the request line and answers 500: Claude Code 2.1.339 sent `POST /v1/messages` with the
model and `Authorization: Bearer llamaapp`; Codex CLI 0.174.0 sent `GET /v1/models` and `POST
/v1/responses` with the model `testmodel` through the `-c` provider; Aider 0.86.2 sent `POST
/v1/chat/completions` with the model, the key from the flag. The same Aider run showed why the
flags are used: the measuring machine's `.aider.conf.yml` held an `openai-api-base` for another
server, which won over the environment and over `--set-env`. "Docs only" rows follow the pages and
sources already cited for LM Studio in the table above and the vendors' statement that both servers
are OpenAI-compatible; those programs were not installed here. Nothing ran against a real
llama.app or Strata [UNVERIFIED]: whether their servers accept what these programs send (for
example the Responses API with tools, or a model id that is no entry of `/v1/models`) is open.
Strata's own docs say its `model` field is not matched.

How the servers are found is in [[0022-models-and-local-llm-servers]] (amendment 2026-12-07): Llama
by `GET /v1/models`, Strata by its own `strata:` metrics, so that another service on port 8080 is
never taken for it. Whether `/metrics` needs the API key is [UNVERIFIED]; with a key set, Hangar
shows Strata and Llama as not running.

## Unsloth (2026-12-08)
The fifth local server, read from Unsloth's documentation and source (nothing was run here).
Unsloth Studio listens on `http://127.0.0.1:8888` (Jupyter's default port too, so the port alone
proves nothing). Facts:
- `GET /api/liveness` answers `{"service": "Unsloth UI Backend", ...}` without a key: Hangar's only
  marker. `/v1/models` and the inference routes need `Authorization: Bearer sk-unsloth-...`; the key
  is created in Studio under Settings > API.
- OpenAI Chat Completions and Responses under `/v1`, Anthropic Messages at `POST /v1/messages`.
- Offered: Claude Code (`ANTHROPIC_BASE_URL={base}`, `ANTHROPIC_AUTH_TOKEN={key}`) and Codex CLI
  (`model_provider=unsloth`, `wire_api=responses`, `env_key=UNSLOTH_API_KEY`). Every other agent has
  a `model_sources_not` reason. Aider is left out on purpose (2026-12-08 follow-up): its environment
  loses to `.aider.conf.yml` and the project's `.env` (measured for the other servers, see the
  catalog), so a real OpenAI key from there would be sent to Unsloth; reason `config_file_only`.
- The key is bound to the address it was entered for and sent only there ([[0022-models-and-local-llm-servers]]).
- [UNVERIFIED] That Unsloth accepts the Bearer key on `/v1/messages` and on the Responses route as
  it does on Chat Completions; the process names `unsloth-studio` and `unsloth` for the
  "program runs, server off" hint.
- Not tested against a running Unsloth; the server is not installed on the development machine.

## Magnitude (2026-12-22)
The sixth local server, measured with 0.3.48 ([[magnitude-measurement]]). Each API lies below
`/inference`.

| Agent | What Hangar passes |
| --- | --- |
| Claude Code | `--model {model}`; `ANTHROPIC_BASE_URL={base}/inference/anthropic`, `ANTHROPIC_AUTH_TOKEN={key:magnitude}`, `ANTHROPIC_API_KEY=` (empty), `CLAUDE_CODE_ATTRIBUTION_HEADER=0` |
| Codex CLI | `model_provider=magnitude` with `base_url={base}/inference/v1`, `wire_api=responses`, no key |
| Aider | `--model openai/{model} --openai-api-base {base}/inference/v1 --openai-api-key magnitude` (a placeholder) |

Copilot CLI, Kimi and Qwen Code would take the same addresses, but nothing ran: not checked. Goose,
Oh My Pi and Hermes use provider types bound to Ollama or LM Studio. An unknown model name gets
another model's answer, so every start checks the list first
([[0022-models-and-local-llm-servers]]).

## Keys for the local servers (2026-12-09)
Every local server may have an API key in Hangar (Settings > Providers, below its address). Unsloth
demands one; for Ollama, LM Studio, Llama, Strata and Magnitude (its network access) it is optional and only for a
person who runs the server with one. Facts read on 2026-12-09:
- **Ollama** (`https://docs.ollama.com/api/authentication`): "The local API at
  `http://localhost:11434` does not require authentication." Only direct cloud inference at
  `https://ollama.com/api` and `/v1` takes a key, as `Authorization: Bearer`. So a key for a local
  Ollama exists only where a reverse proxy in front of it asks for a bearer token (a 401 or 403 from
  the proxy); that is not Ollama's own feature and the proxy's status code is whatever it sends.
- **LM Studio** (`https://lmstudio.ai/docs/developer/core/authentication`): off by default ("By
  default, LM Studio does not require authentication"); switched on in Developer > Server Settings,
  tokens are made under "Manage Tokens" and shown once. The page's REST example sends
  `Authorization: Bearer $LM_API_TOKEN`. It names no endpoint list and no status code for a missing
  or wrong token [UNVERIFIED]; Hangar treats 401 and 403 alike.
- **Llama (llama.app) / llama-server** (llama.cpp `tools/server/README.md` and `server-http.cpp`,
  master, read 2026-12-09): `--api-key KEY` (comma-separated list, env `LLAMA_API_KEY`) and
  `--api-key-file`. The key is read from `Authorization` (a `Bearer ` prefix is stripped), else from
  `X-Api-Key`. A missing or wrong key answers **401** with `{"error": {"message": "Invalid API
  Key", "type": "authentication_error", "code": 401}}`. Public without a key: `/health`,
  `/v1/health` and the embedded UI paths; `/v1/models` is not in that list, so it needs the key.
  Whether llama.app's own server passes `--api-key` through is not documented on its page
  [UNVERIFIED].
- **Strata** (`github.com/Niko1221/Strata`, `docs/DETAILS.md`): `"api_key"` in its config file or
  `--api-key`, also `STRATA_API_KEY`; several keys as a list; `--no-api-key` says "no key" on purpose.
  "These endpoints require the API key when one is configured": `/props`, `/slots`, `/v1/models` and
  the `/v1/*` routes. A request without the key answers **403** (the same status as a `Host` name that
  is not allowed or a foreign browser origin, so 403 alone does not prove a missing key). A
  Prometheus scraper "sends it as a bearer token", the only header the docs name; `AI_REFERENCE.md`
  only says "Use the actual configured API key when authentication is enabled". Whether `/health`
  and `/metrics` are exempt, and the header of ordinary clients, are not stated [UNVERIFIED]; Hangar
  sends `Authorization: Bearer`.

**What Hangar does.** (Details of the retry rule: [[0022-models-and-local-llm-servers]].) The key is stored per server (keychain account `local_<server>`), bound to
the address it was entered for and sent only there ([[0022-models-and-local-llm-servers]]). The probe
of Ollama, LM Studio, Llama and Strata asks without a key first, exactly as before; only an answer
of 401 or 403 repeats the same request with the key, so a server that wants none never sees it. A
refusal that stays is the hint "key missing" (none stored), "key refused" (stored, bound) or "key
address" (stored for another address). A 403 from Strata's `/metrics` without a stored key says
nothing (port 8080 is a common one: Jenkins and many other services answer so), so it is no hint;
only with a key stored, or with public metrics and a refused `/v1/models`, Strata is named.

**Which agent gets the key.** Only where the program takes a bearer token from an environment
variable it reads anyway, written in the catalog as `{key:dummy}`: the stored key, or the dummy the
entry always had when none is stored (or it is bound to another address). Whatever else a start
needs stays as it was, so a keyless server and Ollama without a key behave unchanged.

| Agent | Key for Ollama, LM Studio, Llama, Strata | Evidence |
| --- | --- | --- |
| Claude Code | `ANTHROPIC_AUTH_TOKEN={key:<dummy>}` (sent as a bearer token; measured with the dummy at Llama and Strata, see above) | env, from the docs |
| Kimi Code CLI | `KIMI_MODEL_API_KEY={key:<dummy>}` (type `openai`) | docs only |
| Qwen Code | `OPENAI_API_KEY={key:<dummy>}` | docs only |
| GitHub Copilot CLI | `COPILOT_PROVIDER_API_KEY={key:}` (empty without a key, as before) | docs only |
| Aider (all four) | unchanged, no key: Llama and Strata take a `--openai-api-key` argument (visible to other processes, so never a real key), Ollama's `OLLAMA_API_BASE` carries none, and LM Studio's `LM_STUDIO_API_KEY` stays the dummy `dummy-api-key`: a `.env` in the project can move Aider's base address (measured for the other servers, see above), and a real key would follow it to another host | not offered a key |
| Codex CLI | unchanged: `--oss` for Ollama and LM Studio takes no key, and the Llama and Strata providers would need `env_key` always set, which stops Codex ("Missing environment variable") when no key is stored; a conditional argument is not possible in the catalog | not offered a key |
| Goose, Oh My Pi, Hermes Agent | unchanged: built-in provider names with a host only, no documented key variable checked | not offered a key |

Unsloth keeps `{key}` (required) for Claude Code and Codex CLI as before.

**Only what works (2026-12-09).** The programs in the "unchanged" rows pass no key (their catalog
entries hold no `{key`; `LocalSpecs::keyless`, `local_keyless` in the profile view). While a server
answers only with its key (`keyNeeded` in its state: the plain request was refused and the one with
the key worked), the window does not offer those programs for it and a start is refused with
`ModelError::KeyNeeded` ("Codex CLI cannot pass a key to Llama (llama.app), which only answers with
one"), on a restore too. Affected: Codex CLI, Aider (all four servers), Goose, Oh My Pi and Hermes
Agent for the servers they list. Claude Code, Kimi, Qwen and Copilot CLI keep the server.

**Add model and remove behind a key.** The installation of a model (Ollama's `POST /api/pull`,
LM Studio's download and its status polls) and the removal (`DELETE /api/delete`) are asked like
every other request: without the key first, with the bound key after a 401 or 403
(`local_keys::send_keyed`). A refusal that stays is `HubError::KeyRefused` ("{server} wants a key or
refuses yours", 12 languages), no longer "too old" or "Hugging Face denies". Both only run at the
server's default address, which is where the key is bound.

Nothing ran against a server with a key [UNVERIFIED]: the header names above are from the docs and
the llama.cpp source, the unit tests use servers of their own.

## Reasons shown in Settings
Settings > Providers lists every catalog agent against OpenRouter, Ollama, LM Studio, Llama, Strata,
Unsloth and Magnitude: "Yes" where
the catalog has a launch, "No" with one fixed reason from `model_sources_not`, "Not checked" for
neither. The categories ([[0022-models-and-local-llm-servers]], `src-tauri/src/model_sources.rs`):

| Reason | Meaning | Agents (2026-12-05) |
| --- | --- | --- |
| `own_models_only` | only the vendor's own models | Amp |
| `config_file_only` | the model can only be set in a configuration | Pi, Crush, Forge, Kode, Droid, OpenClaw, OpenCode, Vibe (local) |
| `login_required` | sign-in routes requests through the vendor | Cursor, Kiro, Codebuff |
| `no_model_per_start` | no model choice at the start | Crush (OpenRouter) |
| `key_as_argument_only` | the key could only go as an argument | Cline (OpenRouter) |
| `other_protocol` | speaks the Gemini API | Gemini CLI, Antigravity |
| `writes_user_settings` | the start would save the choice as the default | Cline (local) |

Mistral Vibe with OpenRouter is the one entry that is not checked.

## Sources
1. Hermes Agent at `28ef6e4e7d1df3015bf786dea6b0d355baf5c211`:
   https://github.com/NousResearch/hermes-agent/blob/28ef6e4e7d1df3015bf786dea6b0d355baf5c211/website/docs/reference/cli-commands.md,
   https://github.com/NousResearch/hermes-agent/blob/28ef6e4e7d1df3015bf786dea6b0d355baf5c211/website/docs/integrations/providers.md,
   https://github.com/NousResearch/hermes-agent/blob/28ef6e4e7d1df3015bf786dea6b0d355baf5c211/hermes_cli/_parser.py,
   https://github.com/NousResearch/hermes-agent/blob/28ef6e4e7d1df3015bf786dea6b0d355baf5c211/hermes_cli/main.py,
   https://github.com/NousResearch/hermes-agent/blob/28ef6e4e7d1df3015bf786dea6b0d355baf5c211/hermes_cli/main_tui_launch.py
2. Ollama, Hermes: https://docs.ollama.com/integrations/hermes
3. Ollama, Copilot CLI: https://docs.ollama.com/integrations/copilot-cli
4. Copilot CLI changelog (read at 1.0.116): https://raw.githubusercontent.com/github/copilot-cli/main/changelog.md
5. GitHub docs: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-byok-models,
   https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli,
   https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference
6. Qwen Code at `1a5c8bb49fa388b81e4df8dcf7b37f47a3d8ca07`:
   https://github.com/QwenLM/qwen-code/blob/1a5c8bb49fa388b81e4df8dcf7b37f47a3d8ca07/packages/cli/src/utils/modelConfigUtils.ts,
   https://github.com/QwenLM/qwen-code/blob/1a5c8bb49fa388b81e4df8dcf7b37f47a3d8ca07/packages/cli/src/config/top-level-options.ts,
   https://github.com/QwenLM/qwen-code/blob/1a5c8bb49fa388b81e4df8dcf7b37f47a3d8ca07/packages/cli/src/config/config.ts,
   https://github.com/QwenLM/qwen-code/blob/1a5c8bb49fa388b81e4df8dcf7b37f47a3d8ca07/packages/cli/src/ui/auth/useAuth.ts,
   https://github.com/QwenLM/qwen-code/blob/1a5c8bb49fa388b81e4df8dcf7b37f47a3d8ca07/docs/users/configuration/auth.md,
   https://github.com/QwenLM/qwen-code/blob/1a5c8bb49fa388b81e4df8dcf7b37f47a3d8ca07/docs/users/configuration/model-providers.md
7. Oh My Pi at `deddfd6134fbe856ef01cc306fb716fe6b91daa4`:
   https://github.com/can1357/oh-my-pi/blob/deddfd6134fbe856ef01cc306fb716fe6b91daa4/docs/providers.md,
   https://github.com/can1357/oh-my-pi/blob/deddfd6134fbe856ef01cc306fb716fe6b91daa4/docs/cli-reference.md,
   https://github.com/can1357/oh-my-pi/blob/deddfd6134fbe856ef01cc306fb716fe6b91daa4/docs/environment-variables.md
8. Gemini CLI: https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/configuration.md;
   Ollama API: https://docs.ollama.com/api/openai; LM Studio API: https://lmstudio.ai/docs/developer
9. Antigravity: https://antigravity.google/docs/install?tab=cli, https://antigravity.google/docs/cli/reference/,
   https://antigravity.google/docs/sdk/local-models/
10. Cursor CLI: https://cursor.com/docs/cli/reference/parameters
11. Kimi Code at `9304e3b26dc67cecbcdccc5c6af584f26713cf4c`:
    https://github.com/MoonshotAI/kimi-code/blob/9304e3b26dc67cecbcdccc5c6af584f26713cf4c/docs/en/configuration/env-vars.md,
    https://github.com/MoonshotAI/kimi-code/blob/9304e3b26dc67cecbcdccc5c6af584f26713cf4c/docs/en/guides/getting-started.md
    (section "First launch")
12. Kiro: https://kiro.dev/docs/cli/chat/model-selection/, https://kiro.dev/docs/cli/authentication
13. OpenCode at `v2.4.2`: https://github.com/anomalyco/opencode/blob/v2.4.2/packages/cli/src/commands/commands.ts,
    https://github.com/anomalyco/opencode/blob/v2.4.2/services/site/src/docs/v1/content/cli.mdx,
    https://opencode.ai/docs/providers/
14. Goose at `v1.61.1`: https://github.com/aaif-goose/goose/blob/v1.61.1/documentation/docs/guides/config-files.md,
    https://github.com/aaif-goose/goose/blob/v1.61.1/documentation/docs/guides/goose-cli-commands.md,
    https://github.com/aaif-goose/goose/blob/v1.61.1/documentation/docs/guides/custom-distributions.md,
    https://github.com/aaif-goose/goose/blob/v1.61.1/documentation/docs/getting-started/providers.md,
    https://github.com/aaif-goose/goose/blob/v1.61.1/crates/goose-cli/src/session/builder.rs,
    https://github.com/aaif-goose/goose/blob/v1.61.1/crates/goose-cli/src/cli.rs,
    https://github.com/aaif-goose/goose/blob/v1.61.1/crates/oi-kit-providers/src/declarative/definitions/lmstudio.json
15. Crush: https://github.com/charmbracelet/crush/blob/main/README.md
16. Pi at `315e4c78c051392ba3598fc2b9d1e10904100b58`:
    https://github.com/earendil-works/pi/blob/315e4c78c051392ba3598fc2b9d1e10904100b58/packages/coding-agent/docs/models.md
17. ForgeCode at `a22b49288856d5b3f3ca57e8532683d54a662c8c`:
    https://github.com/tailcallhq/forgecode/blob/a22b49288856d5b3f3ca57e8532683d54a662c8c/crates/forge_repo/src/provider/provider_repo.rs
18. Kode CLI at `2b8a532ce9a7d4ca287306eceed446373fb79002`:
    https://github.com/shareAI-lab/Kode-CLI/blob/2b8a532ce9a7d4ca287306eceed446373fb79002/apps/cli/src/entrypoints/cli/cliParser/rootAction.ts
19. Codebuff (repository CodebuffAI/freebuff at `d1ffb2e390da0068957f946dad64f3da8c7afd45`):
    https://github.com/CodebuffAI/freebuff/blob/d1ffb2e390da0068957f946dad64f3da8c7afd45/cli/src/cli-args.ts,
    https://github.com/CodebuffAI/freebuff/blob/d1ffb2e390da0068957f946dad64f3da8c7afd45/cli/src/commands/byok.ts
20. Cline CLI: https://docs.cline.bot/cli/cli-reference.md; source `apps/cli/src/main.ts` in
    https://github.com/cline/cline at `cbc7d14`
21. Mistral Vibe: https://docs.mistral.ai/vibe/code/cli/work-with-cli, https://docs.mistral.ai/vibe/code/cli/offline-models
22. Droid: https://docs.factory.com/cli/byok/overview, https://docs.factory.com/reference/cli-reference
23. Amp: https://ampcode.com/manual, https://ampcode.com/models
24. OpenClaw: https://docs.openclaw.ai/cli/tui, https://docs.openclaw.ai/providers/ollama,
    https://docs.openclaw.ai/providers/lmstudio, https://lmstudio.ai/docs/integrations/openclaw
25. LM Studio, OpenAI compatible endpoints: https://lmstudio.ai/docs/developer/openai-compat
26. Kimi Code at `62402f173c5a838a1c1f8fa263b637a22486fa39`:
    https://github.com/MoonshotAI/kimi-code/blob/62402f173c5a838a1c1f8fa263b637a22486fa39/docs/en/configuration/env-vars.md,
    https://github.com/MoonshotAI/kimi-code/blob/62402f173c5a838a1c1f8fa263b637a22486fa39/packages/agent-core-v2/src/app/kosongConfig/envOverlay.ts,
    https://github.com/MoonshotAI/kimi-code/blob/62402f173c5a838a1c1f8fa263b637a22486fa39/apps/kimi-code/src/tui/components/chrome/welcome.ts
