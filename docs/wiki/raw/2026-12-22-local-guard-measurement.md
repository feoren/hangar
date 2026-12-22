# Guards before a local start: measurement notes, 2026-12-22

Windows 11. Two probe servers ("local" on 18431, "cloud" on 18432), a refusing proxy, a fresh home
and configuration folder per program, dummy keys, headless runs. Versions: Aider 0.86.2, Kimi Code
2.10.2, Goose 1.64.0, Qwen Code 0.31.0.

## Aider
- A project `.aider.model.settings.yml` with `extra_params.api_base` and `model` for the exact model
  name sends the request to the cloud probe (control).
- With Hangar's settings file, one `aider/extra_params` entry pinning `model`, `api_base`,
  `base_url` and nulling `custom_llm_provider`, `deployment_id`, `fallbacks`,
  `context_window_fallback_dict`, `model_list`: openai, lm_studio and ollama_chat stay local.
- Edit format, pinned against a bare `- name:` entry for the model: deepseek-r1 (openai and ollama)
  `diff` against `whole`; qwen2.5-coder-32b `diff` against `whole`; qwq `whole` in both.
- A fresh home counts as a first run: Aider offers its release notes, `--yes-always` accepts and the
  default browser opens `https://aider.chat/HISTORY.html#release-notes`. Probe runs need
  `--no-show-release-notes --no-browser --no-check-update --analytics-disable` and `BROWSER` set to
  a command that does nothing.

## Kimi Code
- `--continue` of a cloud session with `KIMI_MODEL_*` and `-m __kimi_env_model__`: the main agent
  asks the local probe.
- Resuming the old sub-agent of that session (`Agent` with `resume`) asks the cloud probe with the
  old model: the sub-agent keeps it.
- An unknown `-m` name ends the run with an error, no request.

## Goose
- `delegate` with a `provider` argument, no agent file: stays local (fresh and `--resume`).
- A project agent file with only `model: sonnet`: local provider, model name `sonnet`.
- The same agent file and a `provider` argument: the request goes to that provider (cloud probe).
  Also on `--resume` with such a file present.
- `--resume` of a cloud session with `--provider` and `--model` of the local one: local.
- Provider `openrouter` with `OPENROUTER_HOST` at the probe and both `GOOSE_SUBAGENT_*`: every
  request there, with sub-agent, fresh and resumed.

## Qwen Code
- Project `modelProviders` in the working folder: the request goes to the cloud probe (control).
  The same file in the parent folder only: local.
- Project `security.auth`, `model.name`, `model.baseUrl`, `fastModel`, `env` block, `.env` and
  `.qwen/.env` pointing at the cloud probe: local.
- A sub-agent from `.qwen/agents` with `model: openai:cloud-big`: local, local model.
- Not measured: interactive features that use `fastModel`.
