---
title: "ADR 0038: Cloud providers as a model source (OpenRouter)"
type: decision
status: accepted
superseded_by:
tags: [agents, catalog, models, openrouter, cloud, keychain, secrets, settings, start-menu]
sources: []
created: 2026-11-30
updated: 2026-12-25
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

### Top models (amended 2026-12-01, the owner's wish)
Hundreds of models are hard to choose from. The OpenRouter section offers a submenu "Top 20" of
the models people used most with tools last week, kept current without polling
(`src-tauri/src/cloud_top.rs`). Facts in [[cloud-models-per-agent]] ("Top models").

- **Source: the official Data API**, `GET https://openrouter.ai/api/v1/datasets/rankings-daily?
  period=week&modality=tool_calling`. It is the documented, licensed source of the public rankings
  (CC BY 4.0); `tool_calling` counts only traffic with tool calls, which is what an agent CLI
  produces, and `week` smooths single days. The website and `/api/frontend/*` are not used: the
  terms forbid scraping. Alternative rejected as the main source: `/api/v1/models?sort=top-weekly`
  needs no key, but counts all traffic, not tool calls.
- **Which week:** with `period=week` each row's `date` is the first day of its ISO week; the
  default window ends with the last complete UTC day, so the newest week is usually still running.
  Hangar takes the newest week whose last day (`date` + 6) is on or before `meta.end_date`, or the
  newest one when none is complete. Within it: by `total_tokens`, most first, ties by name; the
  aggregate row `other` dropped.
- **The key:** the Data API needs a key; it is the person's own OpenRouter key from the keychain.
  The backend reads it at the request and sends it only as `Authorization: Bearer` (header marked
  sensitive) to that fixed HTTPS URL (`key_may_go_to`: scheme `https`, host `openrouter.ai`, no
  port, no user info), with the model list's client (no redirects, 10 s) and at most 2 MiB read.
  It never goes to the window, a log line, an error text or the stored file (tests). Without a
  stored key nothing is asked, as for the model list.
- **Untrusted answer:** a fixed shape (`data` array, `meta.as_of` as RFC 3339 between 1970 and
  9999-12-31, `meta.end_date` as a real date), at most 5000 rows (a real answer has some 300); a row of the wrong shape costs only
  itself. `total_tokens` is read as a whole number: a string of 1 to 38 digits into a `u128`, or a
  JSON integer; a sign, fraction, exponent or longer string drops the row.
- **Mapping:** a `model_permaslug` is the model's `canonical_slug` from the model list, plus the
  variant suffix of the id (`:free`, `:batch`), which ranks separately; variants share the
  canonical slug, so the pair (canonical slug, suffix) picks the id. A name equal to a listed id
  matches too. The model list is the one the search uses (tools only, `valid_id`), so the top list
  never offers what the search would not.
- **Fallback:** when the Data API fails (any status outside 2xx, too large, no answer, wrong
  shape), the model list is missing, or fewer than 10 ranked models are in the list, Hangar takes
  `GET /api/v1/models?sort=top-weekly&supported_parameters=tools&limit=100` (no key) and its
  first 20 valid models. `top-weekly` is defined in the OpenAPI schema as "tokens processed in the
  last week"; `most-popular` is not defined further, so it was not taken. The result names its
  source (`ranking` or `popular`, the value for this fallback). If both fail, nothing changes.
- **Refresh:** the list with `source`, `asOf` (the ranking's `meta.as_of`, or the fetch time for
  the popular list) and `fetchedAt` is written atomically to `top-models-openrouter.json` in the
  app's config folder (no key in it) and read back once, checked like an answer (times between
  1970 and 9999-12-31, which the window's `Date` holds); a broken file is no list. The window
  asks with `provider_top_models` once the key is known and when a flyout opens (at most every
  10 minutes); the command answers at once with the stored list and, when it is older than
  6 hours, starts one refresh on its own thread: single flight, 30 minutes of pause
  after a failure, and a failure never replaces a list. A new list comes as `provider-top-changed`
  to the main window. So one ranking request per 6 hours, two per hour at most while it fails, far
  below the Data API's limits (30 per minute per key, 500 per day per account).
- **Interface:** in the OpenRouter section after the models picked last: "Top 20" (the real count
  when fewer were matched), a row that opens its submenu on a click, Enter or Right arrow. The
  submenu lists rank and name; a model that takes reasoning has its levels in a submenu as
  elsewhere; a click starts with the program's own effort and the model joins the models picked
  last. Below a line the attribution the license asks for, small and in the UI language, in the
  form of OpenRouter's citation line: "Source: OpenRouter (openrouter.ai/rankings), as of <day of
  `as_of`>", or "Most used on OpenRouter last week, as of <day>" for the fallback; it opens
  `https://openrouter.ai/rankings` in the browser. The attribution sits in the submenu, right
  below the data it names. The search lists the top models first, in rank order and
  with "Rank n", also among the hits of a query.

## Consequences
- Hundreds of hosted models in five agent CLIs with one key and no config file edits.
- The person pays OpenRouter; Hangar says so where the key is entered.
- Open: more providers (each an enum value with fixed URLs), more agents (GitHub Copilot CLI, Kimi
  Code CLI, Hermes Agent and Cline look possible, see [[cloud-models-per-agent]]), `~` aliases, the
  model list's prices in the search, and the collapsed rail.
- Goose takes the provider's saved model on a resume before the variables, as with Ollama
  ([[local-models-per-agent]]).

## Evidence
- Top models: https://openrouter.ai/docs/api/api-reference/datasets/get-rankings-daily.md,
  https://openrouter.ai/docs/cookbook/administration/data-api.md, https://openrouter.ai/openapi.json
  (`getRankingsDaily`, `RankingsDailyResponse`, the `/models` parameters `sort` and `limit`), read
  2026-12-01; measurements in [[cloud-models-per-agent]].
- OpenRouter: https://openrouter.ai/docs/guides/coding-agents/claude-code-integration,
  https://openrouter.ai/docs/api-reference/models/get-models, https://openrouter.ai/docs/responses,
  https://openrouter.ai/settings/keys (read 2026-11-30).
- Claude Code model variables: https://code.claude.com/docs/en/model-config.
- Codex CLI `model_providers` and `-c`: https://learn.chatgpt.com/docs/config-file/config-advanced;
  measured with Codex CLI 0.172.0, see [[cloud-models-per-agent]].
- Aider: https://aider.chat/docs/llms/openrouter.html. Qwen Code and Goose: sources in
  [[cloud-models-per-agent]].

## Amendment 2026-12-05: more agents
`remote.openrouter` entries were added for GitHub Copilot CLI, Hermes Agent and Pi (measured against
a local probe server, [[provider-probe-measurement]]) and for Oh My Pi and Kimi Code CLI (documentation
only). OpenCode was measured and left out: its model lives in `OPENCODE_CONFIG_CONTENT`, which the
gate also uses, and an id outside its own list silently starts another model. Details and the exact
values: [[cloud-models-per-agent]]. Of the agents named under "Open" above only Cline stays out (the
key could only go as an argument); every agent that is not offered now names its reason, shown in
Settings > Providers ([[0022-models-and-local-llm-servers]], amendment of the same day).

## Amendment 2026-12-05: prices and key usage
The public model list also carries each model's prices; the cost overview uses them for Claude Code
runs against OpenRouter, and `GET /api/v1/key` gives the key's own spending, shown as one line in
credits ([[openrouter-usage-reading]], [[costs-and-handover]]). Both use the stored key only on the
backend and only toward `openrouter.ai`.

## Amendment 2026-12-22: a project's settings cannot move the session
The fixed base URL above holds only if the program takes it from the start. For Claude Code the
start now says so ([[0022-models-and-local-llm-servers]], amendment of the same day;
[[claude-address-measurement]]).

## Amendment 2026-12-24: Hermes Agent answers with its own key
Hermes was left out on 2026-12-22 because no variable reaches a session and an argument would show
the key. Provider and model do reach it, and Hermes has a key store of its own
([[hermes-openrouter-measurement]]). So `remote.openrouter` of Hermes hands over no key and carries
`note = "own_key"`: the start asks for none of Hangar's and reads none, and the start menu says whose
key is used and how to store one. Rejected: writing Hangar's key into Hermes' files (the user's
folder, a second copy of a secret), and checking Hermes' files for a key before the start (they hold
secrets and their format is Hermes' own). The menu still shows OpenRouter only while Hangar
stores a key too, as for every program. A key from `hermes auth add` is ignored while Hermes' config
names a custom provider with a `base_url`, so the menu also names `.env`. A chosen model still starts a new conversation, never a resume.

## Amendment 2026-12-25: a missing key in Hermes is said before the start
Without a key Hermes starts and then only shows a failed request. Hangar now asks Hermes itself
(`hermes auth list`, for OpenRouter and for OpenAI, where a key for OpenRouter may also sit) and
stops with the command that stores one, only when both answers are empty; an error or a timeout
stops nothing, and neither does a key in the session's environment or a profile with arguments of its
own, which can name another Hermes profile. One case stays: a key taken off with `hermes auth remove`
and then written into Hermes' `.env` by hand works in Hermes but is not listed. The command Hangar
names (`hermes auth add openrouter`) lists it again.

> [!question] Unverified
> Whether a running Hermes gateway that was started with a key in its own environment would answer
> although both lists are empty. Hangar would then stop a start that could have worked.

Hermes' files stay unread, so the rejection above holds. It costs a start of Hermes
with an OpenRouter model 1.4 to 3 s, twice that without a key.
The user's `fallback_providers` still answer when OpenRouter fails, with another model; Hermes says
so after the answer. That is the user's own setting and has no switch per session, so Hangar leaves
it alone. Evidence: [[hermes-key-and-fallback-measurement]].
