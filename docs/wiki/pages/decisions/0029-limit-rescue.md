---
title: "ADR 0029: Limit rescue and a start at the limit reset"
type: decision
status: accepted
superseded_by:
tags: [claude-code, status-line, limits, handover, queue, workspace]
sources: []
created: 2026-11-29
updated: 2026-11-29
---

# ADR 0029: Limit rescue and a start at the limit reset

## Context
Claude Code passes its usage limits to the status line command: `rate_limits.five_hour` and
`rate_limits.seven_day`, each with `used_percentage` and `resets_at` (Unix seconds). Hangar's
renderer (`hangar status-line claude`, [[0023-hangar-status-line]]) already reads them
(`status_line.rs` `Facts::five_hour`, `seven_day`), but only inside the renderer's own short
process: the app itself never saw them. When a limit is reached, the session stops for hours,
while another installed agent could go on in the same folder (the handover, `handover.ts`), and
the person has to come back at the reset time to type the next instruction.

> [!question] Unverified
> The fields follow the status line docs (https://code.claude.com/docs/en/statusline, read
> 2026-11-27 for ADR 0023): present only for a Claude subscription, after the session's first
> response. What Claude Code's screen shows once a limit is reached (a plain line or a choice) was
> not looked at in a live session; the question guard covers a choice (see Decision 5).

## Options
1. **Read Claude Code's own files for the limits.** The transcript carries no limit numbers; the
   rate limit headers never reach a file. Not possible.
2. **The renderer hands the numbers to the app** (chosen). It runs on every event and every 30 s
   with the numbers on stdin and already writes a per-session cache file into Hangar's
   `status-line` folder (`HANGAR_STATUS_DIR`). A second small file per session carries the limits;
   the app reads it.
3. **A setting for the warning share.** One more control for a number almost nobody changes;
   fixed instead (Decision 3).
4. **A timer apart from the queue for the start at the reset.** Two ways to send a prepared
   message, two markers on the row, two persistence fields. The queued message already holds one
   text per session, its sending path (variables, bracketed paste, the question guard) and its
   place in the workspace; a start time on the same entry is all that is new.

## Decision
1. **Hand over through a file.** `limit_usage.rs`: the renderer writes
   `<status-line folder>/<conversation id>.limits.json` (`{fiveHour, sevenDay}`, each
   `{used, resetsAt}`) for Claude Code when the input has a limit and the content changed; the
   name is the conversation id only when it is a UUID (Hangar starts Claude Code with
   `--session-id`). The app's command `session_limits` reads that file (at most 4 KiB, numbers
   only, checked for range) for each Claude Code session it follows (`context_targets`). The
   window asks every 30 s, the renderer's own refresh. The cache prune of ADR 0023 removes files
   untouched for 24 hours; the next rendering writes it again. Without the status line setting
   there is no file and no notice.
2. **Explicit state.** `limitRescue.ts` `limitState(limits, now)`:
   `clear | high | reached`, with the window (`fiveHour`, `sevenDay`) and its reset. A window whose
   reset lies in the past counts as reset (clear). Reached (100 %) wins over high; of two reached
   windows the later reset counts, as only that one lets the session work again.
3. **Fixed share of 90 %.** At 90 % of a 5 hour window a larger task no longer fits, and earlier
   would warn on most busy afternoons. Not a setting: fewer controls, and the status line itself
   shows the exact share all the time.
4. **The notice.** A slim bar above the terminal of a running Claude Code session (beside
   Hangar's own bar slot, `LimitNotice.tsx`), quiet like the Hangar bar: "5-hour limit at 92 %,
   resets at 18:00" with "Hand over to <program>" and, once reached, "Start at reset". It is
   offered only with an action: the handover only when another installed agent of another program
   exists (`rescueTarget`: a target whose command differs, since a second Claude Code profile
   shares the limit); the start only with a known reset. The button opens the existing handover
   dialog with that program focused and listed first; nothing switches on its own. × hides the
   notice until the state, the window or the reset changes.
5. **Start at reset on the queue.** "Start at reset" opens the queue editor with the start time;
   the entry is a queued message with `startAt` = reset + 2 minutes (the reset is a server time;
   the margin absorbs clock drift and the first seconds after it). A timed entry is never sent by
   "done" (the session that hit the limit just went quiet), and work in between does not change
   it. At `startAt` (`timedDue`): a running session that is not working, has no pending decision
   and shows no question gets it through the queue's sending path; a working one keeps it as an
   armed queued message, one that asks keeps it waiting for the answer, an ended one keeps it
   disarmed. The row shows the queue's clock; the peek and the bar say "Starts at 18:02", and the
   bar's Cancel discards it. A timer in the window sleeps until the earliest start, at most one
   minute at a time, so a changed clock is caught up within a minute. A start found more than
   10 minutes late (`TIMED_LATE_MS`: the machine slept or Hangar hung through it) turns the entry
   into an ordinary disarmed queued message, as after a restart, so nothing goes out on its own
   long after the reset.
6. **Across a restart.** The workspace keeps the start time next to the text
   (`SavedSession.queuedStartAt`, epoch milliseconds, only with a `queuedMessage`, left out when
   there is none). On restore a start still ahead stays timed; one that passed while Hangar was
   closed becomes an ordinary restored (disarmed) queued message, so nothing goes out on its own
   hours later.

## Consequences
- Only Claude Code sessions with Hangar's status line get the notice; Codex CLI shows its limits
  in its own items, which give Hangar no numbers, and other programs report none.
- The limits are per account, so every Claude Code session of that account reaches the notice at
  the same time; each row decides for itself.
- A workspace with a timed message does not read in Hangar 0.17 or older (`deny_unknown_fields`),
  like one with a start model ([[0022-models-and-local-llm-servers]]); one without it does.
- Open: Claude Code's screen at the limit in a live session; whether its choice there needs a
  key before input is taken.

## Evidence
- Docs as under Context.
- Tests: `src-tauri/src/limit_usage.rs` (writing only on change, names, bounds, ranges,
  snapshot), `src-tauri/src/status_line.rs` (the renderer writes the file),
  `src-tauri/src/persist.rs` (`queuedStartAt` round trip and checks), `src/limitRescue.test.ts`
  (states, thresholds, resets in the past, target choice, time labels; clock passed in),
  `src/messageQueue.test.ts` (timed entries), `src/workspace.test.ts`,
  `src/LimitNotice.test.tsx` (notice, handover, start, cancel), `src/HandoverDialog.test.tsx`.
