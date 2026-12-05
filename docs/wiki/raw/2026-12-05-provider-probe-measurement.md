# Measurement: OpenRouter and local servers through a probe server (2026-12-05)

Platform: Windows 11 Pro (build 26300). Programs: GitHub Copilot CLI 1.0.121, Hermes Agent
0.22.2+1636.gbb834a2 (2026.9.24), Pi 1.8.0, OpenCode 2.4.4. Python 3.14 for the probe.

Question: does each program, started with the arguments and variables a catalog entry would give
it, send its request to the address in `{base}`, with the model id unchanged (with `/` and
`:free`) and the key in an `Authorization` header, without a login, a setup question or a file
Hangar would have to write?

## Setup

- A probe server (about 90 lines of Python, standard library only) on `127.0.0.1:18080`. It
  answers `GET .../models` with one model, `POST .../chat/completions` with a short streamed or
  plain "probe ok", and anything else with 404. For every request it appends one JSON line: method,
  path, `model` and `stream` of the body, the top-level body keys, the user agent, and
  `Authorization` / `x-api-key` masked to the first four characters and the length.
- Dummy keys only (`dummy-or-key-000N`). No real key, no account.
- Each program ran with `HOME`, `USERPROFILE` and the `XDG_*` folders in a scratch folder, so
  nothing read or wrote the owner's configuration. Hermes also got its own `HERMES_HOME`.
- Headless runs started the program with a prompt and closed its stdin; interactive runs started
  it in a Windows pseudo console (ConPTY, created with ctypes), typed a prompt and read the
  screen.
- `{base}` for OpenRouter is `https://openrouter.ai/api/v1`; here it was `http://127.0.0.1:18080/api/v1`.

## Copilot CLI 1.0.121

```
COPILOT_PROVIDER_BASE_URL=http://127.0.0.1:18080/api/v1 COPILOT_PROVIDER_API_KEY=dummy-or-key-0001
copilot --model probe/model:free -p "say ok"
```

Answer `probe ok`, exit 0. Probe log:
`POST /api/v1/chat/completions model="probe/model:free" stream=true authorization="Bearer dumm...17"
user-agent="OpenAI/JS 5.20.1" keys=[messages, model, stream, stream_options, tools]`.
Again with `qwen/qwen3-coder:free` and without `COPILOT_PROVIDER_TYPE`: the same. No wire API
variable was set, so the request is chat completions.

Interactive (ConPTY, `--model qwen/qwen3-coder:free`, the same two variables): the TUI started,
showed its usual "Confirm folder trust" question for the new folder and, at the bottom,
`Model "qwen/qwen3-coder:free" is not in the built-in catalog. Using defaults for: prompt tokens
(COPILOT_PROVIDER_MAX_PROMPT_TOKENS), output tokens (COPILOT_PROVIDER_MAX_OUTPUT_TOKENS).` No
sign-in screen. The typed prompt hit the trust question, so no request in this run.

## Hermes Agent 0.22.2

```
HERMES_HOME=<scratch>\.hermes OPENROUTER_API_KEY=dummy-or-key-0003 OPENROUTER_BASE_URL=http://127.0.0.1:18080/api/v1
hermes chat -q "say ok" --provider openrouter -m qwen/qwen3-coder:free
```

First start with an empty `HERMES_HOME`: Hermes prepared its own Python runtime for that data
root (`Preparing the isolated Hermes runtime`, about 1.2 GB under the scratch folder, from the
package index; one start timed out in the middle and was killed, the second finished). That is
the program's own installer and has nothing to do with the provider. Second start: answer
`probe ok`, exit 0. Probe log: five `GET /api/v1/models...` (model list, the model's own entry
`/api/v1/models/qwen/qwen3-coder:free`) with the bearer token, one `POST /api/api/show`, then
`POST /api/v1/chat/completions model="qwen/qwen3-coder:free"` (twice: a title request without
tools, then the chat with tools) with `Bearer dumm...17`, user agent `OpenAI/Python 2.24.0`.

Interactive (`chat --cli --provider openrouter -m qwen/qwen3-coder:free`, the same variables):
the banner, tools and skills list, the model `qwen3-coder:free` in the status line and the prompt
box. No "Run setup now?" question and no login.

Override check: with `OPENROUTER_API_KEY=file-key-9999` in `<HERMES_HOME>/.env` and the dummy key in
the environment, the probe saw `Bearer file...13`: the file wins over the environment.

## Pi 1.8.0

Pi offers no variable for OpenRouter's address, so the probe run pointed the built-in provider at
the probe through a test `models.json` in the scratch agent folder
(`{"providers":{"openrouter":{"baseUrl":"http://127.0.0.1:18080/api/v1"}}}`). Environment:
`OPENROUTER_API_KEY=dummy-or-key-0004`, `PI_OFFLINE=1`.

- `pi -p "say ok" --model openrouter/qwen/qwen3-coder:free`: `probe ok`, exit 0, with the warning
  `Model "qwen/qwen3-coder:free" not found for provider "openrouter". Using custom model id.`
  Probe log: `POST /api/v1/chat/completions model="qwen/qwen3-coder:free"`, `Bearer dumm...17`,
  user agent `pi/1.8.0`.
- `--model openrouter/google/gemma-4-31b-it:free` (an id in Pi's own list): the same without the
  warning; the id arrives as `google/gemma-4-31b-it:free`.
- `--model openrouter/anthropic/claude-sonnet-5:high`: the `:high` was read as a thinking level and
  removed from the id (`model="anthropic/claude-sonnet-5"`, `thinking` in the body). Pi sends this
  Anthropic model to `/v1/messages` (`x-api-key`) below the same base, which the probe did not
  serve (404); with the built-in base that path is OpenRouter's. Only the suffixes Pi names as
  thinking levels are cut.
- Interactive (ConPTY, `--model openrouter/qwen/qwen3-coder:free`): the TUI started, the prompt
  produced `probe ok` and one request as above.
- Incident: one interactive run in a scratch home without that `models.json` reached the real
  `openrouter.ai` with the dummy key once and got `401`. Nothing else left the machine.

## OpenCode 2.4.4

`opencode run --standalone "say ok"` with `OPENROUTER_API_KEY=dummy-or-key-0005` and
`OPENCODE_CONFIG_CONTENT` (the path the Hangar gate uses; the program has no `--model` on its full
TUI). The probe address went in through `providers.openrouter.settings.baseURL`.

- `{"model":"openrouter/qwen/qwen3-coder:free", ...}`: the run printed `build · stepfun/step-5`
  and the probe saw `model="stepfun/step-5"`. The id was not in OpenCode's own model list, so it
  silently started another model.
- `{"model":"openrouter/google/gemma-4-31b-it:free", ...}` (an id in its list): `probe ok`, the
  probe saw `model="google/gemma-4-31b-it:free"` with `Bearer dumm...17`.
- `opencode models --standalone` lists `openrouter/~anthropic/claude-fable-latest` and similar
  aliases next to `openrouter/<vendor>/<id>:free` entries.

## Not run

Oh My Pi and Kimi Code CLI are not installed here; their entries rest on their documentation.
No program was run against a real key, a real account or a real model.
