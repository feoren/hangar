---
title: "ADR 0022: Model choice per start, local LLM servers (Ollama, LM Studio), Hermes and OpenClaw"
type: decision
status: accepted
superseded_by:
tags: [agents, catalog, models, ollama, lm-studio, local-llm, sidebar, top-bar, settings]
sources: ["[[claude-address-measurement]]", "[[memory-split-measurement]]"]
created: 2026-11-27
updated: 2026-12-24
---

# ADR 0022: Model choice per start, local LLM servers (Ollama, LM Studio), Hermes and OpenClaw

## Context
A session always started with the model the agent CLI picks on its own. Choosing another one
meant a `--model` in `profiles.toml` or `/model` in the running session. Local models (Ollama,
LM Studio) could not be used from Hangar at all, and nobody could see whether such a server ran.
Two agent CLIs people ask for were missing: Nous Research's Hermes Agent and OpenClaw.

Facts this decision rests on (checked 2026-11-27 against the official docs; the URLs are in
[[agent-clis-research]] once ingested):
- Ollama listens on port 11434: `GET /api/tags` lists installed models (`models[].name`),
  `GET /api/ps` the loaded ones. It speaks the Anthropic Messages API at `/v1/messages`.
- LM Studio listens on port 1234: `GET /api/v1/models` lists models (`models[].key`,
  `display_name`, `type`, `loaded_instances`, empty when not loaded). It also speaks
  `/v1/messages`. Older servers: `GET /v1/models` (`data[].id`).
- Claude Code: `--model <alias|id>`, aliases `fable`, `opus`, `sonnet`, `haiku`. Against
  Ollama: `ANTHROPIC_BASE_URL=http://127.0.0.1:11434`, `ANTHROPIC_AUTH_TOKEN=ollama`,
  `ANTHROPIC_API_KEY=` (empty). Against LM Studio: `ANTHROPIC_BASE_URL=http://127.0.0.1:1234`,
  `ANTHROPIC_AUTH_TOKEN=lmstudio`, `CLAUDE_CODE_ATTRIBUTION_HEADER=0`.
- Codex CLI: `-m <model>`; current models `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`
  (CLI 0.159.0+), `gpt-6-luna`. Local: `--oss --local-provider ollama|lmstudio -m <model>`.
- Gemini CLI: `-m <model>`, aliases `auto`, `pro`, `flash`, `flash-lite`. No local models.
- Aider: `--model ollama_chat/<m>` with `OLLAMA_API_BASE=http://127.0.0.1:11434`;
  `--model lm_studio/<m>` with `LM_STUDIO_API_BASE=http://127.0.0.1:1234/v1` and
  `LM_STUDIO_API_KEY=dummy-api-key` (required, any value).
- Hermes Agent: executable `hermes`, interactive with `hermes`; `hermes chat --provider <id>
  -m <model>`. Ollama needs a custom endpoint in `~/.hermes/config.yaml` (no flag).
- OpenClaw: executable `openclaw`; `openclaw tui --local` runs without a gateway. No model flag:
  models change with `/model` inside the session.

## Decision

> [!warning] Contradiction
> Older amendments below speak of Hermes Agent, "not offered" for OpenCode and
> Pi and "not checked" for Aider with Unsloth and for Magnitude. The amendments of 2026-12-22 at the
> end and [[local-models-per-agent]] give the current state.

### Catalog (`agent_catalog.toml`, `profiles.toml`)
Three new optional fields per agent, also accepted in a user's `[[profile]]` (a profile's value
replaces the catalog's):
- `models = [{ id = "opus", label = "Opus 5.5" }, ...]`: the vendor's models offered in the
  menu, in this order. `id` is what goes into `{model}`.
- `model_args = ["--model", "{model}"]`: how a vendor model goes into the start. Required when
  `models` is set.
- `local = { ollama = { args = [...], env = { ... } }, lmstudio = { args = [...], env = { ... } } }`:
  how the agent runs against a local server. `{model}` and `{base}` (the server's base URL,
  `http://127.0.0.1:11434` or `http://127.0.0.1:1234`, or the address set in Settings, see "Server
  addresses") are the only placeholders, in args and
  env values. An env value may be empty (sets the variable empty). `{model}` must appear in the
  args or in at least one env value (amended 2026-11-27: some programs take the model only from a
  variable, such as Goose's `GOOSE_MODEL`); an entry with it in neither is refused.

Values for the built-in agents follow the facts above. Claude Code: `fable` "Fable", `opus`
"Opus", `sonnet` "Sonnet", `haiku` "Haiku" (amended 2026-11-27: an alias always starts the
newest model of its family, so the labels carry no version number that would go stale). Codex
CLI: `gpt-6.2-sol` "GPT-6.2 Sol", `gpt-6.2-astra` "GPT-6.2 Astra", `gpt-6.1-terra` "GPT-6.1
Terra", `gpt-6-luna` "GPT-6 Luna" as the fallback; Hangar offers the models Codex itself lists
in `<CODEX_HOME>/models_cache.json` (fetched by Codex from OpenAI; `visibility: "list"`, in
Codex's `priority` order, `display_name` as the label) whenever that file is readable, for the
menu and for checking a chosen id at the start (`src-tauri/src/codex_models.rs`, amended
2026-11-27). The file's shape was read from Codex CLI 0.171.0's own cache on this machine.
Gemini CLI: `auto` "Auto", `pro` "Pro", `flash` "Flash", `flash-lite` "Flash Lite". Aider gets
`local` only (its vendor list is open ended). Hermes gets `local.lmstudio` only if the provider
id for LM Studio is verified in its docs, otherwise nothing. OpenClaw gets neither: Hangar does
not offer what it cannot start ([[only-offer-what-works]] in spirit).

New catalog entries:
- `hermes`, name "Hermes Agent", `commands = ["hermes"]`, homepage
  `https://github.com/NousResearch/hermes-agent`, install lines from its README.
- `openclaw`, name "OpenClaw", `commands = ["openclaw"]`, `args = ["tui", "--local"]`, homepage
  `https://github.com/openclaw/openclaw`, install lines from its README.
Both with icon SVG, NOTICE row and `agent.<id>.description` in 12 languages, like every entry.

### The start (`create_session`)
- New optional argument `model: { source: "provider" | "ollama" | "lmstudio", id: string }`.
- Validation in the backend, before anything starts (a new start: error, no fallback):
  - `id`: 1 to 160 characters from `A-Z a-z 0-9 . _ : / @ + - [ ]`, no leading `-`.
  - `provider`: the agent has `model_args` and `id` is one of its `models`.
  - `ollama` / `lmstudio`: the agent has that `local` entry. The server need not run; the agent
    reports its own error then.
  - Expanded arguments pass `batch::argument_ok` like every other argument for `.cmd` launchers.
- Args: `model_args` (provider) or `local.<server>.args` go after the profile's args and before
  the instruction, agent and prompt args. Env: `local.<server>.env` is applied after the
  profile's env and after its secrets: a real provider key stored under a name the entry sets
  (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) must never go in plain text to a local port, where any
  process could listen while the real server is down. Entries therefore set such names
  themselves, empty or with a dummy.
- The choice is stored with the session (`persist.rs`, like `sub_agent`) and used again on
  restore and resume. Recent sessions keep it too.
- A stored choice never costs the session: a value this Hangar cannot read in `workspace.json`
  or the recent sessions (bad id, unknown source, extra field) is dropped on reading with a line
  in the log, and the session or entry stays (`start_model::lenient_stored`).
- A restore, a restart of a placeholder or a reopened recent session (`create_session` with
  `resume`) whose stored model no longer fits (the catalog or the profile dropped it, the
  program lost its `local` entry) starts with the program's default and logs why; the session
  then carries no model. Only a new start from the menu is refused. Since 2026-12-03 this holds
  for vendor models only: a local choice that no longer fits is refused on a restore too (see "A
  restore never leaves the local server unasked" below).
- On a resume the model's arguments follow `resume_args`. Codex CLI accepts them there:
  `codex resume` flattens the full interactive option set (`SessionTuiCli(TuiCli)`), which holds
  `-m`, `--oss` and `--local-provider`.
- `ProfileView` gains `models: [{ id, label }]` (empty when none) and
  `localSources: ("ollama" | "lmstudio")[]`.

### Reasoning effort per start (amended 2026-11-27)
The owner asked for the effort choice Claude Desktop shows under its model list: a vendor model
opens a submenu of its levels, and the chosen one goes into the start.
- Catalog and profile: a model may carry `efforts = ["low", ...]` (menu order, at most 12, each
  1 to 32 characters from `a-z 0-9 -`, no leading `-`) and `default_effort` (one of them). A new
  per-program field `effort_args` with exactly the placeholder `{effort}` says how a chosen level
  goes into the start; it is required in the catalog when a model has efforts, a profile inherits
  it like `model_args`. Without `effort_args` the menu shows no efforts.
- Only levels that are documented for exactly that model are offered ([[only-offer-what-works]]).
  Claude Code (`claude --help` 2.1.332: `--effort <level>  Effort level for the current session
  (low, medium, high, xhigh, max)`): `fable`, `opus` and `sonnet` with all five levels,
  `effort_args = ["--effort", "{effort}"]`. Haiku offers none: whether it takes an effort is not
  documented. No Claude model names a default level, since none is documented. Codex CLI: the
  levels come from Codex's own model list (`supported_reasoning_levels[].effort` and
  `default_reasoning_level` in `models_cache.json`, read by `src-tauri/src/codex_models.rs`; for
  example `low` to `ultra` for gpt-6.2-sol, without `ultra` for gpt-6-luna). The catalog's
  fallback list names none. `effort_args = ["-c", "model_reasoning_effort={effort}"]`: the main
  session's effort, measured with 0.171.0 (`codex exec ... -c model_reasoning_effort=low` ran
  with `reasoning effort: low`, [[codex-subagent-model-measurement]]); `codex resume --help`
  0.172.0 lists `-c` as well, so the arguments also work after `resume_args`.
- The start: `model` gains an optional `effort`. It must be valid, the source must be `provider`
  (local models take none) and the model must list it; then the expanded `effort_args` go right
  after `model_args`. A new start with an effort that does not fit is refused. Without an effort
  nothing is passed and the program keeps its own default: a click on the model itself starts so.
- The effort is stored with the model (workspace, recent sessions). On a restore or a reopened
  recent session an effort that no longer fits costs only the effort: the session starts with
  the model and keeps the model without the effort. A stored effort of a bad shape is dropped on
  reading, the model stays.
- Interface: a model with efforts has a small "›" in the flyout; resting on it (150 ms) or Right
  arrow opens its levels beside the flyout, Left arrow and Escape go back, another row closes it
  after a short grace (250 ms) so the pointer can cross a neighbor. The levels carry the window's
  own names in 12 languages (German: Niedrig, Mittel, Hoch, Extra hoch, Maximal, Ultra; an unknown
  level shows its id), the program's default level says "Default" quietly. The session row's
  model badge and the recent sessions name the level after the model ("Opus · Hoch").
- `ProfileView.models[]` gains `efforts` (left out when empty) and `defaultEffort`.

### Local servers (`local_llm.rs`)
- One background thread, as in `power.rs`: probes both servers every 10 s (30 s while power
  saving), emits `local-llm-changed` only on change, command `local_llm_status` returns the
  current state, command `local_llm_refresh` probes at once (the frontend calls it when the
  window gains focus).
- At the server's address: `127.0.0.1` by default, another one when Settings name it (see
  "Server addresses" below; until 2026-12-03 loopback only). No proxy, no redirects, 800 ms
  timeout, body at most 1 MiB, at most 200 models per server, names cut to 160 characters and
  dropped when they fail the `id` rule above.
- Ollama: running when `/api/tags` answers with valid JSON; models from `models[].name`,
  `loaded` from `/api/ps`. LM Studio: `/api/v1/models`, only `type == "llm"`, id `key`, label
  `display_name`, `loaded` when `loaded_instances` is not empty; falling back to `/v1/models`
  (`data[].id`, `loaded` unknown = false) when the new endpoint is missing.
- State shape (camelCase): `{ ollama: Server, lmstudio: Server }`,
  `Server = { running: bool, models: [{ id, label, loaded }] }`.
- The CSP stays as it is: the frontend never talks to the servers itself.

### Interface
- **Top bar**, before the coffee button: one small badge per server with its icon and a dot,
  green (`--ok`) while it runs, grey while not; the tooltip and the accessible name say it in
  words ("Ollama runs, 4 models" / "Ollama is off"). Never color alone.
- **Sidebar, "New session"**: each program row is one start button (its click starts the
  session with the CLI's default). A row whose agent has `models` or a `local` entry for a
  running server opens a flyout directly to its right once the pointer rests on it (about
  150 ms), or with Right arrow (Left arrow and Escape go back to the row). The pointer may cross
  the gap and other rows on its way into the flyout (a short grace period and a safe triangle);
  leaving both closes it, and over another row it hands over at once. No pill or plus: a small
  quiet arrow at the end of the row marks that it has models, and the row keeps its hover look
  while its flyout is open (amended 2026-11-27, three times: the owner found a plus and an
  arrow button unclear, then the "Model" pill too, asked for a flyout on hover, and then for an
  arrow as the hint that a row has more than one model). Touch screens have no hover: there a tap starts with the default. The flyout is
  fixed to the window: the vendor's models first (heading: the program's name), then "Ollama"
  and "LM Studio" with their models (loaded ones marked), each section only when it has
  entries. A click starts the session with that model.
- A session row's tooltip names the chosen model.

### Server addresses (amended 2026-12-03, the owner's wish)
"Someone may use another address or port": Ollama or LM Studio on another port, or on another
computer in the network (a GPU machine). Settings > Providers gets one field per server.

- **Shape** (`src-tauri/src/local_address.rs`, `LocalAddress::parse`, the domain rule; the
  command only passes the text): `http` or `https`, a host (name, IPv4 or IPv6 in brackets) and an
  optional port 1 to 65535. Refused, each with its own reason for the window: no `://`, another
  scheme, a user name or password (any `@`), a path other than `/`, a query or fragment (any `?`
  or `#`), more than 200 characters, control characters or white space, and `0.0.0.0` or `::` (a
  listening address, not one to connect to). Stored normalized: scheme and host in lower case
  (international names as `xn--`), the scheme's own port left out, no trailing `/`. Its characters
  pass a cmd.exe launcher (`batch::argument_ok`), also with `/v1` appended (test).
- **No path prefix.** The catalog appends API paths itself (`{base}/v1`), the probe asks
  `/api/tags` and `/api/v1/models` at the root, and several programs take only a host
  (`OLLAMA_HOST`, `LMSTUDIO_HOST`); a server behind a reverse proxy at a sub-path would work for
  some programs and silently fail for others. A port or a host name of its own covers that case.
- **Default:** an empty field. The default typed out is stored as the default.
- **Storage:** `local-servers.json` in the local app data folder (`{ "ollama": "http://…" |
  null, "lmstudio": … }`), written atomically. Not the keychain (it is no secret) and not the
  window's `localStorage`: the backend needs it at the start, before the window loads, for the
  probe and for restored sessions, and like the protected settings (`main_store.rs`) only the
  main window may read or set it (`check_main`), since a planted address would send the next local
  session's prompts elsewhere. A broken file or a value that fails the shape gives that server its
  default, with a log line without the value; nothing else is lost.
- **Where it applies:** the probe (`HttpFetch`, read at every request), `{base}` of every start and
  every restore or reopened recent session (`start_model::launch` takes the addresses;
  `SessionManager` reads them at each start). A change applies at once: the backend writes the
  file, swaps the addresses, probes at once and sends `local-llm-changed` when the state changed.
  A probe that ran across the change is dropped (a generation counter). A running session and a
  restart of it keep the address it started with, as they keep their expanded model arguments.
- **Programs that cannot follow:** an entry whose args and env hold no `{base}` leaves the address
  to the program (`LocalLaunch::uses_base`). In the built-in catalog these are Codex CLI (both
  servers, `--oss --local-provider`) and Hermes Agent with LM Studio (`--provider lmstudio`). While
  a server has another address, such an entry is not offered ([[only-offer-what-works]]):
  `ProfileView.localDefaultOnly` names them, the state carries `custom: true` per server, the
  start menu leaves that section out for those programs, and `launch` refuses the start with
  `ModelError::DefaultAddressOnly`. Settings name the installed programs concerned while an
  address is set ("Its models are not offered for programs that only reach the default address:
  Codex CLI."), on a line of its own below the reachability status.
- **A restore never leaves the local server unasked.** Until 2026-12-03 a restore whose stored
  choice no longer fitted started with the program's own model; for a local choice that is, for
  most programs, a cloud model, and whoever picked a local model may have picked it to keep the
  prompts on their machine. Now a restore (also a reopened recent session or a placeholder's
  restart) of a local choice that fails is refused like a cloud model without its key (ADR 0038):
  `DefaultAddressOnly`, and also `NoLocal` (the entry lost that server) or an id or argument the
  launcher refuses (`model_for_start`). Only a stored reasoning effort is still dropped when the
  model starts without it. The session stays as a placeholder with the reason; for
  `DefaultAddressOnly` it says what to do ("Reset the address in Settings under Providers, then
  restart the session.", `terminal.localDefaultOnly`), and its restart starts once the address is
  reset; for `NoLocal` it says to close the session and start the program with another model
  (`terminal.localGone`). The window finds both by their English text (`src/localServers.ts`),
  which a test in `start_model.rs` holds verbatim. A vendor model that is gone still falls back to the program's own model: that stays with
  the same vendor.
- **What goes there:** the probe sends `GET` with `Accept` and the user agent only; no
  credentials (the shape has none), no cookies (reqwest keeps none), no proxy, no redirects, the
  limits above (test against a local server). A start sends what the program sends: `local`
  entries may not hold `{key}` (`check_local`, test), and the entries set the key variables of the
  protocol they configure to empty values or placeholders (`ANTHROPIC_API_KEY=`,
  `ANTHROPIC_AUTH_TOKEN=ollama`, `OPENAI_API_KEY=lm-studio`) after the profile's secrets, as
  before.
- **Interface:** a group "Local models" first in Settings > Providers: a short help, then one row
  per server with the field (placeholder: the default), "Save", and "Reset" only while an address
  is set. The line below says what the live state says ("Reachable · 4 models" / "Not reachable at
  this address."), "Checking the address…" while it saves, or the refusal in words. Plain `http` to
  a host that is not this machine adds "Prompts cross the network unencrypted. Use https if the
  server offers it." This machine means `127.0.0.0/8`, `::1`, an IPv4 address written as IPv6
  (`[::ffff:127.0.0.1]`, canonicalized first, so `[::ffff:0.0.0.0]` is refused like `0.0.0.0`) and
  the name `localhost` (also `localhost.`); a subdomain such as `ai.localhost` is up to the
  resolver and gets the warning.
- **Model names** from a server in the network are no more trusted than a cloud provider's list:
  both go through one rule (`start_model::display_label`) that drops control characters, bidi
  embeddings and isolates, zero-width characters and the byte order mark before the start menu
  shows them.

> [!question] Unverified
> Codex CLI 0.171.0 holds the strings `CODEX_OSS_BASE_URL` and `CODEX_OSS_PORT` (read from its
> binary on 2026-12-03); whether they move `--oss` for both Ollama and LM Studio, and with or
> without `/v1`, was not measured. Until it is, Codex CLI stays at the default address.
>
> Keys from the user's own environment: Hangar sets the key variables of the protocol an entry
> configures, but a program may read further ones and send them to `{base}`. Candidates are
> `OLLAMA_API_KEY` (Aider, Oh My Pi, Hermes Agent with Ollama), `OPENAI_API_KEY` where the entry
> does not set it, and `CUSTOM_API_KEY` (Hermes Agent). While the address is this machine that
> stays local; at an address in the network such a key would reach that server, over plain `http`
> readable on the way. Whether each program sends them needs a measurement per program (a local
> test server that logs the request headers); until then Hangar does not clear them.

## Consequences
- Models become one click; local LLMs work with Claude Code, Codex CLI and Aider without any
  setup beyond a running server.
- Vendor model names age: the lists live in the catalog (data, not code) and a user's
  `profiles.toml` can replace them.
- Two small HTTP probes every 10 s on loopback; nothing leaves the machine. Since 2026-12-03 a
  server may sit at another address set in Settings; then the probes and the sessions' prompts go
  there.
- Open: OpenClaw models (no start flag), the collapsed rail and the app menu do not offer models
  yet.
- Update 2026-11-27: Hermes against Ollama is offered after all (`--provider custom --base-url`
  for one launch); Qwen Code, Oh My Pi, Copilot CLI (Ollama) and Goose (Ollama, model in env only)
  joined. The check of every other
  catalog agent is in [[local-models-per-agent]].

## Amendment 2026-12-09: a refused key is not sent again at a start
`model_env` sent the stored key of a local server at its start even after the server refused it
(`LocalAddressBook::key_refused`). The key now goes only while it is bound to the launch's address
and not refused there (`key_goes_to`), and `refused_key` ends the start with its own `ModelError::KeyRefused` ("{server}
refused the key. Enter it again in Settings under Providers"; `KeyNeeded` said the program cannot
pass a key, which was wrong here) instead of starting a program that fails inside. It is one of the
reasons a start stays (`stays`), also on a restore. The refusal sticks for the key only: when the
server later answers a request without a key (`note_answers_without_key` in `HttpFetch::get`) and
its key is optional, the start goes on without the key, so a program on that port never gets a key
the server refused, and a server that dropped its key setting works again. Unsloth, which always
needs a key, stays stopped. A new or deleted key or address clears everything (`forget_refusals`).

## Evidence
Read on 2026-11-27:
- Ollama API: https://docs.ollama.com/api/tags, https://docs.ollama.com/api/ps,
  https://docs.ollama.com/api/anthropic-compatibility, Claude Code setup
  https://docs.ollama.com/integrations/claude-code, Codex setup
  https://docs.ollama.com/integrations/codex.
- LM Studio API: https://lmstudio.ai/docs/developer/rest, https://lmstudio.ai/docs/developer/rest/list,
  Claude Code setup https://lmstudio.ai/docs/integrations/claude-code, Codex setup
  https://lmstudio.ai/docs/integrations/codex.
- Claude Code models: https://code.claude.com/docs/en/model-config.
- Codex CLI flags: `codex-rs/utils/cli/src/shared_options.rs` in https://github.com/openai/codex
  (`--model`/`-m`, `--oss`, `--local-provider`); models: https://learn.chatgpt.com/docs/models.
  `codex resume` takes them too: `codex-rs/cli/src/main.rs`, `struct ResumeCommand` with
  `#[clap(flatten)] config_overrides: SessionTuiCli` (a wrapper of `TuiCli`), merged by
  `finalize_resume_interactive` (read on main at commit `afe555b9`).
- Gemini CLI: https://geminicli.com/docs/cli/cli-reference/.
- Aider: https://aider.chat/docs/llms/ollama.html, https://aider.chat/docs/llms/lm-studio.html.
- Hermes Agent: https://github.com/NousResearch/hermes-agent,
  https://hermes-agent.nousresearch.com/docs/reference/cli-commands,
  https://hermes-agent.nousresearch.com/docs/integrations/providers.
- OpenClaw: https://github.com/openclaw/openclaw, https://docs.openclaw.ai/web/tui,
  https://docs.openclaw.ai/cli/models.

> [!question] Unverified
> The lowest Ollama and LM Studio versions with `/v1/messages`; Hermes' default interface when
> started without `--tui`/`--cli`.

## Amendment 2026-12-05: reasons for "not offered"
The catalog gets an optional field `model_sources_not = { openrouter, ollama, lmstudio }` per agent;
each value is one of seven fixed reasons (`own_models_only`, `config_file_only`, `login_required`,
`no_model_per_start`, `key_as_argument_only`, `other_protocol`, `writes_user_settings`), a Rust enum
in `src-tauri/src/model_sources.rs`. An unknown name is a catalog error, and so is a reason beside a
`local` or `remote` launch for the same source. The profile view carries, per source, "yes" (a launch
exists), "no" with the reason, or "unchecked" (neither), so Settings > Providers can show a table of
agents against sources without knowing any agent; programs the catalog does not know carry none.
Texts are UI strings in all 12 languages. Reasons and agents: [[local-models-per-agent]]. OpenCode
was measured and stays "config_file_only" ([[provider-probe-measurement]]).

## Amendment 2026-12-07: Llama (llama.app) and Strata as third and fourth local server
Two more local servers follow the pattern of LM Studio, nothing else changes: `LocalServer` gets
`Llamaapp` (id `llamaapp`, default `http://127.0.0.1:9931`) and `Strata` (id `strata`, default
`http://127.0.0.1:8080`), with their own address in `local-servers.json`, a pill in the top bar, a
row in Settings > Providers, a column in the source table and `local.llamaapp` / `local.strata`
in the catalog (`model_sources_not` takes both keys). Every field the older files lack reads as
"default" (an old `local-servers.json` without the two keys loads with their defaults; an old
state or profile view without them reads as off or "not checked"), so nothing migrates.
- **Name:** the window shows "Llama (llama.app)", not "Llama": next to Ollama's models
  (`llama3.2`) a bare "Llama" reads as a model family, and the product's domain says which app is
  meant. The id stays short. "Strata" is unambiguous in this list.
- **Probe, Llama:** `GET /v1/models` only (the OpenAI list, `data[].id`; a server in router mode
  may add `status.value` "loaded" per model, read when present [UNVERIFIED against llama.app]).
  The native `/health` says nothing about models. Ollama's `/api/tags` is not assumed. An
  `--api-key` makes the credential-free request fail with 401: the server then counts as not
  running (Hangar sends no credentials to a local server).
- **Probe, Strata:** port 8080 is a common one, so a service answering there must not pass as
  Strata. The probe asks `GET /metrics?format=prometheus` and accepts the server only when the
  body has a line starting with `strata:` and a lower-case name (its own metrics, `strata:live_tok_s`
  in its docs). The vLLM and llama-server metric names it also serves prove nothing, an HTML
  page or a plain OpenAI server fails the check, and a missing or refused answer means "not found":
  better no pill than a wrong one. Only then `GET /v1/models` lists the model it serves. A server
  with an API key refuses the request and is not found.
- **Catalog:** only what was read in the vendor docs, and for Claude Code, Codex CLI and Aider
  measured against a probe server, is entered: Claude Code (Anthropic Messages, the LM Studio
  variables), Codex CLI (`-c model_providers.<id>` with `wire_api=responses`, `{base}/v1`; `--oss`
  knows only Ollama and LM Studio), GitHub Copilot CLI, Kimi Code CLI and Qwen Code (the
  OpenAI-compatible variables with `{base}/v1`) and Aider (`openai/{model}` with the flags
  `--openai-api-base` and `--openai-api-key`, because a user's `.aider.conf.yml` beat the
  environment and `--set-env` when measured). Goose, Hermes Agent and Oh My Pi have server-specific
  provider names for Ollama and LM Studio only; their generic routes were not checked, so both
  columns say "not checked". The agent-level reasons (sign-in, config file only, own models only,
  Gemini API only, writes user settings) carry over to both servers. Details and sources:
  [[local-models-per-agent]].
- **Interface:** `{ llamaapp, strata }` join the state, the addresses and the source support the
  window reads; the window reads a missing key leniently (off, "not checked"), but the address
  answer must name all four, as backend and window ship together.
- **Marks:** the top bar mark of Llama is the official `llama.svg` of ggml-org/Llama-Windows (MIT,
  Hugging Face Inc.), of Strata its own `strata-mark` (MIT, Niko1221 and the Strata contributors),
  both set to the text color like the Simple Icons marks; see `src/assets/local-llm/NOTICE.md`.
- **Not verified:** nothing in this amendment ran against a real llama.app or Strata. [UNVERIFIED]:
  the shape of llama.app's `/v1/models`, whether Strata's `/metrics` needs its API key (the docs
  say its endpoints require one when configured), the header of Strata's key, and whether
  Strata's `/v1/models` lists unloaded models (its two docs pages differ).

## Amendment 2026-12-07: traffic light for local models
Each local model in the model menu gets a light (green, yellow, red or grey "size unknown") that
says whether it runs on this computer, from the model's size and the machine's VRAM and RAM.
`LocalModel` gains `size` (optional) and `fit`; the state stays backward compatible (a window that
reads no `fit` shows "size unknown"). Details, sources and what is unverified: [[local-model-fit]].

## Amendment 2026-12-06: model presets ("Quick picks")
The flyout of a program row starts with up to three one-click presets: "Fast and cheap",
"Thorough" and "Local and private" (`src/modelPresets.ts`, data in `src/modelPresets.json`). A
preset is no new profile and no new launch path: it resolves to one entry the flyout lists anyway
(`SessionModel`), so the backend checks it like any other pick and the session is changed
afterwards with `/model` in the program.
- Data, per preset and program id: models to prefer in order and efforts to prefer in order. The
  first model the program's own list holds wins; the first preferred effort that model offers is
  added, otherwise the program's own default stays. "Local and private" names no program: it takes
  the first model of a running local server (a loaded one first) and never a cloud provider.
- Only what works is offered: a preset whose model the program does not list right now (Codex
  CLI's list comes from its own cache), or whose server is off, is left out; a menu with fewer
  than two models shows none. Programs without an entry in the data get only the local preset.
- Shipped preferences: Claude Code haiku (else sonnet with `low`) and opus with `high`; Codex CLI
  gpt-6-luna with `low` and gpt-6.2-sol with `high`; Gemini CLI flash-lite (else flash) and pro.
  The model ids are the catalog's. "Thorough" is not "the most expensive tier": for Claude Code it
  is Opus, not Fable. Fable is stronger but costs twice as much (8/40 against 4/20 USD per MTok,
  Anthropic's model table, as of 2026-11-03), and a preset must not silently pick the dearest
  model. For Codex CLI and Gemini CLI the choice of gpt-6.2-sol and pro, and of gpt-6-luna and
  flash-lite as the cheap ones, is a judgement from the names, not a vendor statement
  [UNVERIFIED]. Changing a preference is a data edit.
- "Local and private" skips models whose id contains "embed": they cannot chat.

### Adding a model from Hugging Face (addendum 2026-12-07)

The model menu of Ollama and LM Studio ends with "Add model …" while the server runs on this
computer (a server set to another address offers nothing; Llama and Strata cannot download). The
dialog searches the public GGUF repos on Hugging Face through the backend, lists a repo's variants
with the traffic light and has the program download one: Ollama through `POST /api/pull` with
`hf.co/<repo>:<quant>`, LM Studio through `POST /api/v1/models/download`. Hangar never downloads or
writes a model file. Gated repos are shown but not installable. Ollama's `hf.co/` models can be
removed from the menu after a question, and an Ollama download can be cancelled by closing its
connection (measured); LM Studio has neither. Details, measurements and what is [UNVERIFIED]:
[[model-install]].

## Amendment 2026-12-08: Unsloth, a key for a local server, hints for an off server

**Unsloth** (Unsloth Studio) is the fifth `LocalServer` (id `unsloth`, default `http://127.0.0.1:8888`,
which is also Jupyter's port). Only Claude Code, Codex CLI and Aider are offered against it
(`local.unsloth` in the catalog; the others get a `model_sources_not` reason). Details, sources and
what is unverified: [[local-models-per-agent]].
- **Detection without false hits.** `GET /api/liveness` must answer JSON with
  `service == "Unsloth UI Backend"`; it needs no key. Anything else on the port (Jupyter) counts as
  off. With the proof but no stored key the state is `Hint::KeyMissing`; `GET /v1/models` with the
  key answering 401 or 403 is `Hint::KeyRejected`; otherwise the server runs, with its models (an
  entry that has a `task` is no chat model and is skipped). A model's size is shown only where the
  server reports it, else "?". No "Add model" for Unsloth.
- **Key.** (Follow-up below: bound to an address.) `KeyOwner { Cloud, Local }` generalizes the `{key}` placeholder: it stays unfilled in
  `ModelLaunch.env` until the process starts (`manager::model_env`, `fill_key`), is allowed in env
  values only, and only for a server with a key account (`LocalServer::key_account`,
  `local_unsloth`). The key lives in the OS keychain (`local_keys.rs`), never in `local-servers.json`
  or a log; the window learns only `keyStored`. The probe sends it to the configured Unsloth address
  alone, and only while the address is the one it was entered for (follow-up below). It may still
  go over plain http to another computer, if the person entered it for that address: the settings row warns and names the key.
- **Hints.** A server that is off carries `hint` (`appOnly`, `keyMissing`, `keyRejected`), plus
  `startable` and `keyStored` (all skipped in the JSON when empty, so an older window reads the state
  as before). `appOnly` comes from the process list (`local_apps.rs`: Windows ToolHelp, Linux
  `/proc/*/comm`, macOS libproc), matched on the whole process name, lowercase, without `.exe`, and
  only for a server on a loopback address. Wording and next step per server are in `localLlm.ts`
  (`hintText`); the bar shows an amber dot, the model menu a note under the server's heading.
- **Start.** Only LM Studio is startable: `~/.lmstudio/bin/lms server start` as an argv without a
  shell, no console window, 20 s limit, then a probe. The command `start_local_server` answers with
  the new state, the window says in words when it failed.
- **Probes** now run in parallel (`thread::scope`) with 800 ms per request and no redirects, so a port
  that accepts and never answers (LM Studio's server while its app runs) cannot block the others.
  Unsloth's `/v1/models` gets 3 s and falls back to "running, no models".
- **Logo.** No official logo with a clear license was found, so `unsloth.svg` is a neutral letter "U"
  drawn for Hangar (`src/assets/local-llm/NOTICE.md`).

### Unsloth follow-up (2026-12-08): key bound to its address, one start at a time
- **The key is bound to the address it was entered for.** `local-servers.json` carries a
  non-secret `unslothKeyAddress` (the normalized base at the moment the key was stored).
  `HttpFetch` and the session start send or fill the key only when the address in effect is exactly
  that one: the probe checks it against the very snapshot it builds the URL from, the start checks
  it in `model_for_start` and again at the process start (`model_env`, against the address the launch
  carries, `ModelLaunch.key_base`). Changing the address unbinds the key, so a redirect through
  `set_local_server_address` (a compromised window, say) sends nothing; the state is `keyAddress`
  ("found, but its address was changed, enter your key again") and entering the key again binds it
  to the new address. The window never learns the key, so it cannot move it. No native dialog and
  no dependency were needed. An older file has no binding: the key must be entered once more.
  Plain http to another computer gets its own warning that names the key.
- **Aider is not offered for Unsloth.** Its environment loses to the user's `.aider.conf.yml` and
  a project's `.env` (measured 2026-12-07, see the catalog), so a real OpenAI key could be sent
  to Unsloth; the reason shown is `config_file_only`. Claude Code and Codex CLI stay.
- **`start_local_server` runs one at a time**: a second call while one runs answers `busy` at once
  (`StartGate`, `try_lock`). The window shows "Starting the server …" and ignores a second click.

## Amendment 2026-12-09: a key for every local server
Every local server gets a key area below its address in Settings > Providers: Unsloth's stays
required, the key of Ollama, LM Studio, Llama and Strata is optional (a server started with an API
key, or a proxy in front of it). The servers' own auth is in [[local-models-per-agent]] ("Keys for the
local servers"). Decisions:
- **Account per server.** `LocalServer::key_account` is `local_<server>` for all five;
  `key_required` is true for Unsloth only. The commands `set_local_server_key` and
  `delete_local_server_key` already took a server, so no command, capability or schema changed. The
  window learns only `keyStored` (now for every server), never the value.
- **Binding for every server.** `local-servers.json` holds `keyAddresses` (server to the base address
  the key was entered for) instead of `unslothKeyAddress`, which is still read when `keyAddresses`
  has no entry for Unsloth; the next write drops it. A key is sent, or put into `{key}`, only while
  the address in effect is that one; a changed address unbinds it for that server only. File limit
  4 to 8 KB.
- **Sent only on demand.** `HttpFetch` asks Ollama, LM Studio, Llama and Strata without the key, as
  before, and repeats the request with `Authorization: Bearer` only after a 401 or 403 and only for
  a bound key; Unsloth keeps its rule (the key goes to `/v1/...`, never to its liveness check). The
  key never goes to another server or address, follows no redirect and is never logged or returned.
- **Hints.** A refusal that stays is `keyMissing`, `keyRejected` or `keyAddress`, as for Unsloth, in
  the bar, the menu and Settings; the server then counts as not running, since no program could
  start against it. Strata's metrics refusal without a stored key is no hint (port 8080 is common),
  see [[local-models-per-agent]]. Rejected: probing with the key first (it would reach every
  service that shares a port) and a hint for any 403 (Jenkins).
- **Catalog.** `{key}` stays for Unsloth. A server that only may take a key writes
  `{key:fallback}` (letters, digits `.` `_` `-`, or nothing) in an env value, never in an argument:
  the stored key, or the fallback while none is stored, it is bound to another address or the
  keychain fails. A start with a stored but unbound key therefore runs as before and does not
  refuse (Unsloth still does). Used where the program reads a bearer token from a variable it needs
  anyway: Claude Code, Kimi, Qwen and Copilot CLI; Codex CLI, Aider (all four servers: a project's
  `.env` can move its base address and a real key would follow), Goose, Oh My Pi and Hermes stay
  unchanged, with reasons in [[local-models-per-agent]].
- **Window.** The key row follows each address; one short sentence says the key is only needed
  where the server asks for one (for Unsloth: that it is required). The plain-http warning names the
  key for Unsloth and for any server with a stored key.
- **The key belongs to the address, not to the service.** Binding limits where the key goes, not
  who answers there: another service that takes over the address (a Jenkins on port 8080, say)
  would get the key after its 401 or 403 as well. So a refusal that stays with the key is
  remembered per server and address (in memory, `AuthNotes` in the address book): the background
  probes, Add model, removing and the status polls then ask without the key only. A refresh
  (`local_llm_refresh`, which the window calls at every focus) only probes and forgets nothing:
  otherwise a service that refused the key would get it again after each focus. The notes are
  cleared only by entering a new key, deleting the key and a new address; the key's binding and
  the hint stay as they are. A service that was given the key once, before it refused it, cannot be
  excluded; that is the price of asking plain first.
- **"Only offer what works."** `ServerState.keyNeeded` is set while a server runs because of a
  request that needed its key (the plain one was refused, the keyed one worked; also in memory per
  address). A catalog entry that passes no key (no `{key` in its `env`, `LocalSpecs::keyless`,
  `local_keyless` in the profile view, like `local_default_only`) is then not offered for that
  server, and `model_for_start` refuses the start with `ModelError::KeyNeeded` instead of letting
  the program fail inside. The same holds for a restore: no fallback to another model.
- **Add model, remove and their status polls** use the same rule through one helper
  (`local_keys::send_keyed`), with the key `LocalKeys::for_address` returns only for the bound
  address; a refusal that stays is `HubError::KeyRefused`.
- **File.** `to_json` writes `unslothKeyAddress` beside `keyAddresses` for one more version, so a
  downgrade keeps Unsloth's binding; it is dropped after that.
- **Window.** For the four optional servers there is no "no key stored yet" line; the plain-http
  warning names the key as soon as one is typed for a remote address, before it is saved.

## Amendment 2026-12-22: Magnitude, a model that must still be there

**Magnitude** is the sixth `LocalServer` (id `magnitude`, default `http://127.0.0.1:10100`), to be
found and used only; loading and deleting its models stays in Magnitude. Evidence:
[[magnitude-measurement]].
- **Detection.** `GET /health` must answer 200 with `service == "magnitude-acn"`, then
  `/inference/v1/models` is read. A web page answered with 200 never counts, a service that is
  still starting (503) counts as off. Models whose `supported_parameters` lack `tools` are left
  out, since no agent can work with them. Size and loaded state are unknown and stay so.
- **Every start checks the model.** Magnitude answers an unknown model name with another model
  instead of an error. `ModelLaunch.must_list` makes `manager::spawn` ask the server right before
  every process start (new, restored, restarted) whether it still lists the model
  (`local_llm::check_listed`, 5 s per request, on the start's background thread). If not, or if
  the server does not answer or refuses the key, nothing starts (`ModelError::NotListed`,
  `NotAnswering`, `KeyRefused`). Rejected:
  relying on the last probe, which can be older than a removal. What stays open: a model removed
  while the session runs.
- **Agents.** Claude Code, Codex CLI (a provider of its own for this start) and Aider, all measured.
  Programs whose recipe was not run against Magnitude stay "not checked"; OpenCode stays out for the
  reason it has for every other server.
- **Key.** Optional, as for Ollama: only Magnitude's network access asks for one, on `/inference`.
  Codex CLI and Aider pass none and are not offered then.
- **Logo.** A plain letter "M" drawn for Hangar: Apache-2.0 grants no trademark rights, and no brand
  guideline was found.

## Amendment 2026-12-22: downloading and removing in Magnitude

Replaces "loading and deleting its models stays in Magnitude" above for downloading and deleting;
loading stays there. Evidence: [[magnitude-download-measurement]].

- **The way: its command line tool, as an argv list.** Rejected: HTTP. The same data travels over
  Magnitude's internal `/rpc`, a versioned Effect RPC protocol (version 31 at commit `0db3298`)
  with an instance header and a list of breaking changes; the tool is the documented surface. The
  tool talks to the running service only, never starts one and needs no key.
- **Where the tool is.** Only Magnitude's own install places, never `PATH`: another program named
  `magnitude` must not be run. On Windows the desktop app's `resources\magnitude.exe` comes first,
  because beside it the "Magnitude CLI" folder holds only a launcher. Without the tool nothing is offered. It runs with the scrubbed
  environment of every child, without a console window, from its own folder, with a time limit and
  a cap on its output.
- **Only this computer**, as for Ollama: another address set in Settings offers nothing and the
  backend refuses (`remote`). Key rules unchanged.
- **Only what runs.** Versions rated `DoesNotFit` or `Unsupported`, and gated or unsupported
  repositories, are not offered.
- **Removing.** `rm` deletes only Magnitude's own download and merely hides any other model.
  The backend removes a model only when all of this holds, asked right before: its `origin` in
  `models list --json` is `Added`, it is installed, and its file in the snapshot of that commit
  resolves to a path inside Magnitude's own store (`~/.magnitude/models`; links out of it do not
  count). The menu offers removal by the file in the store. Everything unclear has no removal.
- **Cancelling.** An accepted `cancel` does not prove the download stopped: the list decides. A
  failed or ineffective one is told to the window, which offers it again.

## Amendment 2026-12-22: Server menu (start and open from the top bar)

The owner wanted to start Ollama and the others with a click and to reach their model window. Each
badge in the top bar is now a button with a menu: the state in a sentence and, only where it works,
"Start server", the models, "Find and install models" (servers Hangar can install into right now),
"Open app" (when it cannot, with an app in a known place; so Magnitude while it is off or lacks its
command line tool) and "Settings".

**What may run** (`src-tauri/src/local_start.rs`). A program from its documented install place, or
from the `InstallLocation` of its own uninstall entry (Windows), with fixed arguments: no shell, no
`PATH` search, no path from the window. It gets the environment of `child_env::sibling`, as Hangar
Note does: on Windows the user's own as `CreateEnvironmentBlock` builds it. On Linux and macOS that
is a short list of Hangar's variables, too short for a server (`ollama serve` without
`OLLAMA_MODELS` uses another model folder), so for these starts alone it is extended by proxy and
certificate variables, the graphics card choice, `HF_HOME`, `HF_HUB_CACHE` and the server's own
prefix (`OLLAMA_`, `LLAMA_`, `UNSLOTH_`, `MAGNITUDE_`). `UNSLOTH_API_KEY` alone is left out:
Hangar sets it itself for a Codex CLI session against Unsloth, and a Hangar started from one would
pass its stored key on; other keys such as `LLAMA_API_KEY` stay, or a protected server would run
open. Hangar Note and Drive keep the short list.
No console window, its own process group and no job object, so it keeps running when Hangar ends
and sees none of Hangar's tokens or session markers.

**Limit: inherited handles (Windows).** Rust's `Command` passes `bInheritHandles = TRUE`, so the
started program also gets every handle Hangar holds as inheritable at that moment, despite
`Stdio::null()`; measured in review: a pipe stayed open as long as the child lived. Turning that off
(`CommandExt::inherit_handles`) is unstable in Rust 1.100 (issue 146407), and an own
`CreateProcessW` would need its own argument quoting and environment block, which was not taken on
for this. Revisit once the method is stable.

| Server | Start | Open app | Basis |
| --- | --- | --- | --- |
| Ollama | Windows `Programs\Ollama\ollama app.exe hidden`; macOS `open -a Ollama --args hidden`; Linux `ollama serve`, not when a systemd unit exists | no (installs through Hangar) | `hidden` read in `app/cmd/app/app.go`; Windows measured |
| LM Studio | `~/.lmstudio/bin/lms server start` (starts the app too) | no (installs through Hangar) | measured |
| Llama (llama.app) | `llama serve --port 9931` from `%LOCALAPPDATA%\Microsoft\WindowsApps` or `~/.local/bin` | no: the Store app has no documented way to be started | paths read in `llama.app/install.ps1` and `install.sh` [UNVERIFIED: not run] |
| Strata | no: the desktop app serves only after a model is chosen in it | Windows, macOS | Windows measured (log: "no model is loaded yet") |
| Unsloth | Desktop (`Unsloth\unsloth-studio.exe`, app bundle), else `unsloth studio -p 8888` | Desktop | vendor docs and `studio/src-tauri` [UNVERIFIED: not installed here] |
| Magnitude | Desktop with `--background`, else `magnitude serve` | Desktop | `desktop/src/main.ts`, `install.ps1`, `install.sh` [UNVERIFIED: not run, it was in use] |

Evidence for the three starts that were not run, which stay [UNVERIFIED]:
- Llama: `install.ps1` puts `llama.exe` into `%LOCALAPPDATA%\Microsoft\WindowsApps`; `serve`
  without a model runs a router in the foreground. The port is named because llama.cpp's default is
  9931 only since 2026-10-09 (before: 8080, Strata's port) and `LLAMA_ARG_PORT` can change it.
- Unsloth: Studio binds `127.0.0.1:8888` and asks for a password only with an external host or a
  tunnel.
- Magnitude: 0.3.49 registers `--background` itself as its autostart.

**When a start is offered** (`ServerState.startable`, decided by the probe): the server does not
answer, its program is installed, and its address is the default. With another address nothing here
can make a server listen there; LM Studio is the exception, since `lms` serves where LM Studio is
set to, as long as that is this computer. While the server's program runs without the server, only
LM Studio and Llama get a start: a second Ollama or Unsloth tray app only hands over to the first,
and Magnitude Desktop without its service ignores a second `--background` (`app.asar` 0.3.49: the
running app acts only on quit, show window and retry), so it keeps "Open app" alone. A server that
wants a key answers already and gets none.

**Waiting.** `start_local_server` runs one start per server and returns once the server answers
(a question for its key counts), at most 60 s after the program was started, or after a command
ended; Ollama answers 500 for some 15 seconds while it loads. `lms server start` itself gets 60 s,
since it also starts LM Studio when that is closed (8.7 s here with a warm disk cache). A program
that fails at once is reported as failed; one that is only slow stays running and
the window says it does not answer yet. The badge follows the state by itself.

**No "Stop".** `lms server stop`, ending `ollama serve` or `magnitude serve` or `strata runtime
stop` would cut off every session and every other program using that server, and Hangar cannot know
who that is. Each program's own tray icon or window quits it.

## Amendment 2026-12-22: the start decides the address

**Context.** `env` in a project's `.claude/settings.json` wins over the process environment, so a
folder could send a session that was started with a local or OpenRouter model to another server,
the key included ([[claude-address-measurement]]).

**Options.** (a) Repeat the values in `--settings`: needs merging with the gate's, status line's and
profile's `--settings`, holds only the names listed (proxy and provider switches would each need a
pin), and cannot pin the key without putting it on the command line. (b)
`CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1` in the child's environment.

**Decision.** (b). Whenever the chosen model's variables set a non-empty `ANTHROPIC_BASE_URL`, the
start also sets the variable (`apply_secrets_then_model`, `src-tauri/src/manager.rs`), for local
servers and OpenRouter alike. The key stays in the environment only.

The start also removes Claude Code's six platform switches (`CLAUDE_CODE_USE_BEDROCK`, `_VERTEX`,
`_FOUNDRY`, `_MANTLE`, `_ANTHROPIC_AWS`, `_ANTHROPIC_GOOGLE_CLOUD`) that come from the start
environment, a profile or a stored secret, unless the model's own entry sets one: each of them beats
`ANTHROPIC_BASE_URL`. Every local entry and OpenRouter's set `CLAUDE_CODE_SUBAGENT_MODEL` with
`CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, so an agent file's `model` cannot name another one (2.1.257 and
newer; it also replaces the person's sub-agent default for these sessions).

**Consequences.**
- Provider, address, key, header and proxy settings from any Claude Code settings file do not apply
  to these sessions, the person's own included, and model pins from managed settings (`model`,
  `fallbackModel`, `modelOverrides`, `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_*_MODEL`) are ignored
  too; `availableModels` still applies. A proxy the person needs goes into the system environment.
  CA bundle, tool proxy and git variables in settings are ignored only from 2.1.300 on by the
  changelog (mTLS and extra CA bundles already from 2.1.212). Sessions with a vendor model are
  unchanged.
- No minimum version: 2.1.126 already holds the address, only a project's proxy stays effective
  there, and refusing to start would not make that version safer for anyone who has no such project.
- Known rest: `CLAUDE_CODE_EXTRA_BODY` from a project can still change the model name sent to the
  chosen address; on OpenRouter a spending limit on the key bounds the cost. Hooks and MCP servers
  of a trusted folder run code and are outside this; a profile that sets its own gateway through
  `env` without a model choice is not covered.
- Codex CLI ignores these keys in project files; nothing to do there.

## Amendment 2026-12-22: adapters, and every local server where a program can take it

The owner wants every local server with every agent it can work with. Arguments and variables are
not enough for some programs. Evidence: [[local-adapter-measurement]].

- **`local.<server>.adapter`** = `opencode`, `pi`, `omp`, `aider`, `qwen`, `goose` or
  `kimi` (the last three only check before the start, see below): Hangar adds what the entry's
  arguments cannot, from its `HANGAR_LOCAL_*` values (`src-tauri/src/local_adapter.rs`). This
  replaces the earlier rule "no file written by Hangar": Hangar writes small files into its own
  data folder (an extension, a settings overlay, a model settings file), never the user's. The key
  stays in the environment.
- **OpenCode:** the configuration is merged with the gate's and the user's own
  `OPENCODE_CONFIG_CONTENT`, also one from the profile's keychain (objects by key, lists joined,
  the local model last). Offered from 2.4.6 (`local_adapter::OPENCODE_FROM`).

## Amendment 2026-12-22: a local session stays local

A session started with a local model sends nothing to another model or address: not through side
models, sub-agents, a resume or a project's settings. What cannot be shown is not offered.
Evidence: [[local-leak-measurement]], [[local-guard-measurement]]; the table of agents: [[local-models-per-agent]].

- **OpenCode:** every built-in agent gets the model, and `policies` deny every other provider.
  Before each process start Hangar asks `opencode models --standalone` (only the local model may be
  listed) and `opencode debug config --standalone` (the provider may be defined once); otherwise
  `ModelError::ProviderExcluded`. This covers project and managed settings, which rank above the
  inline configuration. The whole process tree of a question is ended after 20 s.
- **Oh My Pi** (from 19.8.9): a `--config` overlay names the model for every role, allows no
  fallback and turns off the tools that call models of their own; it wins over user and project
  settings. All six servers go this way.
- **Copilot CLI:** `--excluded-tools=task` (a custom agent's `model:` named another model) and an
  empty `COPILOT_PROVIDERS_CONFIG`.
- **Aider:** the model also as weak and editor model, the address as a flag or `--set-env`, and a
  settings file with one `aider/extra_params` entry that pins model and address over a project's. An
  entry named like the model would turn off Aider's own rules for it (edit format, reasoning tags).
- **Checked before the start** (`src-tauri/src/local_guard.rs`, adapters `qwen`, `goose`, `kimi`,
  local and OpenRouter): a settings file that would move the session stops it and is named
  (`ModelError::SettingsRedirect`). Qwen Code: `modelProviders` or `providerProtocol` in the folder's,
  the user's or the system's settings; unreadable counts too. Goose: a recipe naming
  `goose_provider` or `goose_model`; provider and model also go as arguments and as
  `GOOSE_SUBAGENT_*`. Kimi Code: `[secondary_model]` in its config.
- **Kimi Code never resumes a chosen model:** restore and reopen start it fresh with the model,
  since a resumed sub-agent keeps the model it was created with.
- **Removed:** Hermes Agent (local and OpenRouter; its gateway keeps the first environment). A stored
  choice of a removed source starts nothing, also for a cloud source: `model_for_start` no longer
  drops a cloud choice on a restore.
- **Versions:** below an adapter's version (OpenCode 2.4.6, Oh My Pi 19.8.9, Qwen Code 0.31.0, Goose
  1.64.0, Kimi Code 2.10.2) the menu offers no model, the table in Settings says
  `needs_newer_version`, and a start is refused (`ModelError::NeedsVersion`).
- **Not offered:** Goose with Magnitude, which answers an agent file's model name with another model.
- **Open:** Goose: with an agent file that names `model:`, a `provider` argument the model passes to
  `delegate` wins over `GOOSE_SUBAGENT_PROVIDER` and reaches a provider of the user's own. Not
  blocked, since such agent files are common and name no provider themselves. Claude Code and
  Codex CLI: see "the start decides the address" above.

## Amendment 2026-12-22: where a local model lies

Each local model says how it is spread over VRAM, RAM and disk. Rules and formulas:
[[local-model-fit]]; evidence: [[memory-split-measurement]].

- **Expected and reported stay apart:** `Fit.split` is an expectation for this computer,
  `LocalModel.memory` only what the server reports about a loaded model. No server, no figure: the
  field is absent rather than estimated.
- **Only where it describes the program:** VRAM first, then RAM for Ollama, LM Studio, Llama and
  Unsloth. Not for Strata, which may read experts from the file, not for a model that is too big and
  not for a server on another computer.
- **Magnitude's own placement** is used instead of an estimate, with its context and buffers added.
  `need` is now the sum of the three parts, so a streamed model shows what all of it takes.
- **Magnitude through its tool:** its HTTP interface has neither size nor loaded state, so the probe
  also uses `models list --json`, run in the background at most every 25 s; the other servers never
  wait for it. Rejected: the internal `/rpc` (versioned, not
  documented), and asking at every probe (a process every 10 s).
- **The table of agents is a test:** `every_agent_offers_the_local_servers_of_the_table` in
  `src-tauri/src/agent_catalog.rs` fails when a program or server is added without a decision.

## Amendment 2026-12-22: Hermes Agent by its arguments

Hermes does run with local models: the removal above was too broad, one start form holds the address.
Evidence: [[hermes-session-route-measurement]].

- **Context.** One background gateway keeps the environment of its first start, so no variable
  reaches a session, and the classic REPL drops `--base-url`.
- **Options.** (1) `--ignore-user-config` with `--base-url`: per session, no file written; the
  user's settings and MCP servers do not apply, the client is plainer, a key only as an argument.
  (2) A profile of Hangar's own: a folder in the user's Hermes home, parked by an already running
  gateway on first use, none of the user's settings either. (3) A `providers:` entry in the user's
  config: keeps everything, but writes the user's file and lets the user's fallback providers answer.
- **Decision.** (1), for Ollama, LM Studio, Llama, Strata and Magnitude (`hermes` in
  `agent_catalog.toml`, adapter `hermes`: from 0.22.2, nothing handed over, never resumed), with a
  fixed `--toolsets` list: web, terminal, file, code_execution, skills, todo, memory,
  session_search, clarify. Left out are the tools that can hand content to another model or start
  work elsewhere (vision, browser, computer use, delegation, cron, connections, image and video
  generation, speech): the worker keeps the gateway's cloud keys, and image analysis was measured
  to fall back to OpenRouter.
  OpenRouter, Unsloth and a server that answers only with its key stay out: the key would be visible
  in every process list ([[0038-cloud-model-providers]]). (OpenRouter is back since 2026-12-24 with
  the key stored in Hermes; amendment there.)
- **Consequences.** A local Hermes session runs with Hermes' default settings and without image and
  browser tools; the start menu says so (`note = "isolated_start"` of a local entry). A typed
  `/model <name>` is the user's own switch and can lead to the provider configured in Hermes. A new
  Hermes toolset is not offered until it was checked and added to the list.
- **Open.** (3) behind a switch like Kimi's entry ([[0050-kimi-gate-entry]]) would give the full
  program; it needs a check that refuses the start while `fallback_providers` or a delegation or
  auxiliary provider is configured. Keys for OpenRouter and Unsloth need the owner's decision.
