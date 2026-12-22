# Measurement: local model servers per agent, adapters and resume (2026-12-22)

Platform: Windows 11 Pro 10.0.26300. Programs installed on the machine: GitHub Copilot CLI
1.0.129, Hermes Agent 0.22.2 (`bb834a2`), OpenCode 2.4.6, Pi 1.8.0, Aider 0.86.2, Cline 3.0.77.
Installed only into scratch folders for this measurement: Qwen Code 0.31.0, Oh My Pi 19.8.9 (with
Bun from npm), Goose 1.64.0 (release zip), Mistral Vibe 3.2.7 (uv), Crush 1.1.0, Kode 2.2.1.

## Setup

- A probe server (Python, standard library) on loopback ports that answers `GET .../models`,
  `POST .../chat/completions` and `POST .../responses` with a short "probe ok" and logs method,
  path, model and a masked `Authorization`.
- Every program ran with its home and config folders redirected into the scratch folder, with
  `HTTP_PROXY`/`HTTPS_PROXY` pointing at a closed port (loopback excluded), except where noted.
- Interactive runs in a Windows pseudo console.
- No model server other than the probe was used for the results below.

## Results

Request reached the probe at the given address with the model id unchanged:
Copilot (`/inference/v1/responses`; with a key `Authorization: Bearer`), OpenCode (config with a
provider of its own, `{env:NAME}` for the key, headless and TUI), Pi (extension with
`registerProvider`, `-e`, headless and TUI), Oh My Pi (the same extension, `--model
<provider>/<id>`), Goose (`openai` provider with `OPENAI_HOST` and `OPENAI_BASE_PATH`), Qwen Code
(OpenAI variables), Aider (`AIDER_OPENAI_API_KEY` and `--openai-api-base`), Vibe (`VIBE_PROVIDERS`,
`VIBE_MODELS`, `VIBE_ACTIVE_MODEL`), Hermes (`-z`, `--provider ollama`, `CUSTOM_BASE_URL`, only on
the first start of its gateway).

### OpenCode 2.4.6

- A project `opencode.json` with another model loses against `OPENCODE_CONFIG_CONTENT`.
- `run --continue` of a conversation with another model keeps that model; with `agents.build.model`
  in the inline configuration it takes the configured one. The TUI with `--continue` took the
  configured one in both cases.
- `disabled_providers` naming the provider, without agent models: the run answered with OpenCode's
  own free cloud model (`deepseek-v4.1-flash-free`) without a warning. With agent models set it
  ended with "No model is available".
- `enabled_providers` without the provider (global or project file): the run answered with the
  user's other model. Neither `enabled_providers` nor `policies` in the inline configuration
  overrides this.
- `opencode models --standalone`, in the same folder with the same environment, lists the model only
  when the provider may be used; 1.3 s.
- Incident: the `disabled_providers` run above was made before the proxy was closed, so the prompt
  "say ok" reached OpenCode's free cloud service once.

### Pi 1.8.0 and Oh My Pi 19.8.9

- Without the extension, `--provider hangar-local` (Pi) and `--model hangar-local/<id>` (Oh My Pi)
  stop with an error; a broken extension stops Pi with "No models available".
- `--continue` of a conversation with another model used the model from the command line.
- `apiKey: "$NAME"` is the variable in Pi; Oh My Pi sent the text `$NAME` as the key and needs the
  bare name.

### Goose 1.64.0

- `run --resume` with variables only sent the saved model (`other-model`) to the new server; with
  `--provider openai --model <id>` it sent the chosen one.

### Aider 0.86.2

- `AIDER_OPENAI_API_BASE` and `AIDER_OPENAI_API_KEY` win over `.aider.conf.yml` and a `.env` with
  `OPENAI_*`; a `.env` with `AIDER_OPENAI_API_KEY` wins over the environment. With
  `--openai-api-base` as a flag no file moves the address.

### Mistral Vibe 3.2.7

- The three variables win over the user's and the project's `config.toml` for a new conversation.
- `--continue` of a conversation with another model kept that model and provider.

### Hermes Agent 0.22.2

- Chats go through a background gateway per profile (`gateway run --idle-exit`), started by the
  first chat with its environment. A second chat with another `CUSTOM_BASE_URL` was sent to the
  first address (`chat --cli -q`). `--base-url` is not passed on. `CUSTOM_BASE_URL` is not among
  the variables a client hands the gateway (`agent/session_client_env.py`). A `.env` in the home
  wins over the environment.
- The install on the machine had a pending dependency update; the chats ran with the previous
  dependencies.

### Qwen Code 0.31.0

- `--continue --chat-recording` used the model and address of the new start.
- A `modelProviders` entry in the user's settings with the same model id and `envKey` sends to the
  address written there.

## Against the real Magnitude 0.3.49

One short Copilot run was started against it. Magnitude began loading the model for it, the model
was stopped ("UserStop") about 20 seconds later, and no answer arrived. No further request was made,
so nothing below "probe" counts as measured against Magnitude.

## Not run

llama.app, Strata, Unsloth, LM Studio and Ollama were not contacted; their rows rest on the probe and
on their documented OpenAI-compatible routes. Kimi Code CLI, Droid, ForgeCode and OpenClaw were not
run. Crush and Kode were looked at only for a per-session configuration: both only offer to replace
the user's configuration folder.
