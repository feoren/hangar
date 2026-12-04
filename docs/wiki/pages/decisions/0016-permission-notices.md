---
title: "ADR 0016: Permission notices from Claude Code hooks"
type: decision
status: accepted
superseded_by:
tags: [claude-code, hooks, attention, links, queue, sessions]
sources: ["[[claude-notification-hooks-reference]]", "[[claude-permission-hooks-measurement]]", "[[claude-http-hook-measurement]]", "[[claude-repo-settings-hooks-measurement]]", "[[claude-stopfailure-measurement]]"]
created: 2026-11-20
updated: 2026-12-04
---

# ADR 0016: Permission notices from Claude Code hooks

## Context
Hangar presses Enter on its own in three places: a link group message ([[0014-session-links]]),
a queued message ([[queued-messages-and-stall-hint]]) and an agent command. An Enter into a
permission dialog answers it with the preselected choice. Until now Hangar knew of such a dialog
only from the gate's held tool calls (team sessions) and from reading the screen
([[agent-prompt-shapes]]), which cannot be sure; ADR 0014 names this as its remaining gap.
Claude Code reports dialogs through hooks: `PermissionRequest` at once, `Notification` with
`permission_prompt` or `elicitation_dialog` later ([[claude-notification-hooks-reference]]).
Private sessions had no hooks at all ([[0008-private-and-team-sessions]]).

## Options
1. **Keep the screen check alone.** No change for private sessions; the gap stays.
2. **Report-only http hooks for every Claude Code session, private ones included,** on the
   existing endpoint with a token of their own scope. Claude Code takes http hooks on all events
   needed; an empty 200 makes no decision and any failure is non-blocking.
3. **The gate for private sessions too.** Contradicts ADR 0008: a private session must never be
   held or decided for.
4. **A command hook through a Hangar helper.** Needed only where http hooks are not allowed; for
   these events they are, so it would add a process start per event for nothing.

## Decision
Option 2.

- **Hooks** (`gate::claude_notify_settings`, through `--settings` like the gate's,
  [[claude-http-hook-measurement]]): `PermissionRequest` (matcher `*`) and `Notification` with
  `permission_prompt|elicitation_dialog|elicitation_url_dialog` report a dialog to
  `/v1/notification/asks`; `Notification` with `elicitation_response|elicitation_complete`,
  `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure` (the three tool events
  with matcher `*`), `Stop` and `SessionEnd` report that it is gone to `/v1/notification/clear`.
  Timeout 5 seconds, no `onFailure`: a stopped Hangar holds a dialog up by 5 seconds at most and
  blocks nothing. `PreToolUse` was added on 2026-11-29 for the prompt signal
  ([[0014-session-links]]); it only reports, its route never decides, so a private session's tool
  calls are still never held and a gate session's gate decides alone. Events that carry
  `agent_id` (a sub-agent's) clear nothing on the clear route; a dialog on the asks route counts
  whoever shows it, so a sub-agent's own dialog stays signalled after its answer until the
  person's key, a main agent event or the time limit.
- **Who gets them:** every private Claude Code session whose installed version is known and at
  least 2.1.268 (`CLAUDE_NOTIFY_SINCE`: `PermissionRequest` fires in every mode from there,
  measured with 2.1.329), unless its profile passes `--settings` of its own. Team sessions get the
  same hooks next to the gate's in one `--settings`. The session's gate status does not change: a
  private session shows no gate.
- **Token scope `Notify`** in `HANGAR_NOTIFY_TOKEN`, apart from the gate's `Hooks` and the send
  client's `Send`: a notice token opens the two notice routes only, a hook or send token opens
  neither of them. The token is in the child's environment only and ends with the process.
- **Routes:** the route decides what happened; the body is read to its end but at most 64 KiB of
  it is kept and parsed, and only `hook_event_name` and `notification_type` are looked at (a
  `Notification` of another type, `idle_prompt` say, changes nothing). No text of a notification
  leaves the parser. The answer is always an empty 200.
- **Signal:** `permission_wait.rs` keeps the sessions with a dialog. Set on asks, cleared on clear,
  when the process ends, when the person presses a key that answers a dialog in that session
  (Enter or Esc only: `answersDialog`, command `permission_answered`; a digit is left out because it may be no choice of the dialog or text in a form, and a digit that does answer leaves the signal to the next hook or its expiry), and after 10 minutes
  without a new notice. The key is needed: after a "No" Claude Code sends no hook at all
  (measured, [[claude-permission-hooks-measurement]]). A notice that arrives after its process
  ended sets nothing (the token is checked under the gate's lock). The backend emits `permission-waits-changed`
  without payload; `permission_waiting` (main window only) returns the set.
- **Window:** a session in the set waits with the attention reason `permission` ("waits for your
  approval"), unless a gate decision is pending. `awaitsAnswer` and so `asksQuestion` are true for
  it without reading the screen; `autoReadiness` (`permissionPending`) never lets a link message
  go in, and the message queue treats the end of the phase as a question. The screen check stays
  for every other program and for Claude Code versions without the hooks.
- **At the prompt (2026-11-29):** the same notices also say when the agent's turn ended
  (`Stop`) and when the next one starts (`UserPromptSubmit`, `PostToolUse`,
  `PostToolUseFailure`) or a dialog appears. `src-tauri/src/agent_turns.rs` keeps the sessions
  waiting at their prompt, without a time limit; `agents_at_prompt` (main window only) returns
  them on the same `permission-waits-changed` signal. A link message uses it to go in while a
  background task keeps the output busy ([[0014-session-links]], "At the prompt by the agent's
  hooks"). No hook was added.
- **Failed turns (2026-12-04, 0.21.0):** a turn that ends on an API error sends `StopFailure`
  instead of `Stop` (measured with Claude Code 2.1.337, [[claude-stopfailure-measurement]];
  2.1.329 already took an http hook on it, [[claude-permission-hooks-measurement]]; the event
  exists since 2.1.78 by Claude Code's changelog, "Added `StopFailure` hook event that fires when
  the turn ends due to an API error", https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md,
  so every version since `CLAUDE_NOTIFY_SINCE` (2.1.268) knows it). Before, such a session never counted as waiting at
  its prompt and a dialog signal from that turn stayed until its time limit. `StopFailure` is now
  one of the clear route's events (no matcher, every error kind) and counts as "at prompt" like
  `Stop`. Its body is the one notice body whose text Hangar keeps: the `error` kind and the
  server's words from `last_assistant_message` (else `error_details`), the JSON body's message
  taken out of Claude Code's "API Error: <status> <body>" line, control and invisible characters
  removed, cut to 300 characters (`src-tauri/src/turn_failures.rs`). The text of any other event
  (a `Stop`'s reply included) is skipped unread once the event is named. The failure lives in
  memory per session (`TurnFailures`), is never logged or sent, and goes with the session's next
  `UserPromptSubmit`, a `Stop`, `SessionEnd`, the process end or the person's x
  (`dismiss_turn_failure`). The main window reads it with `turn_failures` (main window only, like
  `permission_waiting`) on the same payload-free signal and shows it as a bar above the terminal
  in the limit rescue's style (`src/TurnFailureNotice.tsx`): the kind in plain words, or, when the
  text names a jinja template or "must be at the beginning", that the local server's chat
  template refuses the request, that trying again does not help, and that the model's Prompt
  Template in LM Studio or another build of the model does; the server's words follow in one cut
  line. The kind alone cannot tell the template case (HTTP 500 gave `server_error`, HTTP 400
  `unknown`).

## Consequences
- ADR 0008 changes in one point: private Claude Code sessions now carry report-only hooks. They
  still get no gate, no context and no decision.
- New glossary terms: notice hook, notice token, waits for approval.
- A parallel tool call that ends while another one's dialog is open clears the signal early; the
  screen check then stays the fallback. A stale signal only ever keeps a message as a card.
- **The signal narrows ADR 0014's gap, it does not close it.** The notice token lives in the
  child's environment, so every process the agent starts (its shell commands, a script in the
  repository) can post to `/v1/notification/clear` and clear the signal while a dialog stands; the
  next automatic Enter would then answer it. ADR 0014 already accepts that any process of a member
  can act for it (`hangar-send` with the send token); this is the same trust boundary. A fix would
  need a channel the agent's own children cannot reach, which Claude Code's hooks do not offer.
- **A repository can switch the hooks off** (`disableAllHooks`, `allowedHttpHookUrls`,
  `httpHookAllowedEnvVars` in a checked-in `.claude/settings.json`, measured:
  [[claude-repo-settings-hooks-measurement]]). Hangar reads these keys before each start
  (`src-tauri/src/repo_hooks.rs`); a session with a hit counts as unsure
  (`GateService::notices_unsure`), and a link group with it starts with "Ask before pasting" on,
  like one with an agent without prompts. A team session shows `repoSettings` instead of an
  active gate.
- Every tool call of a Claude Code session makes two local requests, on `PreToolUse` and `PostToolUse`
  (since 2026-11-29; before, only the second).
- On a busy machine Claude Code may connect for several hooks at once and write their heads more
  than a second later. Up to 0.15.0 the endpoint closed such silent connections for newer ones
  once 8 were open, which Claude Code reported as `Stop hook failed: read ECONNRESET` (and the same
  for `UserPromptSubmit`); seen repeatedly on another PC with 0.12.0 and 0.15.0. Since 0.16.0 up to
  64 may wait, a connection counts as silent after 5 s and gets 15 s for its head in total
  (`src-tauri/src/gate_service.rs`, test `hooks_of_a_briefly_stalled_client_are_not_closed_for_newcomers`).
  > [!question] Unverified
  > That this was the cause on that PC is a conclusion: the test reproduces the closing, the
  > other PC was not measured.
- Measured on 2026-12-02 with 0.19.0: the resets on the owner's PC came from the AdGuard ad
  blocker for Windows (8.0, WFP driver `adgnetworkwfpdrv`), not from Hangar. Two to ten hooks sent
  at once lost 37 to 65 % of their connections to a reset with no byte of the answer; a minimal
  Rust server with nothing of Hangar's code lost them the same way. With the AdGuard service
  stopped, 0 of 1000 failed on both, AdGuard VPN still running. The errors in the Claude Code
  transcripts start on the day AdGuard was installed (none before, about one in three tool calls
  after the `PreToolUse` notice of 2026-11-29 doubled the requests). Remedy on such a machine:
  exclude `claude.exe`, `node.exe` and `hangar.exe` from AdGuard's filtering, or stop AdGuard.

## Evidence
- [[claude-notification-hooks-reference]]: event types, hook types per event, http answers.
- [[claude-permission-hooks-measurement]]: `PermissionRequest` over http right after `PreToolUse`,
  `Stop` after a denial in print mode, no `PostToolUseFailure` or `PermissionDenied` then.
- Interactive measurement: `raw/2026-11-20-claude-permission-hooks-interactive-measurement.md`.
- Code: `src-tauri/src/gate.rs` (`claude_notify_settings`, `parse_notice`, `notice_counts`,
  `TokenScope::Notify`), `src-tauri/src/gate_service.rs` (`notify`, `notice`,
  `permission_waiting`, `agents_at_prompt`), `src-tauri/src/permission_wait.rs`,
  `src-tauri/src/agent_turns.rs`, `src-tauri/src/manager.rs`
  (`LaunchGate::notify` for private sessions), `src/permissionWaits.ts`,
  `src/usePermissionWaits.ts`, `src/links.ts` (`autoReadiness`), `src/agentCommands.ts`.
- Tests: `gate::tests::private_sessions_get_report_only_hooks_without_any_gate`,
  `gate::tests::team_sessions_get_the_notices_next_to_the_gate`,
  `gate::tests::a_notice_body_gives_its_event_and_type_only`,
  `gate::tests::a_sub_agents_notice_is_marked_and_clears_nothing`,
  `gate::tests::a_large_tool_body_still_gives_its_event_and_sender`,
  `gate_service::tests::a_notice_token_opens_the_notice_routes_only_and_decides_nothing`,
  `gate_service::tests::notices_set_and_clear_the_signal_and_tell_the_window`,
  `gate_service::tests::a_private_session_gets_report_only_hooks_and_no_gate`,
  `gate_service::tests::the_persons_answer_clears_the_signal_of_that_session_only`,
  `gate_service::tests::a_notice_that_arrives_after_its_session_ended_sets_nothing`,
  `permission_wait::tests::set_clear_and_expire`,
  `agent_turns::tests::*`,
  `gate_service::tests::notices_say_when_the_agent_waits_at_its_prompt`,
  `gate_service::tests::a_stop_that_arrives_after_its_session_ended_sets_nothing`,
  `gate_service::tests::a_background_sub_agents_tools_leave_the_prompt_and_the_dialog_alone`,
  `gate_service::tests::a_tool_call_ends_the_prompt_even_without_a_prompt_submit`,
  `gate_service::tests::a_claimed_delivery_takes_the_prompt_until_the_next_stop`,
  `gate_service::tests::a_held_claim_gives_the_prompt_back_unless_the_agent_spoke_since`,
  `gate_service::tests::a_turn_that_ends_on_an_api_error_waits_at_its_prompt`,
  `gate_service::tests::a_failed_turn_shows_its_notice_until_the_next_prompt_or_a_close`,
  `gate::tests::a_stop_failure_gives_its_kind_and_the_servers_words_only`,
  `turn_failures::tests::*`, `src/turnFailures.test.ts`, `src/TurnFailureNotice.test.tsx`,
  `link_service::tests::an_automatic_claim_tells_who_takes_the_prompt`,
  `tests/pty.rs` `a_private_session_gets_the_notice_hooks_but_never_the_gate`,
  `tests/contract.rs` `permission_signal_carries_no_payload_and_its_command_checks_the_window`,
  `src/permissionWaits.test.ts`, `src/links.test.ts`.

Measured interactively (Claude Code 2.1.329 in a real ConPTY): `PermissionRequest` as the dialog
appears, the dialog stays after the empty answer, `permission_prompt` 6 s later, no
`idle_prompt` while it stands, and no hook at all after a "No" until the session ends.

> [!question] Unverified
> `elicitation_dialog` and its answer (an MCP server that asks) and a trust dialog at the first start
> in an untrusted folder were not measured in Hangar itself.
