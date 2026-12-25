---
title: Cloud models per agent (OpenRouter)
type: synthesis
tags: [agents, catalog, models, openrouter, cloud]
sources: ["[[hermes-openrouter-measurement]]", "[[0038-cloud-model-providers]]", "[[provider-probe-measurement]]", "[[hermes-key-and-fallback-measurement]]"]
created: 2026-11-30
updated: 2026-12-25
---

# Cloud models per agent (OpenRouter)

Which catalog agents Hangar starts against OpenRouter through the `remote.openrouter` field of
`src-tauri/src/agent_catalog.toml` ([[0038-cloud-model-providers]]). `{base}` is
`https://openrouter.ai/api` for `protocol = "anthropic"` and `https://openrouter.ai/api/v1` for
`protocol = "openai"`; `{key}` is the OpenRouter key from the keychain, in env values only.

## Rule
The same as for local servers ([[local-models-per-agent]]): an agent is offered only when its
official docs, README or source show that the interactive session starts against OpenRouter with
a chosen model from command line arguments and environment variables alone: no edit of the
user's config files, no prior interactive setup, no file written by Hangar. Partial evidence
means not offered. In addition the key must reach the program through a variable, never an
argument. One exception: Hermes Agent gets no key and answers with its own.

All sources were read on 2026-11-30.

> [!warning] Contradiction
> Hermes Agent was offered with Hangar's key and left out on 2026-12-22: its gateway keeps the key of
> its first start ([[hermes-session-route-measurement]]). Since 2026-12-24 it is offered again and
> answers with the key stored in Hermes itself ([[hermes-openrouter-measurement]]).
> Qwen Code, Goose and Kimi Code are offered with a check before the start
> ([[local-guard-measurement]], [[local-models-per-agent]]).

## Offered (version 1)

| Agent | Args | Env | Sources |
| --- | --- | --- | --- |
| Claude Code (`claude`) | `--model {model}` | `ANTHROPIC_BASE_URL={base}` (anthropic), `ANTHROPIC_AUTH_TOKEN={key}`, `ANTHROPIC_API_KEY=` (empty), `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_DEFAULT_FABLE_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL` each `{model}` | 1, 2 |
| Codex CLI (`codex`) | `-c model_provider=openrouter -c model_providers.openrouter.name=OpenRouter -c model_providers.openrouter.base_url={base} -c model_providers.openrouter.env_key=OPENROUTER_API_KEY -c model_providers.openrouter.wire_api=responses -m {model}` (openai) | `OPENROUTER_API_KEY={key}` | 3, 4, measurement below |
| Aider (`aider`) | `--model openrouter/{model} --set-env OPENROUTER_API_BASE={base}` (openai) | `OPENROUTER_API_KEY={key}`, `OPENROUTER_API_BASE={base}` | 5, 17, 18, 19 |
| Qwen Code (`qwen`) | `--auth-type openai --model {model}` | `OPENAI_BASE_URL={base}` (openai), `OPENAI_API_KEY={key}`, `OPENAI_MODEL={model}` | 6 |
| Goose (`goose session`) | none | `GOOSE_PROVIDER=openrouter`, `GOOSE_MODEL={model}`, `OPENROUTER_API_KEY={key}`, `OPENROUTER_HOST={base}` (origin: `https://openrouter.ai`) | 7, 20 |
| GitHub Copilot CLI (`copilot`) | `--model {model}` | `COPILOT_PROVIDER_BASE_URL={base}` (openai), `COPILOT_PROVIDER_API_KEY={key}` | 13, [[provider-probe-measurement]] |
| Hermes Agent (`hermes`) | `chat --cli --provider openrouter -m {model}` | none; the key stored in Hermes answers | 15, [[hermes-openrouter-measurement]] |
| Oh My Pi (`omp`) | `--model openrouter/{model}` | `OPENROUTER_API_KEY={key}`, `OMP_SKIP_SETUP=1` (openai) | 30 |
| Kimi Code CLI (`kimi`) | none | `KIMI_MODEL_NAME={model}`, `KIMI_MODEL_API_KEY={key}`, `KIMI_MODEL_PROVIDER_TYPE=openai`, `KIMI_MODEL_BASE_URL={base}` (openai) | 14 |

## Notes on the offered entries
- **Claude Code:** OpenRouter's guide sets the base without `/v1` (with `/v1` the requests go to
  `/v1/v1/messages` and fail) and requires `ANTHROPIC_API_KEY` to be explicitly empty. The alias
  variables are documented by Claude Code (source 2) and used by OpenRouter's guide; Hangar points
  all of them and the sub-agent model at the chosen model, so a sub-agent or `/model opus` never
  asks OpenRouter for an Anthropic alias it does not serve. Hangar's own sub-agent default model
  (`agent_models.rs`) is applied before the model's env and so gives way to it.
- **Codex CLI:** OpenRouter's own page (source 4) configures `config.toml`; Hangar sets the same
  provider for one start with `-c` overrides. Codex parses a `-c` value as TOML and takes it as a
  string when that fails (source 3), so the bare values above are strings. Every argument passes
  `batch::argument_ok`. Measured on Windows 11 with Codex CLI 0.172.0 on 2026-11-30, in a scratch
  folder with `codex exec --skip-git-repo-check <the args above> -m openai/gpt-5-mini "say ok"`:
  without `OPENROUTER_API_KEY` the header said `provider: openrouter` and the run stopped with
  `Missing environment variable: OPENROUTER_API_KEY`; with a dummy key it got `401 Unauthorized:
  User not found., url: https://openrouter.ai/api/v1/responses`. The configuration is taken and
  OpenRouter serves the Responses API (source 4). It warns `Model metadata for ... not found` for
  non-OpenAI models.
- **Qwen Code:** OpenAI-compatible auth from the environment needs `OPENAI_API_KEY`; a
  provider-specific key variable alone does not select the auth type (source 6), so the OpenRouter
  key goes into `OPENAI_API_KEY`. `--auth-type openai` as for the local servers.
- **Goose:** the provider id `openrouter` and the key variable `OPENROUTER_API_KEY` are in the
  source (`OPENROUTER_PROVIDER_NAME`, `ConfigKey::new("OPENROUTER_API_KEY", ...)` in
  `crates/oi-kit-providers/src/openrouter.rs` at v1.61.1); `GOOSE_PROVIDER` and `GOOSE_MODEL`
  override the config file for the process (source 7). On a resume the saved provider and model
  win, as with Ollama.
- **Pinned addresses (Aider, Goose):** both know OpenRouter's address themselves, but a project's
  files could change it and so receive the key. Aider loads `~/.aider/oauth-keys.env`, `~/.env`,
  `<git root>/.env`, `./.env` and `--env-file` with `override=True` (later wins), and only then
  applies `--set-env` (`load_dotenv_files` and the `set_env` loop in `aider/main.py` at v0.86.1,
  source 17); `--env-file` adds to that list, there is no switch to turn the loading off (none
  found in `main.py` or `args.py`). A `--set-env` on the command line replaces a `set-env` list of
  a `.aider.conf.yml`, since ConfigArgParse 1.7.1 (pinned by Aider) discards a config key already
  given on the command line (source 18). LiteLLM takes the OpenRouter base from
  `OPENROUTER_API_BASE` (`api_base or litellm.api_base or get_secret_str("OPENROUTER_API_BASE") or
  "https://openrouter.ai/api/v1"` in `litellm/main.py`, at v1.111.1 and in 1.75.0, which Aider
  0.86.1 pins, source 19). Hangar therefore passes `--set-env OPENROUTER_API_BASE={base}`: the
  value is an address, no secret, so an argument is fine. Goose reads `OPENROUTER_HOST` (default
  `https://openrouter.ai`, the provider appends `api/v1/...`) through `get_param`, which takes the
  environment before the config files (source 20), so Hangar sets it.

## Added on 2026-12-05
Five entries, three of them measured against a local probe server
([[provider-probe-measurement]]): the program started with the arguments and variables above, the
request reached `{base}`, the id arrived unchanged with its `/` and `:free`, the key as a Bearer
token, no login and no setup question.
- **Copilot CLI 1.0.121:** measured headless and in a pseudo console. The variables beat a saved
  `providers.json` (the help text: only `COPILOT_PROVIDERS_CONFIG` beats them), which settles the
  contradiction below. The wire API stays unset (chat completions, which OpenRouter serves). An id
  outside Copilot's catalog warns and uses default token limits.
- **Hermes Agent 0.22.2:** uses and bills the OpenRouter key stored in Hermes, never Hangar's; the
  start menu says so. Without one Hangar stops the start and names the command that stores one,
  as Hermes itself only shows a failed request. A key stored with
  `hermes auth add` is ignored while the user's config names `provider: custom` with a `base_url`; one
  in `.env` works, so the menu names both ways. `~/.hermes/.env` can also
  name another address, and the user's `fallback_providers` answer when OpenRouter fails
  ([[hermes-key-and-fallback-measurement]]).
- **Pi 1.8.0:** measured headless and interactive. The address is Pi's own (no variable); the user's
  `models.json` can change it. Only suffixes Pi reads as thinking levels (`:high`) are cut from an
  id; `:free` is kept. Ollama and LM Studio stay out ([[local-models-per-agent]]).
- **Oh My Pi and Kimi Code CLI:** not installed here, so documentation only (sources 14, 30): the
  provider `openrouter` with `OPENROUTER_API_KEY` and `--model openrouter/<id>` in Oh My Pi
  (v19.4.4), the in-memory `KIMI_MODEL_*` provider in Kimi as for the local servers. Ids outside
  Oh My Pi's built-in list are open.
- **OpenCode 2.4.4 was measured and left out.** The model is a key of its configuration, which it
  reads from `OPENCODE_CONFIG_CONTENT`: for an id in OpenCode's own list the request arrived
  correctly, for one that is not (`qwen/qwen3-coder:free`) OpenCode started `stepfun/step-5`
  without a word. That variable also carries Hangar's gate plugin, a catalog entry cannot merge two
  JSON objects (`{` and `}` are rejected by the placeholder check), and 1.x and 2.x differ in
  schema while one entry serves both. The same holds for Ollama and LM Studio.

## Reasoning efforts
Hangar offers `low`, `medium` and `high` for an OpenRouter model whose `supported_parameters` hold
`"reasoning"`, in Claude Code (`--effort`) and Codex CLI (`-c model_reasoning_effort=`)
([[0038-cloud-model-providers]]).
- OpenRouter: `reasoning.effort` takes `max`, `xhigh`, `high`, `medium`, `low`, `minimal`, `none`,
  as shares of the output limit, and is mapped per vendor (Anthropic: `budget_tokens`; Gemini 3:
  `thinkingLevel`) (source 21). On the Messages endpoint `output_config.effort` maps to
  Anthropic's `output_config.effort` for Claude models (source 22). In the model list
  `supported_parameters: "reasoning"` means the model takes a reasoning parameter (source 23).
- Claude Code sends the effort as `output_config.effort` with the `effort-2025-11-24` beta and
  `thinking: {"type":"adaptive"}`, also to a gateway, and stops sending the effort once the
  upstream refuses it (source 24).
- Codex CLI 0.172.0 puts `reasoning: { effort, ... }` into every Responses request
  (`build_reasoning` in `codex-rs/core/src/client.rs`, source 25); OpenRouter's Responses API
  documents `reasoning.effort` with `minimal`, `low`, `medium`, `high` (source 26).

> [!question] Unverified
> How OpenRouter's Messages endpoint translates `output_config.effort` or `thinking` for models
> that are not Anthropic's, so whether Claude Code's `--effort` changes anything for, say, a Qwen
> model; whether Codex changes the effort for models it does not know (`resolve_reasoning_effort`).
> Claude Code may also decide by the model id that a gateway model takes no effort (its
> `ANTHROPIC_DEFAULT_*_MODEL_SUPPORTED_CAPABILITIES` would force it; Hangar does not set it).
> No level was measured live.

> [!question] Unverified
> No offered entry ran a real session with a valid key. Claude Code, Aider, Qwen Code and Goose
> were not run against OpenRouter at all (Qwen Code and Goose are not installed here); in
> particular whether Goose starts with these variables when `goose configure` never ran.

## Not offered

| Agent | Why | Sources |
| --- | --- | --- |
| Gemini CLI (`gemini`) | speaks only the Gemini API; `GOOGLE_GEMINI_BASE_URL` needs a Gemini-compatible endpoint, OpenRouter serves none | [[local-models-per-agent]] (source 8 there) |
| Cursor CLI (`cursor-agent`) | no provider or base URL per start; requests go through Cursor's servers | [[local-models-per-agent]] (source 10 there) |
| Amp (`amp`) | hosted models only | [[local-models-per-agent]] (source 23 there) |
| Droid (`droid`) | own models only in `customModels` of `~/.factory/settings.json` | [[local-models-per-agent]] (source 22 there) |
| OpenCode (`opencode`) | model only through its configuration (`OPENCODE_CONFIG_CONTENT`), which the gate already uses; unknown ids silently start another model (measured 2.4.4); see "Added on 2026-12-05" | 8, [[provider-probe-measurement]] |
| Kilo Code CLI | providers from `kilo.json`; no per-start variable found | 9 |
| Crush (`crush`) | takes `OPENROUTER_API_KEY`; provider and model per start not documented | 11 |
| Cline CLI (`cline`) | `-P openrouter -m <id> -k <key>` exists in older versions, but the key would be an argument and Cline saves the provider as its default | 12 |
| Antigravity CLI (`agy`) | Gemini API only; an API key needs `modelProvider` in its settings file | [[local-models-per-agent]] (source 9 there) |
| Kiro CLI (`kiro-cli`) | hosted models only, sign-in required | [[local-models-per-agent]] (source 12 there) |
| ForgeCode (`forge`) | a provider needs an entry in its credentials file | [[local-models-per-agent]] (source 17 there) |
| Kode CLI (`kode`) | models are profiles in `~/.kode.json` | [[local-models-per-agent]] (source 18 there) |
| OpenClaw (`openclaw tui --local`) | no model or provider flag on `openclaw tui` | [[local-models-per-agent]] (source 24 there) |

Mistral Vibe (`vibe`) was not checked for OpenRouter; Settings > Providers shows it as "not checked".

Version 1 left GitHub Copilot CLI, Kimi Code CLI, Hermes Agent and Pi for later; they are offered since 2026-12-05 (above).

> [!warning] Contradiction (settled 2026-12-05)
> GitHub's BYOK page for Copilot CLI (read 2026-11-30) shows `providers.json`
> (`COPILOT_PROVIDERS_CONFIG`), while Cloudflare's integration page and search excerpts of the same
> GitHub page name the `COPILOT_PROVIDER_*` variables. Hangar's `local` entries use the variables
> ([[local-models-per-agent]]); the run of 2026-12-05 settled it for the variables ([[provider-probe-measurement]]).

## Model list
`GET https://openrouter.ai/api/v1/models` without a key, 2026-11-30: HTTP 200, 912544 bytes,
469 models (`total_count`), 409 with `"tools"` in `supported_parameters`, 20 ids starting with
`~` (aliases such as `~anthropic/claude-opus-latest`, with an `alias_target` field). Hangar keeps
the ones with tools and a valid id (`start_model::valid_id`), so the `~` aliases are dropped
(source 16).

## Top models
Facts behind the "Top 20" submenu ([[0038-cloud-model-providers]], "Top models"), read on
2026-12-01 in OpenRouter's docs and OpenAPI schema (sources 27 to 29).
- `GET /api/v1/datasets/rankings-daily` needs any valid OpenRouter key as a bearer token (the one
  used for inference); without one it answers 401. Limits: 30 requests per minute per key, 500
  per day per account (429 beyond). Errors: 400, 401, 429, 500, each with an `error` object.
- Parameters: `start_date`, `end_date` (UTC, inclusive; `end_date` defaults to the last complete
  UTC day, `start_date` to 30 days before), `period` = `day` (default), `week` (buckets by ISO
  week start) or `month`, `modality` = `text`, `image`, `image_output`, `audio` or `tool_calling`
  ("keeps only rows that recorded at least one tool call"), `context_bucket`; `category` and
  `language_type` read a sampled dataset and cannot be combined with `modality`.
- Answer: `{ "data": [{ "date": "YYYY-MM-DD", "model_permaslug": "...", "total_tokens": "..." }],
  "meta": { "as_of", "version": "v1", "start_date", "end_date" } }`. Up to 50 models per period
  plus one `other` row (always last in its period, left out when the long tail is empty); sorted
  by `date` ascending, then `total_tokens` descending, ties by `model_permaslug`. `total_tokens` is
  a decimal string "to avoid 64-bit truncation". `as_of` is the time the answer was generated.
- `model_permaslug` "matches the canonical permaslug used elsewhere in the API" (example
  `openai/gpt-4o-2024-05-13`); variants with a suffix such as `:free` rank separately. The docs do
  not say how it maps to `/models` ids; Hangar's rule follows from the measurement below.
- License CC BY 4.0; the required citation is "Source: OpenRouter (openrouter.ai/rankings), as of
  {as_of}." The data is meant for analysis and display, not to be served again as an API.
- `GET /api/v1/models` takes `sort` (among others `most-popular` and `top-weekly`, "tokens
  processed in the last week"), `supported_parameters` (comma separated) and `limit` (1 to 1000;
  without `limit` and `offset` the whole list). `most-popular` is not defined further, so the
  fallback takes `top-weekly`.

Measured on 2026-12-01 (Windows 11, curl, no key, user agent `Hangar`):
- `GET /api/v1/models`: HTTP 200, 917309 bytes, 472 models. Every model has a `canonical_slug`;
  130 have it equal to the id, the others carry a date (`deepseek/deepseek-v4.1-flash-1017` has
  `deepseek/deepseek-v4.1-flash-20261017`). 104 ids have a suffix (`:batch` 94, `:free` 10), each
  with the same `canonical_slug` as the id without it (98 slugs shared by two ids); no
  `canonical_slug` holds a `:`. The `~` aliases have their alias as `canonical_slug`.
- `GET /api/v1/models?sort=most-popular&supported_parameters=tools&limit=5` and the same with
  `sort=top-weekly`: HTTP 200, about 12.3 KB each, the same five ids in the same order, all with
  `tools` (and `reasoning`), led by `deepseek/deepseek-v4.1-flash-1017`. So `most-popular` looked
  like the week's token count on that day.
- Again later on 2026-12-01 with `limit=100` (user agent of a generic client): HTTP 200, about
  240 KB each, 100 models each, the first twelve the same ids in the same order for both sorts.
  The fallback takes `top-weekly`, whose meaning the schema defines.

- On 2026-12-01 in the local preview with the owner's key: Hangar called the Data API, mapped its
  rows and stored the source `ranking` with 20 model ids, led by
  `deepseek/deepseek-v4.1-flash-1017`, `tencent/hy4-flash` and `deepseek/deepseek-v4.1-flash`. So
  the call, the answer's shape and the mapping to `/models` ids hold; no fallback was needed.

> [!question] Unverified
> The raw Data API answer was not inspected: that a weekly row's `date` is the week's first day
> rests on the docs and the schema.

## Sources
1. OpenRouter, Claude Code: https://openrouter.ai/docs/guides/coding-agents/claude-code-integration
2. Claude Code model configuration: https://code.claude.com/docs/en/model-config
3. Codex CLI configuration: https://learn.chatgpt.com/docs/config-file/config-advanced
4. OpenRouter, Codex CLI: https://openrouter.ai/docs/cookbook/coding-agents/codex-cli.md; Responses
   API: https://openrouter.ai/docs/responses
5. Aider: https://aider.chat/docs/llms/openrouter.html
6. Qwen Code at `e35f2ce0d71aade418a0d1104351c3d8b5c5692a`:
   https://github.com/QwenLM/qwen-code/blob/e35f2ce0d71aade418a0d1104351c3d8b5c5692a/docs/users/configuration/auth.md,
   https://github.com/QwenLM/qwen-code/blob/e35f2ce0d71aade418a0d1104351c3d8b5c5692a/docs/users/configuration/model-providers.md
7. Goose: https://goose-docs.ai/docs/getting-started/providers, https://goose-docs.ai/docs/guides/config-files,
   https://github.com/aaif-goose/goose/blob/v1.61.1/crates/oi-kit-providers/src/openrouter.rs
8. OpenCode: https://opencode.ai/docs/providers/, https://opencode.ai/docs/cli/
9. Kilo Code: https://kilo.ai/docs/providers/openrouter (search result, not opened)
10. Pi: https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md
11. Crush: https://github.com/charmbracelet/crush/blob/main/README.md
12. Cline: https://docs.cline.bot/cline-cli/installation.md, https://unpkg.com/cline@3.0.46/README.md
13. Copilot CLI: https://developers.cloudflare.com/ai-gateway/integrations/coding-agents/github-copilot-cli/,
    https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-byok-models
14. Kimi Code CLI: https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/env-vars
15. Hermes Agent: https://openrouter.ai/docs/cookbook/coding-agents/hermes-integration,
    https://hermes-agent.nousresearch.com/docs/reference/environment-variables
16. OpenRouter models API: https://openrouter.ai/docs/api-reference/models/get-models
17. Aider v0.86.1: https://github.com/Aider-AI/aider/blob/v0.86.1/aider/main.py,
    https://github.com/Aider-AI/aider/blob/v0.86.1/aider/args.py,
    https://github.com/Aider-AI/aider/blob/v0.86.1/requirements.txt
18. ConfigArgParse 1.7.1: https://github.com/bw2/ConfigArgParse/blob/1.7.1/configargparse.py
19. LiteLLM: https://github.com/BerriAI/litellm/blob/v1.111.1/litellm/main.py
20. Goose v1.61.1: https://github.com/aaif-goose/goose/blob/v1.61.1/crates/oi-kit-providers/src/openrouter.rs,
    https://github.com/aaif-goose/goose/blob/v1.61.1/crates/goose/src/providers/openrouter_def.rs,
    https://github.com/aaif-goose/goose/blob/v1.61.1/crates/goose/src/config/base.rs
21. OpenRouter reasoning tokens: https://openrouter.ai/docs/use-cases/reasoning-tokens
22. OpenRouter, Claude 5.5 migration (Messages API): https://openrouter.ai/docs/cookbook/evaluate-and-optimize/model-migrations/claude-5-5.md
23. OpenRouter models overview: https://openrouter.ai/docs/guides/overview/models
24. Claude Code: https://code.claude.com/docs/en/model-config,
    https://code.claude.com/docs/en/llm-gateway-protocol.md
25. Codex CLI rust-v0.172.0: https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/core/src/client.rs
26. OpenRouter Responses API, reasoning: https://openrouter.ai/docs/api/reference/responses/reasoning
27. OpenRouter Data API, rankings: https://openrouter.ai/docs/api/api-reference/datasets/get-rankings-daily.md
28. OpenRouter Data API cookbook: https://openrouter.ai/docs/cookbook/administration/data-api.md
29. OpenRouter OpenAPI schema: https://openrouter.ai/openapi.json (`getRankingsDaily`,
    `RankingsDailyResponse`, `/models` parameters), retrieved 2026-12-01
30. Oh My Pi at `aa7699e` (v19.4.4): https://github.com/can1357/oh-my-pi/blob/aa7699e/docs/providers.md,
    https://github.com/can1357/oh-my-pi/blob/aa7699e/docs/cli-reference.md
