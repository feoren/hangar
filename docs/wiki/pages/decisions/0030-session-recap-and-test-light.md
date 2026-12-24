---
title: "ADR 0030: Session recap (\"Where was I?\") and the test light"
type: decision
status: accepted
superseded_by:
tags: [sidebar, session-row, terminal, output, workspace, secret-guard, tests]
sources: []
created: 2026-11-29
updated: 2026-12-24
---

# ADR 0030: Session recap ("Where was I?") and the test light

## Context
With several agent sessions running, a row says what a session does right now (state, output
rate, context), but not where it stands: what it was last asked to do, whether it waits for an
answer, and whether the tests it ran last passed. After Hangar starts again the question is
sharper: the processes start anew, their scrollback comes back as text, and the row knows
nothing about the work before.

What Hangar already has:
- The user's last prompt worth showing (`src/lastPrompt.ts` `promptWorthShowing`), rebuilt from
  the typed input of agent sessions (`src/typedInput.ts`) for the last prompt bar. The gate's
  `UserPromptSubmit` hook carries the prompt as well, but only for Claude Code and only in the
  backend; the typed input covers every agent CLI.
- Waiting states with a reason (`src/attention.ts`): `bell` (a question), `permission` (a dialog
  the hooks reported, ADR 0016), `gate` (a pending decision); `sessionChip.ts` shows them as
  "asks".
- The output stream reaches the window in chunks of up to 256 KiB, is written to xterm and
  acknowledged once xterm has processed it: that acknowledgement is the backpressure to the
  backend. The window already looks at every chunk for a dev server address
  (`src/devServer.ts`), with a cheap pre-check and a bounded tail.
- The workspace (`workspace.json`, `src-tauri/src/persist.rs`) is built by the window and
  checked strictly by the backend (`deny_unknown_fields`, `validate`).
- The secret guard (ADR 0015) with the same shapes on both sides.

## Options

| Question | Options | Choice |
| --- | --- | --- |
| Where to find test runs | backend reader thread; window, beside the dev server detector | window |
| How to know the runners | code per runner; one table of line patterns | table (`TEST_PATTERNS`) |
| Where the recap lives | React state in `App.tsx`; a small store outside React | store (`recapStore.ts`) |
| How it survives a restart | own file; the session's entry in `workspace.json` | `workspace.json` |
| Where the row shows it | a line of its own; tooltip only; row element on the load's line plus peek | load's line plus peek |

Parsing in the backend would see the bytes before the window, but the result is needed only by
the row and the workspace, which the window builds; the backend would need a new event on the
session channel and a second ANSI and line handling next to xterm's. The window parses each chunk
anyway (dev server), so the test light costs one more pass there, guarded the same way.

## Decision
1. **Test runs in the window** (`src/testRuns.ts`). `SessionTerminal` feeds every output chunk to a
   `TestRunDetector` before writing it to xterm and reports only changes (`onTestRun`). One regular
   expression of all the patterns' fixed anchors decides whether a chunk is looked at at all; most
   chunks hold none and cost one native search. Only then is the text split into drawn lines (a
   newline, or a cursor move to another line: CUP, HVP, CNL, CPL, VPA), and only lines with an
   anchor are stripped of escapes (cursor forward counts as a space) and matched. The unfinished
   last line waits for the next chunk, at most 1 KiB of it. The acknowledgement to the backend is
   unchanged, so backpressure keeps working as before.
2. **Runners as data.** `TEST_PATTERNS` holds one entry per line shape: runner, anchors, the line's
   regular expression, `summary` (the line sums up the run: Vitest, Jest, pytest, nextest) or
   `part` (it adds to the runner's open run: cargo prints one result per test binary, go one line
   per package and failed test) or `start` (the runner begins a new run: cargo's
   ``Finished `test` profile``, Vitest's ` RUN  v5.1.0 ...`, pytest's `=== test session starts
   ===`), and counts read from the line or fixed. A run also ends when the user sends input in
   the session (`TestRunDetector.startRun`, called by `SessionTerminal` for every submitted
   line), which covers go, whose output has no start line. A part more than 60 s after the
   previous one starts a new run as a last fallback only. Errors count as failures, skipped tests are left out,
   a run without a single test is not reported. Recognized: `cargo test`, `cargo nextest`, Vitest,
   Jest, pytest (with and without `-q`), `go test` (with and without `-v`). A run keeps its
   runner, verdict (`passed` or `failed`), failures, passed tests (`null` when the runner does not
   say) and time.
3. **The recap** (`src/sessionRecap.ts`) is an explicit type: `task` (`shown` with its text, or
   `hidden`), `question` (`question`, `permission` or `decision`, and whether it was read back from
   the workspace), `tests`, and `restored` (read back from the workspace, no new task since). A
   prompt worth showing becomes the task, answers an open question, drops the test run of the work
   before and clears `restored`. A message Hangar delivered (its header `[Message from ...`,
   `isDeliveredMessage` in `src/lastPrompt.ts`) is no task of the person's: it changes nothing, and
   one an older version stored is left out when read back. Waiting with `bell`, `permission` or `gate` opens a question; working again or done
   closes one asked in this run. A question read back after a restart stays until the user sends
   a new task: the program that started again works for a moment without having been answered.
4. **Secrets.** The whole prompt is checked by the secret guard before anything of it is kept; one
   that looks like a key is kept only as `hidden` ("Task hidden"). The text is cut to 200 code
   points (never inside a surrogate pair), control characters removed. The backend checks the
   stored text again (`src-tauri/src/session_recap.rs`): same length and control character rules,
   and a task the guard recognizes becomes `hidden` whatever the window sent.
5. **Stored with the session** as `recap` in `workspace.json`, left out when empty, so older files
   read as before and an older Hangar is not affected beyond dropping the field on its next save.
   Read part by part on both sides: a broken part is dropped, the session and the other parts
   stay. A change of any recap saves the workspace after the usual short delay.
6. **On the row** two new elements of the row builder (`src/rowLayout.ts`, revision 4): `tests`,
   the test light, placed once in every layout just before the state like the output rate; it
   takes no room until a run was seen. `recap`: a speech bubble (a bell while a question is open,
   quieter for one from before the restart) and the task cut to the room left; placed once at the
   start of the load's line in the standard row, in every template with a load line and in every
   layout stored before revision 4 that shows the load (a recap the user hid stays hidden,
   templates without a load line stay as they were). It shows only while the session does not
   work (resting, waiting, ended) and, after a restart, until the first new task even while the
   program that started again works (`recapShows` in `SessionRow.tsx`). While the session works
   the line shows the load as before, so the row does not grow for the recap; beside the load it
   takes the room the load leaves, at least 6em, and the load drops the cells that no longer fit.
   Shown again with "+", it goes to the load's line, without one to the first empty line or the
   end of the last one. Rows have no tooltip in Hangar: the peek spells out the question from before the restart,
   the test run with runner and time ("Tests failed: 2 of 42 · cargo test · 29.11., 14:32") and
   the whole task, whether the row shows the elements or not.

## Consequences
- Every session row can say where it stands, also right after a restart, without any setting.
- A red dot carries a number and a green one none, so the light does not rely on color alone.
- Output that only looks like a summary in prose does not count: the patterns need the runners'
  exact shapes ("Tests  1 failed | 4 passed (5)", "test result: ok. 5 passed; ..."). A runner that
  changes its summary line needs a new table entry.
- A full-screen agent CLI that draws the same `part` line twice within one run (no start line and
  no input in between) counts it twice: the failures double, and a red verdict stays red, but a
  passed count can be too high. Accepted, since Claude Code draws a tool result once.
- A summary an agent shows as text (quoting an earlier run, explaining a log) counts as a run:
  in the byte stream it cannot be told from the runner's own output. The exact shapes and the
  stricter prefix for pytest keep this rare; the next real run replaces it.
- A recap that would stand alone on its line (the load turned off or not measured yet, or a line
  the user gave it) shows only after a restart and once the process has ended, where the row
  changes height once. Shown at every pause, it would make the row grow and shrink with every
  response, and the list would jump under the pointer; the peek still says it.
- The test light says how the current task stands, not how some earlier one ended: agents fold up
  tool output, so later runs often go unseen, and results two days old stood on the row (seen
  2026-12-24). A short answer such as "yes, commit" also counts as a task and clears the light.
- The recap is not synced to teammates and not part of the daily review.
- `workspace.json` grows by at most about 3.4 KiB per session (`MAX_RECAP_BYTES`).

## Evidence
- Vitest 5.1.0 summary lines measured in this repository on 2026-11-29 (`pnpm vitest run`):
  ` Test Files  1 failed (1)`, `      Tests  1 failed | 14 passed (15)`; the colored form is in the
  tests (`src/testRuns.test.ts`).
- `cargo test` (libtest) prints `test result: ok. N passed; N failed; N ignored; N measured;
  N filtered out; finished in Xs` per test binary, measured in this repository on 2026-11-29.

> [!question] Unverified
> The Jest (`Tests:       1 failed, 4 passed, 5 total`), pytest (`=== 1 failed, 4 passed in
> 0.12s ===`), `go test` (`--- FAIL: TestX (0.00s)`, `ok  \tpkg\t0.001s`, `FAIL\tpkg [build
> failed]`) and nextest (`Summary [ 0.512s] 10 tests run: 9 passed, 1 failed, 0 skipped`) shapes
> are taken from their usual output, not measured here. That ConPTY draws runs of spaces and tabs
> as cursor forward moves and lines as cursor positions is assumed from its rendering model; the
> detector handles both, but no ConPTY recording was filed.
