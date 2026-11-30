---
title: "ADR 0038: Cloud providers as a model source (OpenRouter)"
type: decision
status: accepted
superseded_by:
tags: [agents, catalog, models, openrouter, cloud, keychain, secrets, settings, start-menu]
sources: []
created: 2026-11-30
updated: 2026-11-30
---

# ADR 0038: Cloud providers as a model source (OpenRouter)

## Context
[[0022-models-and-local-llm-servers]] made a model one click: the vendor's own models and the
models of a local Ollama or LM Studio server. People also want the hosted models of other vendors
(Qwen, DeepSeek, GLM, Kimi, Gemini, GPT, Claude) inside the agent CLI they already use. OpenRouter
serves several hundred of them behind one key, and speaks both the Anthropic Messages API and the
OpenAI API, so most agent CLIs reach it with a base URL and a key alone.

Facts this decision rests on (read on 2026-11-30, details and sources in
[[cloud-models-per-agent]]):
- OpenRouter's Anthropic base for Claude Code is `https://openrouter.ai/api` (no `/v1`: Claude
  Code appends `/v1/messages`); its OpenAI base is `https://openrouter.ai/api/v1`.
- `GET https://openrouter.ai/api/v1/models` answers without a key: `{ "data": [{ "id", "name",
  "supported_parameters": [...] , ... }] }`. Measured: 469 models, 409 with `"tools"`, 0.9 MB.
  20 ids start with `~` (aliases such as `~anthropic/claude-opus-latest`).
- Keys are created at `https://openrouter.ai/settings/keys`.

## Options
1. **A free base URL per profile** (`env` in `profiles.toml`): works today, but the key would sit
   in plain text in the profile, and nothing stops it from going to any host.
2. **A provider table with fixed base URLs, a key in the keychain, one catalog field per agent**
   (chosen): the key goes only where the table says, the catalog (data) says how each agent takes
   it, and the window never sees it.
3. **A generic "OpenAI compatible" provider with a user-entered URL**: flexible, but every typo or
   hostile URL would receive the key; postponed until there is a reason (see Consequences).

## Decision

### Providers (`start_model.rs`)
- `CloudProvider` is an enum; version 1 knows `openrouter` only. Each provider has fixed base URLs
  per `Protocol` (`anthropic`, `openai`, and `origin` for programs that append the API path
  themselves), a display name and a keychain account. No URL ever comes
  from the catalog, a profile or the window. A new provider is a new enum value with its table
  rows, nothing else.
- `ModelSource` gains `openrouter`. A choice `{ source: "openrouter", id }` is stored with the
  session like every other ([[0022-models-and-local-llm-servers]]); a Hangar that does not know the
  source drops only the model when it reads the workspace (`start_model::lenient_stored`), and the
  old format without it still loads.
- The id rule of ADR 0022 stays: `~` aliases fail it and are not offered. Their targets are in the
  list under their own ids, so nothing is lost; allowing `~` would touch every source's rule.

### Catalog (`agent_catalog.toml`, `profiles.toml`)
- New optional field per agent, beside `local`: `remote = { openrouter = { protocol = "anthropic" |
  "openai", args = [...], env = { ... } } }`. A profile may set it too and replaces the catalog's,
  like `local`.
- Placeholders: `{model}`, `{base}` (the provider's base for the entry's `protocol`) and `{key}`.
  `{model}` must appear in the args or an env value. **`{key}` is allowed only in env values,
  never in args**: arguments are visible to every process on the machine (process list), the
  environment of another user's process is not. `check()` refuses `{key}` in an argument, also
  inside a longer value, with a test (`the_key_placeholder_is_only_allowed_in_env_values`). Any
  other placeholder is refused as before.
- Expanded arguments pass `batch::argument_ok` like every model argument.
- Version 1 offers exactly five agents, each with its source in a comment beside the entry and in
  [[cloud-models-per-agent]]: Claude Code, Codex CLI, Aider, Qwen Code, Goose.
- Programs that know OpenRouter's address themselves get it pinned anyway, so a project's `.env`
  or config file cannot send the key elsewhere (security review, amended 2026-11-30): Aider gets
  `--set-env OPENROUTER_API_BASE={base}` (it loads project `.env` files with override and applies
  `--set-env` after them) and the same variable in env; Goose gets `OPENROUTER_HOST={base}` with
  `protocol = "origin"` (a variable wins over Goose's config files).

### The key
- Entered once in Settings > Providers, stored only in the OS keychain through the existing
  `SecretStore` (service `hangar`, account `provider_openrouter`). Profile secrets always hold a
  `/` (`<profile id>/<VARIABLE>`), so this account can never meet one, also not in the Windows
  Credential Manager, which ignores case. The name passes `secrets::is_valid_name`.
- Commands: `provider_keys` (stored or not, per provider), `set_provider_key`,
  `delete_provider_key`. The window never gets the value back. After a change the backend sends
  `provider-keys-changed` with the new state. A key is trimmed; one with a space or control
  character inside is refused. No key is logged or put into an error text.
- At the start the launch keeps `{key}` as it is; the key is read from the keychain at each process
  start and put into the env values (`start_model::fill_key`), so it is never stored with the
  session, its restart data or the recent sessions. **Without a readable key the process does not
  start** (`ModelError::NoKey`, `KeyUnreadable` for a failing keychain; amended 2026-11-30 after
  the security review): a session never runs with an empty key, also not on a restart after the
  key was removed.
- **Order:** the model's env is applied after the profile's env and after its secrets, as for
  local servers: a real Anthropic key a profile keeps as `ANTHROPIC_API_KEY` is overwritten with
  the empty value the entry sets, so it never goes to OpenRouter.
- A new start with an OpenRouter model needs a stored key (`ModelError::NoKey`). **A restore, a
  restarted placeholder or a reopened recent session without one does not start either**
  (amended 2026-11-30): falling back to the program's default would send the conversation to
  another provider unasked. The session stays as a placeholder with the translated notice "The
  OpenRouter key is missing. Enter it in Settings under Providers, then restart the session."
  and starts with its model once the key is back. Local and vendor models keep the ADR 0022 rule.

### Model list (`cloud_models.rs`)
- The backend fetches `GET https://openrouter.ai/api/v1/models` with reqwest (already a
  dependency): no key, no account data, user agent `Hangar`, HTTPS only, no redirects, 10 s, at
  most 16 MiB. It asks only while a key is stored and only when the window asks (the menu's search
  opens), then keeps the list for one hour; a failed request keeps an older list. Nothing polls.
- The answer is untrusted: parsed into `{ id, label, reasoning }`, only entries whose
  `supported_parameters` hold `"tools"` (an agent cannot work without tools), ids through
  `valid_id`, labels without control characters, bidi embeddings and isolates (U+202A to U+202E,
  U+2066 to U+2069), zero-width characters (U+200B to U+200F) and U+FEFF, at most 160 characters,
  at most 1000 models, each id once. `reasoning` is true when `supported_parameters` hold
  `"reasoning"`.
- Single flight: callers that ask while a request runs wait for its list instead of asking again.
- Command `provider_models(provider)`.

### Reasoning efforts (amended 2026-11-30, the owner's wish)
- A cloud model offers efforts only when it takes reasoning (`reasoning` above) and the program
  has `effort_args` (Claude Code `--effort`, Codex CLI `-c model_reasoning_effort=`). Offered are
  `low`, `medium` and `high` (`start_model::CLOUD_EFFORTS`), the levels Claude Code, Codex CLI and
  OpenRouter's `reasoning.effort` share. `ProfileView.remoteEfforts` carries them (empty without
  `effort_args`).
- `launch()` takes an effort for a cloud model only from that set and only with `effort_args`;
  the expanded `effort_args` follow the `remote` args. Without an effort the program's default
  stays. Whether the chosen model really reasons is the menu's job (from the list); the backend
  checks the shape and the program.
- How far the level reaches the model is in [[cloud-models-per-agent]] (partly Unverified).

### Interface
- **Settings > Providers**: one plain group "OpenRouter": a password field, "Save", the state
  ("Stored in your system's keychain" / "No key stored yet"), "Remove" while one is stored, a link
  to OpenRouter's key page, and one sentence: costs go to the person's OpenRouter account; cheap
  models are often weaker at agent work. Below the link: create the key with a spending limit;
  running sessions keep it until they end; revoke it on openrouter.ai when in doubt.
- **Start menu flyout** ([[0022-models-and-local-llm-servers]]): after the local servers, a section
  "OpenRouter" for programs with `remote.openrouter`, only while a key is stored: the models picked
  last (kept in this window's localStorage, at most 5, newest first, each with the effort it last
  started with, shown quietly after its name and changed in its levels submenu) and "Search model
  …", which opens a search dialog in the command launcher's look (field, filtered list,
  Up/Down/Page keys, Enter or click starts, Escape closes; where the program takes efforts, a row
  of levels "Default, Low, Medium, High" below the field that applies to the models marked "with
  reasoning"). A text of its own says when the provider lists no model with tools.
- **Without a key the menu shows no OpenRouter section and no hint at all** (amended 2026-11-30,
  the coordinator's UX decision, replacing a first "Enter key in Settings …" row): five flyouts
  stay calm, and Aider or Goose without a running local server get no "›". The way in is Settings >
  Providers and the "What's New" entry. While the keys are not known yet, no section either.
- A session started so shows the model and "OpenRouter" in its tooltip; its badge shows the id
  after the last `/`.

## Consequences
- Hundreds of hosted models in five agent CLIs with one key and no config file edits.
- The person pays OpenRouter; Hangar says so where the key is entered.
- Open: more providers (each an enum value with fixed URLs), more agents (GitHub Copilot CLI, Kimi
  Code CLI, Hermes Agent and Cline look possible, see [[cloud-models-per-agent]]), `~` aliases, the
  model list's prices in the search, and the collapsed rail.
- Goose takes the provider's saved model on a resume before the variables, as with Ollama
  ([[local-models-per-agent]]).

## Evidence
- OpenRouter: https://openrouter.ai/docs/guides/coding-agents/claude-code-integration,
  https://openrouter.ai/docs/api-reference/models/get-models, https://openrouter.ai/docs/responses,
  https://openrouter.ai/settings/keys (read 2026-11-30).
- Claude Code model variables: https://code.claude.com/docs/en/model-config.
- Codex CLI `model_providers` and `-c`: https://learn.chatgpt.com/docs/config-file/config-advanced;
  measured with Codex CLI 0.172.0, see [[cloud-models-per-agent]].
- Aider: https://aider.chat/docs/llms/openrouter.html. Qwen Code and Goose: sources in
  [[cloud-models-per-agent]].
