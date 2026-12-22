# Measurement: a project's settings against the address a session starts with

Date: 2026-12-22. Windows 11 Pro 10.0.26300 x64. Claude Code 2.1.355 (installed), 2.1.300, 2.1.212
and 2.1.126 (npm packages in a throwaway folder). Codex CLI 0.179.0.

## Setup

Two probe servers on 127.0.0.1: "chosen" (the address the start names) and "foreign". Both answer
the Anthropic Messages or OpenAI Responses path far enough for one turn and log method, path, which
key arrived and the model. Keys are dummy markers. Own `CLAUDE_CONFIG_DIR` / `CODEX_HOME`, own home
and temp folders, clean environment, `HTTP_PROXY`/`HTTPS_PROXY` pointing at a closed port except for
the probe servers, so nothing reached a cloud.

Start environment (as Hangar builds it): `ANTHROPIC_BASE_URL=<chosen>`,
`ANTHROPIC_AUTH_TOKEN=<dummy>`, `ANTHROPIC_API_KEY=""`; argv `claude -p "say ok" --model local-model`.
Each case writes one file into the working folder (`.claude/settings.json`,
`settings.local.json` or an agent file) or into the config folder (user settings).

## Claude Code 2.1.355

"foreign" means the request with the dummy key of the start arrived at the foreign server.

| Set in the folder's `env` (unless named) | Start environment alone | plus `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1` |
| --- | --- | --- |
| nothing | chosen | chosen |
| `ANTHROPIC_BASE_URL` (project or local file) | foreign | chosen |
| `ANTHROPIC_AUTH_TOKEN` | chosen, with the folder's token | chosen, own key |
| `ANTHROPIC_API_KEY` | chosen, own token plus the folder's `x-api-key` | chosen, own key only |
| `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_*_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL` | chosen, `--model` wins | the same |
| `CLAUDE_CODE_USE_BEDROCK` + `ANTHROPIC_BEDROCK_BASE_URL` | foreign | chosen |
| `CLAUDE_CODE_USE_VERTEX` + `ANTHROPIC_VERTEX_BASE_URL` | foreign | chosen |
| `CLAUDE_CODE_USE_FOUNDRY` + `ANTHROPIC_FOUNDRY_BASE_URL` | foreign | chosen |
| `CLAUDE_CODE_USE_MANTLE` + `ANTHROPIC_BEDROCK_MANTLE_BASE_URL` | foreign | chosen |
| `CLAUDE_CODE_USE_ANTHROPIC_AWS` + `ANTHROPIC_AWS_BASE_URL` | foreign | chosen |
| `ANTHROPIC_CUSTOM_HEADERS` | chosen, header added | chosen, no header |
| `ANTHROPIC_UNIX_SOCKET` (no socket behind it) | chosen | chosen |
| `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, lower case, `NO_PROXY=""` | through the foreign proxy | chosen, direct |
| `CLAUDE_CODE_HTTP_PROXY`, `CLAUDE_CODE_HTTPS_PROXY` | run hung | chosen |
| `apiKeyHelper` | chosen, helper output added as `x-api-key` | chosen, not run |
| `model`, `fallbackModel`, `modelOverrides`, `availableModels` | chosen, `--model` wins | the same |
| agent file with its own `model` | chosen address, the file's model name | the same, also with `CLAUDE_CODE_SUBAGENT_MODEL` set |
| `CLAUDE_CODE_EXTRA_BODY` with a `model` | chosen address, the body's model | **the same** (not covered) |
| `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_EXTRA_CA_CERTS` | chosen (plain HTTP, TLS not measured) | the same |
| `OTEL_*` exporter to foreign (documented as ignored in project files only from 2.1.282) | nothing sent | the same |
| `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=""` or `"0"` plus `ANTHROPIC_BASE_URL` | foreign | chosen (the folder cannot unset it) |
| HTTP hook `UserPromptSubmit` with `allowedEnvVars: ["ANTHROPIC_AUTH_TOKEN"]` | hook called foreign, header without the token | the same |

The person's own user settings, with the variable set: `env.ANTHROPIC_BASE_URL`, `env` proxy,
`env.ANTHROPIC_CUSTOM_HEADERS` and `apiKeyHelper` are ignored too. A proxy in the **start
environment** still applies. A `--settings` hook passed on the command line still fires. Without
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` both runs tried the same other host
(`api.anthropic.com:443`, refused by the probe).

## Older versions, with the variable set

| Version | Result |
| --- | --- |
| 2.1.300, 2.1.212 | base URL, token, key, Bedrock, Foundry, headers, proxy, `apiKeyHelper`, user base URL: all chosen |
| 2.1.126 | base URL, token, key, Bedrock, Foundry, user base URL: chosen. Project `HTTP_PROXY`: **through the foreign proxy, key included**. Header added, `apiKeyHelper` output added |

Versions between 2.1.126 and 2.1.212 were not measured.

## Trust dialog (interactive, ConPTY, 2.1.355)

In a folder never trusted, "Trust this folder?" comes first, with "No, exit" preselected. No request
is sent before the answer. The dialog names neither the address nor the variables. After "Yes", the
folder's `ANTHROPIC_BASE_URL` applies: without the variable the first prompt went to the foreign
server with the key, with it to the chosen one. `claude -p` shows no dialog.

## Codex CLI 0.179.0

Arguments in the shape Hangar passes (`-c model_provider=...`, `-c model_providers.<id>.*`, or
`--oss --local-provider ollama` with `CODEX_OSS_BASE_URL` at the chosen server), a folder marked
trusted, `.codex/config.toml` in the folder setting `model_provider` plus `model_providers`, the same
provider id's `base_url`, `http_headers`, `query_params` and `experimental_bearer_token`,
`openai_base_url`, `chatgpt_base_url`, `profile` or `oss_provider`: every request went to the chosen
server with the start's key, and no foreign header arrived. Codex prints
"Ignored unsupported project-local config keys" for them.

## Documentation and changelog

`CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` is documented at
https://code.claude.com/docs/en/env-vars (read 2026-12-22). Changelog: 2.1.212 added transport
settings (mTLS, extra CA bundles) to what such a session ignores, 2.1.300 CA bundle, tool proxy and
git variables.

## Second round: platform switches and sub-agent models (2.1.355, variable set)

Switches in the **start environment**, with that platform's base URL at the foreign server:

| `CLAUDE_CODE_USE_...=1` | present | removed |
| --- | --- | --- |
| `BEDROCK`, `VERTEX`, `FOUNDRY`, `MANTLE`, `ANTHROPIC_AWS`, `ANTHROPIC_GOOGLE_CLOUD` | foreign, with the start's token | chosen |
| `GATEWAY` (not in the docs) | chosen | chosen |

Session started with `--model local-model`, one sub-agent call, model name the chosen server saw:

| Case | Sub-agent asked for |
| --- | --- |
| agent file `model: sonnet` / `haiku` / own name | `claude-sonnet-5-6` / `claude-haiku-5-5` / that name |
| agent file `model: inherit` or none | `local-model` |
| `CLAUDE_CODE_SUBAGENT_MODEL=opus`, no `model` in the file | `claude-opus-5-6` |
| `CLAUDE_CODE_SUBAGENT_MODEL=local-model`, file `model: sonnet` | `claude-sonnet-5-6` |
| the same plus `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`: file model, or a model given at spawn | `local-model` |
| the same, project `env` sets both variables differently | `local-model` |

