---
title: Costs per session and day, session handover
type: synthesis
tags: [costs, tokens, handover, claude-code]
sources: ["[[token-usage-measurement]]", "[[context-window-measurement]]", "[[openrouter-usage-reading]]", "[[codex-usage-reading]]"]
created: 2026-11-13
updated: 2026-12-08
---

# Costs per session and day, session handover

## Costs: data sources per agent

| Agent | Source | Shown |
| --- | --- | --- |
| Claude Code, Anthropic models | `assistant` records of the main transcript and of `<session>/subagents/agent-*.jsonl`, usage per `message.id` ([[token-usage-measurement]]); built-in price table | tokens, estimated cost |
| Claude Code against OpenRouter | the same records; `message.model` is the OpenRouter id (`vendor/model`) and there is no cost field ([[openrouter-usage-reading]]); prices from OpenRouter's public model list | tokens, estimated cost |
| Any program using the stored OpenRouter key | `GET /api/v1/key` (`usage_daily`, `usage`), one line in the dialog, in credits, never added to a session or the budget | account line |
| Codex CLI | `token_count` events in rollout files ([[codex-usage-reading]]), but no reliable link from a Hangar session to its rollout | nothing, named as not counted |
| Gemini CLI, OpenCode, Aider and the rest | no local usage log Hangar can tie to a session | nothing, named as not counted |

## Next steps (not built)

- Codex CLI: read `token_count` (`info.total_token_usage` and `last_token_usage`, model from
  `turn_context.model`) once a rollout can be tied to a session. Candidate, [UNVERIFIED]: start the
  session with `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` set to a per-session value, which `codex exec`
  writes as `originator` in `session_meta`; open are the TUI and whether the backend accepts a
  foreign `originator` header without side effects. OpenAI's price list
  (developers.openai.com/api/docs/pricing) joins the table only with this reader.
- Gemini CLI: documented telemetry (`GEMINI_TELEMETRY_OUTFILE`, `session.id`); not installed, not
  measured.

> [!question] Unverified
> Gemini CLI keeps chat files under `~/.gemini/tmp/` that may carry token counts; neither the
> format nor a session link is documented, so Hangar does not read them.

## Backend contract (`src-tauri/src/cost_service.rs`)

- One thread polls every [`POLL_INTERVAL`] (5 s) the sessions of `SessionManager::cost_targets`
  (the context meter's sessions plus title and program name). Each transcript file is read
  incrementally from its start (`Tail` with an unbounded first read, 4 MiB per poll); unchanged
  files cost one `stat`.
- `token_usage.rs`: `response(line)` takes input, output, cache writes (5 minute and 1 hour split,
  the uncovered rest counts as 5 minutes) and cache reads, the model, the time and fast mode.
  Synthetic and empty responses are skipped. A response id seen in two files counts once.
- Local day: `system_local_day` (Windows `SystemTimeToTzSpecificLocalTime`, Unix `localtime_r`), so
  daylight saving time is applied; tests use a fixed Europe/Berlin zone.
- Prices, second layer: a model id not in the table above that has the form `vendor/model` is
  looked up in OpenRouter's model list (`cloud_models::remote_prices`, per million tokens from the
  list's per-token strings; no cache price listed means the input price, no 1 hour write price
  means the 5 minute one; `-1` and malformed values give no price). The built-in and user tables
  win, a hit needs the exact id, and the list is asked only while a stored OpenRouter key exists
  and an id is unpriced, at most every 5 minutes (the list itself is cached for an hour). The
  report names source and day (`providerPriceSource`, `providerPriceDate`); `reprice` in
  `token_usage.rs` prices the ledger's unpriced tokens once a price arrives.
- Per sub-agent: `agent_costs` sums each `agent-<id>.jsonl` on its own and keeps the cost by agent
  id (only fully priced files with tokens); `CostService::agent_costs_of` hands it to the sub-agent
  watch, which sends it as `cost` on each sub-agent ([[crew-column]]).
- Not counted: `uncounted` lists the programs (once each, sorted) of running agent sessions that
  are neither Claude Code nor a shell, so the dialog names them instead of showing zero.
- Prices: `model_prices.toml` (built in, with source and date) plus the user's
  `model-prices.toml` next to profiles.toml (same format; same `id` replaces). An id matches
  exactly or with a date (`-20251101`) or option suffix (`[1m]`), never a longer model id. A
  response of an unknown model, or a fast response without `fast_factor`, has no price; its tokens
  count as `unpriced`. The user file is read with `take(256 KiB + 1)` and refused when it holds
  more, so a size checked before and a file that grows in between cannot meet.
- Ledger `cost-ledger.json` in the local data folder: per conversation id and local day the
  tokens, the cost of the priced part and the unpriced tokens. Replaced from the transcript on every
  change (never added), 31 days, at most 2000 conversations, written at most every 30 s and on exit.
  Read with `persist::read_regular_capped` (8 MiB, regular files only, never more than the limit
  plus one byte); a larger or foreign file starts an empty ledger.
- `cost-usage-changed` is a signal without payload (main window only, but any window may listen
  to an event, see [[process-launch-hardening]], and the report carries session titles); the main
  window then reads `cost_report`, and only the answer to the newest read counts.
- `cost_report` returns the `CostReport`: `today`, `sessions`
  (running sessions, whole conversation), `days` (today first, 7 entries, each with its sessions,
  most expensive first, `sessionId: null` once closed), `priceSource`, `priceDate`. An amount has
  `tokens`, `total`, `costUsd` (`null` when nothing has a price) and `partial`.
- Reuse (for example a comparison of sessions): `CostService::session(id)` in the backend,
  `api.costReport()` with `parseCostReport` and `report.sessions.get(id)` in the window
  (`useSessionCost` in `src/useCosts.ts`).

## Window

- Session peek: "Tokens 123k · ~$0.42" (a trailing "+" when part is unpriced; tokens only without
  any price), after the load and context lines the row builder leaves to the peek. Nothing for
  sessions without data. The row builder's "tokens" element stays the context window's tokens;
  the "cost" element (in no template) shows the session's conversation so far as `costText` writes
  it ("~$0.42", "+" when part is unpriced, nothing without a price). A row reads it as text
  (`useSessionCostText`) and only while the element is placed, so a new report re-renders only
  the rows whose text changed.
- Link groups ([[0014-session-links]]): "Edit group" shows "Group's cost today", the sum of the
  members' shares of today (`groupCost`: `days[today].sessions` by session id, so a conversation
  that began yesterday counts from midnight; partial when one member is or has no price).
- Tools menu "Costs …": today per session, the last 7 days as bars, below them the notes: the
  OpenRouter price source and day (when used), the programs not counted, the account line
  "OpenRouter, everything spent with your key (all programs): X credits today (UTC day), Y credits
  in total" (only with a stored key and an answer; `provider_usage`, asked on opening and every
  60 s by `useProviderUsage`, the backend reuses an answer for 5 minutes), and the price source
  and date. The account line says "credits" because one credit being one dollar is
  [UNVERIFIED]; it is a sum for the key, so it counts other programs too.
- Settings, Attention, Resources: daily budget in dollars and, with a budget, "Warn early at"
  (off, 50, 70, 80 or 90 %, default 80). Each level (`early`, `reached`) shows once per local day;
  during quiet hours they wait until they end, and when the cost passed both meanwhile only
  "reached" shows (`budgetWarning`).
- Settings, General: "Cost hint per session in US dollars" (`sessionCostLimit`, default off, an
  ordinary setting in `hangar.settings` rounded to cents like the budget). Why off: the cost is
  only known for Claude Code (and OpenRouter priced models), so any number would be arbitrary and
  silent for the other agents. Once a session's whole conversation so far (`report.sessions`, the
  same number as the row's "cost" element) reaches the limit, its row gets a quiet coin mark
  (`session-cost-limit`, the warning color, a screen reader text) and the peek a line "Cost passed
  your limit of $5.00: now $5.43", right after the exit code. Nothing interrupts the agent or
  blocks input; a session without a price never marks. The limit lives in `useCosts.ts`
  (`setSessionCostLimit`, `useSessionOverCostLimit`, `useSessionCostLimit`) like the resources
  switch, so the sidebar's props stay as they were and a row re-renders only when it crosses the
  limit or its amount changes. A resumed session starts with what its conversation already cost.
- The budget (`dailyBudget`), the early share (`budgetEarlyPercent`, 1 to 99 or null) and the day
  and level the notice last showed (`budgetWarned: { day, level }`) live in the
  protected `main-prefs.json` (`MainPrefs` in `main_store.rs`, main window only), not in
  localStorage: the panel and file viewer windows share the origin and could otherwise set the
  budget out of reach or mark today as warned. The backend refuses a budget that is not finite,
  below one cent (`MIN_BUDGET_USD`, so the window never rounds a stored budget to zero) or above
  `MAX_BUDGET_USD` (100,000), and a day that is not strictly `YYYY-MM-DD` (month 01 to 12, day 01
  to 31); the window rounds to cents before it checks, so it never sends a zero. Files written before these fields existed load with both unset and the early share at 80. A file from
  before the early warning keeps the day alone under `budgetWarnedDay`; the backend reads it as
  that day at the level `reached` (the only level then) and writes `budgetWarned` from then on. An older value in
  localStorage (`dailyBudget` in `hangar.settings`, `hangar.costs.warnedDay`) is taken over once
  with the other preferences, only while the backend has none stored, and then removed.

## Handover

- Session menu, Collaboration > "Hand over to …" for agent sessions (not shells, not updates), and only while
  another installed agent can take over; otherwise the entry is hidden. The dialog lists the
  other installed agents; "Request summary" (running and not working) pastes a summary request
  with Enter into the old session.
- Picking an agent starts it in the old session's folder. A team session keeps its worktree; the
  new session is a team session where its program can be one, private in the same worktree
  otherwise, so closing either never removes the worktree under the other.
- Hangar waits until the new agent turned on bracketed paste and its output paused for 1 s (at
  most 30 s), then pastes without Enter (`pasteIntoSession`, which asks first when the text would
  run lines). After the 30 s bracketed paste alone is enough (an agent that keeps drawing a
  spinner). Without bracketed paste the text is never pasted, because every line break would
  submit a line and the text carries foreign content (note excerpts, git file names): a notice
  says the agent was not ready and offers "Copy" (`waitUntilReady` answers `ready`, `gone` or
  `notReady`).
- The text (`src/handover.ts`): introduction with program and folder, the last request (at most
  1500 characters, quoted; the old terminal tracks the user's submitted lines in agent sessions,
  `SessionTerminal.lastRequest`, skipping slash commands and one-character answers; the terminal's
  one prompt line tracker feeds this `SubmittedLines` record, the timeline's `StepPrompt` and the
  last prompt bar above the terminal, each with its own rules), the changed files from `git_diff` by session id (at most
  40, then a count; a name with a control, separator or bidi character, a quote or a backslash
  in git's C quoting, `visiblePath`), the
  project notes (at most 5 titles with excerpts of 160 characters), and the instruction to
  summarize first. At most 8000 characters: excerpts go first, then file lines.

> [!question] Unverified
> The old agent's summary is not copied into the handover; it stays in the old session.
