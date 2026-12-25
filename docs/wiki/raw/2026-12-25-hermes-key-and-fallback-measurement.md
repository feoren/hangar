# Measurement: Hermes Agent without an OpenRouter key, and its fallback providers

Hermes Agent 0.22.2, Windows 11 Pro 10.0.26300, 2026-12-25. Own empty Hermes home, dummy keys, loopback
servers in place of the providers; no request left the computer.

## `hermes auth list <provider>`

| Stored | `auth list openrouter` | `auth list openai-api` |
| --- | --- | --- |
| nothing | exit 0, empty output | exit 0, empty output |
| `OPENROUTER_API_KEY` in `.env` | exit 0, `openrouter (1 credentials):` and a line per key | not measured |
| `OPENAI_API_KEY=sk-or-...` in `.env` | exit 0, empty output | exit 0, `openai-api (1 credentials):` and a line |

1.4 to 3 s each. A key once seen in `.env` stays listed after it is removed there, until
`auth.json` forgets it. `hermes auth status openrouter` says "logged out" with and without a key.
`hermes status` takes 10 s.

Code of the same version (`hermes_cli/runtime_provider_backends.py`, `_resolve_openrouter_runtime`): for
OpenRouter the candidates are `OPENROUTER_API_KEY`, then an `OPENAI_API_KEY` that starts with `sk-or-`.

## `fallback_providers` in the user's config

`chat --cli --provider openrouter -m acme/chosen`, OpenRouter's address on a loopback server, one
custom fallback provider with the model `acme/config`:

| OpenRouter answers | Requests to it | Then |
| --- | --- | --- |
| 200 | 1 | nothing goes to the fallback |
| 402 | 2 | the fallback answers with `acme/config` |
| 500 | 7 | the fallback answers with `acme/config` |

Exit 0 in all cases. After the answer Hermes prints "Model fallback: acme/chosen via openrouter
unavailable (billing or quota exhausted); using acme/config via custom. Primary retry eligible in ~60
s". Neither `hermes chat --help` nor the code showed an option or a variable that turns it off for one
start.
