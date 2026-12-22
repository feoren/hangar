---
title: Local models per agent (Ollama, LM Studio, Llama, Strata, Unsloth, Magnitude)
type: synthesis
tags: [agents, catalog, models, ollama, lm-studio, llama-app, strata, unsloth, magnitude, local-llm]
sources: ["[[0022-models-and-local-llm-servers]]", "[[provider-probe-measurement]]", "[[magnitude-measurement]]", "[[local-adapter-measurement]]", "[[local-leak-measurement]]", "[[hermes-session-route-measurement]]"]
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
while the server keeps its default address: Codex CLI with Ollama and LM Studio
("Server addresses" in [[0022-models-and-local-llm-servers]]).

## Rule
An agent is offered for a server only when the interactive session starts against that server with a
chosen model for this one start, without touching the user's files or a prior setup, and when a
session started that way sends nothing to another model or address: not through side models
(titles, summaries, commits), sub-agents, a resume or a project's own settings. What cannot be
shown is not offered. Hangar may hand over arguments, variables and files of its own in its data
folder (an extension, a settings overlay; [[0022-models-and-local-llm-servers]]). The catalog
requires `{model}` in `local.*.args` or in at least one env value.

Claude Code and Codex CLI were offered before this rule was tightened and have not been examined
against all of it; see "Open".

## Where it stands (2026-12-22)
"measured" means the request was seen at a probe server with path and key
([[local-leak-measurement]], [[local-adapter-measurement]]); "docs" means only the vendor's pages.
Nothing was accepted by a real server except where [[provider-probe-measurement]] says so.

| Agent | Offered servers | Evidence | How, and what holds the session |
| --- | --- | --- | --- |
| Claude Code | all six | measured in parts (Llama, Strata), else docs | variables; `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` keeps settings files from redirecting it, sub-agents are forced onto the model ([[claude-address-measurement]]) |
| Codex CLI | all six | measured (Llama, Strata), else docs | `-c` overrides, `--oss` |
| OpenCode 2.4.6+ | all six | measured | adapter `opencode`: provider and `policies` in `OPENCODE_CONFIG_CONTENT`, every built-in agent on the model, two questions before each start |
| Pi | all six | measured | adapter `pi`: extension |
| Oh My Pi 19.8.9+ | all six | measured | adapter `omp`: extension, `--config` overlay, `--smol`, `--slow`, `--plan` |
| Copilot CLI | all six | measured | `COPILOT_PROVIDER_*`, `--excluded-tools=task`, `COPILOT_PROVIDERS_CONFIG` emptied |
| Aider | all six | measured | `--model`, `--weak-model`, `--editor-model`, address as a flag or `--set-env`, adapter `aider`: `--model-settings-file` |
| Qwen Code 0.31.0+ | all six | measured (OpenAI path) | `--auth-type openai`, `OPENAI_*`, adapter `qwen`: no start with providers in a settings file |
| Goose 1.64.0+ | all but Magnitude | measured (OpenAI and OpenRouter paths) | `--provider`, `--model`, `GOOSE_SUBAGENT_*`, adapter `goose`: no start with a recipe naming provider or model |
| Kimi Code CLI 2.10.2+ | all six | measured (OpenAI path) | `KIMI_MODEL_*`, adapter `kimi`: no resume, no start with `[secondary_model]` |
| Hermes Agent 0.22.2+ | Ollama, LM Studio, Llama, Strata, Magnitude | measured (OpenAI path) | `--ignore-user-config --provider custom --base-url`, a fixed `--toolsets` list, adapter `hermes`: no config of the user's, no resume, no key ([[hermes-session-route-measurement]]) |

## Not offered, and why
Settings > Providers shows one fixed reason from `model_sources_not`, "Not checked" for neither
(`src-tauri/src/model_sources.rs`). A resumed or restored session whose stored choice is no longer
offered starts nothing and says so; it never falls back to the program's own model.

| Agent | Reason | Why |
| --- | --- | --- |
| Goose with Magnitude | `sub_agents_switch_model` | an agent file can name a model, and Magnitude answers an unknown name with another one |
| Hermes Agent with OpenRouter and Unsloth | `keeps_first_settings` | the gateway keeps the keys of its first start; per session a key only goes as an argument |
| Mistral Vibe | `resume_keeps_model` | a resumed conversation keeps its model |
| Crush, ForgeCode, Kode, Droid, OpenClaw | `config_file_only` | a per-session configuration would replace the user's |
| Cline | `writes_user_settings` | `-P` and `-m` are saved as the default |
| Gemini CLI, Antigravity | `other_protocol` | Gemini API only |
| Cursor, Kiro | `login_required` | sign-in through the vendor |
| Amp | `own_models_only` | own models only |
| any adapter below its version | `needs_newer_version` | the menu offers none either |

## Notes on the offered entries
- **Hermes Agent:** the session runs with Hermes' default settings (no MCP servers, approvals and
  toolsets of the user's `config.yaml`, no classic REPL) and without vision, browser, computer use,
  delegation, cron, connections, image generation and speech, because a tool with a model of its own
  would use the cloud keys of the gateway. The start menu says so. A typed `/model <name>` can lead
  to the provider configured in Hermes. With a hostname as server address, Hermes sends an existing
  key named after the domain to it (`llm.example.com` gets `EXAMPLE_API_KEY`). A web search leaves the computer, for a search service and not for a model. Commands that look risky are judged by the session's own model (read in the source, not measured). An unknown model gets Hermes' context length of 256,000 tokens, so
  compression may come late for a small local window.
- **Precedences.** OpenCode: managed settings load after the inline configuration, and a project can
  add `policies`; both show in `models` or `debug config`, and the start is refused. Oh My Pi: the
  `--config` overlay wins over user and project settings. Copilot: a custom agent's `model:` would
  send another name, hence no sub-agents. Aider: a project's `.env` beats variables and
  `.aider.model.settings.yml` can set `api_base`, hence flags and the settings file loaded last.
- **Copilot CLI:** `--model` feeds the provider's model id before `COPILOT_MODEL` (changelog
  1.0.109); `COPILOT_PROVIDER_*` win over a saved `providers.json` (3, 4, 5).
- **Kimi Code CLI:** `KIMI_MODEL_*` build a provider in memory that wins over `default_model` and
  writes nothing (11, 26). A resumed conversation, and each resumed sub-agent, keeps its own model
  ([[local-guard-measurement]]), hence always a fresh start with a chosen one.

> [!question] Unverified
> Whether the real Ollama, LM Studio, Llama, Strata, Unsloth and Magnitude accept what each program
> sends.

## Open
- **Claude Code:** `CLAUDE_CODE_EXTRA_BODY` from a project can still change the model name, not the
  address ([[0022-models-and-local-llm-servers]], "the start decides the address").
- **Codex CLI:** provider and address keys in a project's configuration have no effect
  ([[claude-address-measurement]]); side models and resume were not examined.
- **Goose:** an agent file with `model:` plus a `provider` argument from the model reaches another
  provider of the user's ([[local-guard-measurement]]).
- Mistral Vibe takes `VIBE_PROVIDERS`, `VIBE_MODELS` and `VIBE_ACTIVE_MODEL` as JSON in the
  environment, but a resumed conversation keeps its model ([[local-adapter-measurement]]).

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

"Measured" means run on 2026-12-07 on Windows 11 against a probe server on `127.0.0.1:9931` that
logs the request line and answers 500: Claude Code 2.1.339 sent `POST /v1/messages` with the
model and `Authorization: Bearer llamaapp`; Codex CLI 0.174.0 sent `GET /v1/models` and `POST
/v1/responses` with the model `testmodel` through the `-c` provider; Aider 0.86.2 sent `POST
/v1/chat/completions` with the model, the key from the flag. The same Aider run showed why the
flags are used: the measuring machine's `.aider.conf.yml` held an `openai-api-base` for another
server, which won over the environment and over `--set-env`. Whether llama.app's and Strata's servers accept what these programs send (for example the
Responses API with tools, or a model id that is no entry of `/v1/models`) is open [UNVERIFIED].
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
- Every offered program gets the key from the keychain in an environment variable; Claude Code and
  Codex CLI from the docs (`ANTHROPIC_AUTH_TOKEN={key}`, `env_key=UNSLOTH_API_KEY`), the others as
  measured above.
- The key is bound to the address it was entered for and sent only there ([[0022-models-and-local-llm-servers]]).
- [UNVERIFIED] That Unsloth accepts the Bearer key on `/v1/messages` and on the Responses route as
  it does on Chat Completions; the process names `unsloth-studio` and `unsloth` for the
  "program runs, server off" hint.
- Not tested against a running Unsloth; the server is not installed on the development machine.

## Magnitude (2026-12-22)
The sixth local server, measured with 0.3.48 ([[magnitude-measurement]]). Each API lies below
`/inference`.

Claude Code takes `{base}/inference/anthropic`, the others `{base}/inference/v1`. An unknown model
name gets another model's answer, so every start checks the list first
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
| Pi, Oh My Pi, OpenCode | `HANGAR_LOCAL_KEY={key:<dummy>}` | measured with the dummy |
| GitHub Copilot CLI | `COPILOT_PROVIDER_API_KEY={key:}` (empty without a key, as before) | docs only |
| Aider | no key except Unsloth: a `--openai-api-key` argument is visible to other processes, so never a real key | not offered a key |
| Codex CLI | unchanged: `--oss` for Ollama and LM Studio takes no key, and the Llama and Strata providers would need `env_key` always set, which stops Codex ("Missing environment variable") when no key is stored; a conditional argument is not possible in the catalog | not offered a key |

Unsloth keeps `{key}` (required) for Claude Code and Codex CLI as before.

**Only what works (2026-12-09).** The programs in the "unchanged" rows pass no key (their catalog
entries hold no `{key`; `LocalSpecs::keyless`, `local_keyless` in the profile view). While a server
answers only with its key (`keyNeeded` in its state: the plain request was refused and the one with
the key worked), the window does not offer those programs for it and a start is refused with
`ModelError::KeyNeeded` ("Codex CLI cannot pass a key to Llama (llama.app), which only answers with
one"), on a restore too. Affected: Codex CLI and Aider. Claude Code, Kimi, Copilot CLI, OpenCode,
Pi and Oh My Pi keep the server.

**Add model and remove behind a key.** The installation of a model (Ollama's `POST /api/pull`,
LM Studio's download and its status polls) and the removal (`DELETE /api/delete`) are asked like
every other request: without the key first, with the bound key after a 401 or 403
(`local_keys::send_keyed`). A refusal that stays is `HubError::KeyRefused` ("{server} wants a key or
refuses yours", 12 languages), no longer "too old" or "Hugging Face denies". Both only run at the
server's default address, which is where the key is bound.

Nothing ran against a server with a key [UNVERIFIED]: the header names above are from the docs and
the llama.cpp source, the unit tests use servers of their own.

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
19. Removed with Codebuff, which was discontinued on 2026-12-01.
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
