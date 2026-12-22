# Measurement: can a local session reach another model or address? (2026-12-22)

Platform: Windows 11 Pro 10.0.26300. OpenCode 2.4.6, Pi 1.8.0, Oh My Pi 19.8.9, Goose 1.64.0, Qwen
Code 0.31.0, GitHub Copilot CLI 1.0.129, Aider 0.86.2, Kimi Code CLI 2.10.2 (npm, scratch folder),
Claude Code 2.1.355.

## Setup

Two probe servers on loopback: the "local" one (port 18431) and the "cloud" one (port 18432). Fresh
home and configuration folders per run, `HTTP_PROXY`/`HTTPS_PROXY` pointing at a logging proxy that
refuses everything (loopback excluded). No real model server was contacted. Hostile settings were
written into the redirected home or the throwaway project, naming the cloud probe.

## Path and key per server (model id `local:probe-q4:abc123`, one short run each)

`{key}` of Unsloth was a test marker; "none" means no Authorization header.

| Program | Ollama | LM Studio | Llama | Strata | Unsloth | Magnitude |
| --- | --- | --- | --- | --- | --- | --- |
| Pi | /v1/chat/completions, `ollama` | same, `lm-studio` | same, `llama-app` | same, `strata` | same, the key | /inference/v1/chat/completions, `magnitude` |
| Oh My Pi | /v1/chat/completions, `ollama` | same, `lm-studio` | same, `llama-app` | same, `strata` | same, the key | /inference/v1/chat/completions, `magnitude` |
| OpenCode | /v1/chat/completions, `ollama` | same, `lm-studio` | same, `llama-app` | same, `strata` | same, the key | /inference/v1/chat/completions, `magnitude` |
| Copilot CLI | /v1/responses, none | same, none | same, none | same, none | same, the key | /inference/v1/responses, none |
| Aider | /api/chat, none | /v1/chat/completions, `dummy-api-key` | same, `llama-app` | same, `strata` | same, the key | /inference/v1/chat/completions, `magnitude` |

The servers were one probe; the rows show what each catalog entry sends, not what the real server
accepts.

## Results per program

- **OpenCode:** `policies` (deny `provider.use` `*`, allow `hangar-local`) in the inline
  configuration keep titles, pinned agents, `--model` of another provider and `run --continue` of a
  cloud session from reaching it (the latter two end with "Model unavailable"). A project's own
  `policies` allowing `*` shows in `opencode models`; a project redefining the model (`modelID`)
  shows as a second document with the provider in `debug config`. Managed settings load after the
  inline configuration (source at v2.4.6) and are covered by the same two questions. Gate plugin and
  adapter together: a denied write did not happen, an allowed one did.
- **Pi:** gate and extension together: a denied write did not happen. No sub-agents and no second
  model built in (source).
- **Oh My Pi:** with `--model` alone, titles and sub-agents went to cloud roles of the user's or
  project's settings. With `--config <overlay>` (every role the local model, `retry.modelFallback`
  false, `models.offline`, model-calling tools off) plus `--smol`, `--slow`, `--plan`: no request to
  the cloud probe with cloud roles, `agentModelOverrides`, agent frontmatter, `fallbackChains`,
  `--continue` of a cloud session, the local server down, and in the terminal interface. Gate and
  adapter together: a denied write did not happen. Not run: judge, auto thinking, vision, remote
  compaction, MCP sampling, third-party plugins.
- **Goose:** the `delegate` tool takes `provider` and `model`. `GOOSE_SUBAGENT_PROVIDER`/`MODEL`
  override those, but not a project recipe's `goose_provider` (request at the cloud probe) or an
  agent file's `model:` (another model name). `--no-profile --with-builtin developer` removes the
  tool for a new session; `session --resume` restores the saved extensions.
- **Qwen Code:** a project's `.qwen/settings.json` with `modelProviders` for the same model id took
  the requests to its address; an agent file and `fastModel` could name another model. With a system
  settings file (`QWEN_CODE_SYSTEM_SETTINGS_PATH`) defining the provider, a project provider of its
  own name (`providerProtocol`) with the same model id still got both requests and the key.
- **Copilot CLI:** a custom agent's `model:` and the `task` tool's `model` sent another model name
  to the local address; with `--excluded-tools=task` there is no such request. Built-in agents,
  `--continue` of a session of another model and `--agent` used the session's model. With
  `COPILOT_PROVIDERS_CONFIG` naming a file the local model was not used; with the variable empty a
  `providers.json` in the Copilot home changed nothing. A project's `.github/copilot/settings.json`
  naming a model changed nothing.
- **Aider:** without flags a project's `.env` sent Ollama requests to the cloud probe (19
  requests); `.aider.model.settings.yml` with `extra_params.api_base` moved any route, also through
  a `model-settings-file` entry in `.aider.conf.yml`. With `--model`, `--weak-model`,
  `--editor-model`, the address as `--openai-api-base` or `--set-env`, and `--model-settings-file`
  naming plain entries for the model and `aider/extra_params`, all three routes stayed local against
  all of these.
- **Kimi Code CLI 2.10.2:** `KIMI_MODEL_BASE_URL=<server>/inference/v1` sends
  `POST /inference/v1/chat/completions`; the key goes as `Authorization: Bearer`. `--continue` of a
  session started on a configured cloud model stayed on that model despite `KIMI_MODEL_*`. With
  `[secondary_model]` set, a sub-agent ran on that model.
- **Claude Code 2.1.355:** a project's `.claude/settings.json` with `env.ANTHROPIC_BASE_URL` sent a
  session started with `ANTHROPIC_BASE_URL` in the environment, including the token, to the
  project's address (`-p` run). `--settings '{"env":{"ANTHROPIC_BASE_URL":...}}'` kept it local.
  Not fixed yet.

## Incident

To install Kimi into the scratch folder, `npm install` was first run in a folder without a
`package.json`; it wrote into an unrelated project file in the user's temp folder. The added
dependency line, the installed packages and the new lock file were removed again.
