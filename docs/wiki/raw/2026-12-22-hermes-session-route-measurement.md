# Measurement: a per-session route for Hermes Agent (2026-12-22)

Platform: Windows 11 Pro 10.0.26300. Hermes Agent 0.22.2 (commit `bb834a2`, build 0.22.2+1636).

## Setup

- A scratch `HERMES_HOME` with `HOME`, `USERPROFILE`, `LOCALAPPDATA` and `APPDATA` redirected into the
  same scratch folder; the installed code was run unchanged with its own Python.
- Three probe servers on loopback: A and B stand for two local servers, C for the user's own cloud
  provider. Each logs method, path, model, tool names and a masked `Authorization`.
- `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY` pointed at a proxy that answers 403 (loopback
  excluded). Only the one-time runtime preparation of the scratch home ran without it (no chat).
- The scratch `config.yaml`, meant to be hostile: `model` = custom at C, `fallback_providers` and
  `delegation` at C. In some runs `HERMES_HOME/.env` also named C (`OPENAI_BASE_URL`,
  `CUSTOM_BASE_URL`, `OPENROUTER_BASE_URL`, `AUXILIARY_COMPRESSION_*`, dummy keys).
- Interactive runs in a Windows pseudo console.

## A: `chat --cli --ignore-user-config --provider custom --base-url <url>/v1 -m <model>`

| Case | Result |
| --- | --- |
| session on A, then on B, gateway running | each reached its own server with its model |
| two sessions at once | each reached its own server |
| interactive session, three turns | all on A |
| title generation | on A with the session's model (log: "Auxiliary title_generation: using custom") |
| `/compress here 1` after four turns | "Approx request size unchanged", no request to C |
| sub-agent | `delegate_task` was not among the tools of these sessions; none ran |
| `--resume <id>` with the same flags | same server |
| `--resume <id>` with another model and address | refused (exit 2, "Resume retains gateway session policy") |
| `--resume <id>` without flags, also after a gateway restart | same server |
| server not listening, `fallback_providers` set | retried until the 120 s limit of the run; nothing sent to C |
| no API key given | `Authorization: Bearer no-key-required` |
| typed `/model other-model` | the session moved to C (the user's configured endpoint); only the status bar showed the new name; also without the `.env` |
| `/model` without a name | "Error: unsupported_model_options" |

The client is the gateway's own line client, not the classic REPL: `/help` lists a shorter set of
commands, `/sessions` answers "not available on the shared gateway yet".

## B: a profile of Hangar's own (`-p`, its `config.yaml` with `providers:` entries)

- With a gateway already running that had started while only the default profile existed, the first
  chat of the new profile failed: "Gateway inaccessible: profile_parked (only one profile exists
  (nothing to multiplex)). Your message was not sent."
- After a gateway restart the default gateway served both profiles (`served_profiles`) and both
  sessions reached their servers; `delegate_task` was among the tools.
- A profile's gateway is therefore the user's default gateway, with that gateway's environment.

## C: a `providers:` entry in the user's `config.yaml`, `chat --cli --provider <name> -m <model>`

- An entry added after the gateway had started was used at once; main and title requests reached it.
- With the entry's server not listening and `fallback_providers` set, the answer came from C:
  "Model fallback: local-x via custom unavailable (request timeout); using cloud-fallback via
  custom."

## D: tools with a model of their own (same day, second round)

Scratch `HERMES_HOME/.env` with a placeholder `OPENROUTER_API_KEY`, the blocking proxy logging
every target, one isolated gateway. The probe made the model call a given tool. One probe answered
as Ollama (`/api/tags`, `/api/show` with capabilities `completion` and `tools`, no `vision`, context
length 65,536), one as a server without capability data. `T` stands for
`--toolsets web,terminal,file,code_execution,skills,todo,memory,session_search,clarify`.

| Case | Result |
| --- | --- |
| Ollama probe, no `--toolsets`, model calls `vision_analyze` | `CONNECT openrouter.ai:443` for the analysis (blocked, tool error "Connection error") |
| server without capability data, no `--toolsets`, image request answered 400 | the image went to the session's server; the tool returned the error; nothing left |
| `T`, model calls `vision_analyze` although not listed (both probes) | "Tool 'vision_analyze' does not exist"; nothing left |
| `T`, `vision_analyze` through `tool_call` | refused; nothing left |
| `T`, tools of the request | 16: `clarify`, `execute_code`, `memory`, `patch`, `read_file`, `search_files`, `skill_manage`, `skill_view`, `skills_list`, `terminal`, `web_extract`, `web_search`, `write_file`, `tool_search`, `tool_describe`, `tool_call`; deferred: `session_search`, `process_manage`, `todo_list` |
| `T`, an image path typed with a question | sent as text, no image in the request |
| `T`, `/image <path>`, `/paste` | "not available on the shared gateway yet" |
| `T`, `/resume`; `/tools enable vision` | "not available on the shared gateway yet"; "Toolsets frozen at launch" |
| `T`, seven turns with about 35 KB replies, window 65,536 | automatic compression at about 56,000 tokens and `/compress`: the summary requests went to the session's server; nothing left |
| the same, summary request answered 402 | "refusing to guess another logged-in provider"; nothing left |

The proxy also saw requests to `api.github.com`, `raw.githubusercontent.com`,
`hermes-agent.nousresearch.com` and `portal.nousresearch.com` on a first run (update check and
catalogs, no chat content was observed: the proxy refuses the connection before any request body).

## Not run

No real Ollama, LM Studio, llama.app, Strata, Unsloth, Magnitude or OpenRouter was contacted. A
separate `HERMES_HOME` outside the Hermes root was only seen to prepare a runtime of its own (about
750 MB on disk).
