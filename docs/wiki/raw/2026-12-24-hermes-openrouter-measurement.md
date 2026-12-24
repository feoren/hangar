# Measurement: Hermes Agent against OpenRouter with its own key (2026-12-24)

Platform: Windows 11 Pro 10.0.26300. Hermes Agent 0.22.2.

## Setup

- A scratch `HERMES_HOME` with all home variables redirected into the same scratch folder; the
  installed code was run unchanged with its own Python. No real key, no request to OpenRouter.
- Probe servers on loopback: "openrouter" (reached by `OPENROUTER_BASE_URL` in the scratch `.env` or
  the `base_url` of the stored credential), "config" (the provider in `config.yaml`), and a proxy
  that answers 403 to everything else.
- Command: `hermes chat --cli --provider openrouter -m acme/chosen:free -q <text>`.

- The key in `auth.json` was stored with
  `hermes auth add openrouter --type api-key --label <name> --api-key <dummy>` (exit 0, source
  `manual`); without `--label` the command asks for one. Only its `base_url` was then changed in the
  file, to the probe.

## Results

| Case | Result |
| --- | --- |
| key in `.env`, another provider and model in `config.yaml` | answered by "openrouter" with the chosen model and Hermes' key, 20 tools; the title request too; no chat request to "config" |
| gateway already running, two sessions at once with different models | each kept its own model |
| `--resume <id>` with the same arguments, or with none | same model |
| `--resume <id>` with another `-m` | exit 2, the model differs from the session's launch |
| no key in Hermes | exit 1 with a vague message ("Run /model to switch or hermes doctor"); nothing sent to another provider |
| key only in `auth.json`, `config.yaml` with `provider: openai-codex` | answered by "openrouter" with the stored key and the chosen model |
| the same with a `fallback_providers` entry, OpenRouter answering | answered by "openrouter"; no chat request to the fallback |
| key only in `auth.json`, `config.yaml` with `provider: custom` and a `base_url` | exit 1, "No API key found for provider 'openrouter'" |
| interactive, without `-q` | the prompt appears, no setup question |

The case before the last follows from `_openrouter_should_use_pool` in
`hermes_cli/runtime_provider.py`: with `provider: auto` or `custom` and a `base_url` in the config the
stored credentials are skipped (`auto` read in the code, not measured); a key in `.env` works with
`custom` (first case).

## Not measured

- A typed message in the interactive screen: the test's input never arrived, so no request was seen.
- A failing OpenRouter with `fallback_providers` set.
- The real OpenRouter.
