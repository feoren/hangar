---
title: Crew column
type: synthesis
tags: [agents, claude-code, sub-agents, layout, figures]
sources: [[sub-agent-library]], [[agent-workflow-features]], [[claude-hook-agent-id-measurement]], [[crew-paint-measurement-2026-11-22]], [[figure-motion-measurement-2026-11-22]]
created: 2026-11-16
updated: 2026-12-18
---

# Crew column

While an agent session has sub-agents running, they stand in a column beside that session's
terminal, one below the other, in one of three sizes (setting `crewSize`, see "Sizes, look and
side"): **cards** (the default: a lit portrait of the figure on the left that shows the state,
name, run time, the task and what it does in words on the right, file chips below), **rows** (a
face with a state ring and two short lines) or **figures** (a whole figure on a round stage whose
light ring shows its state, with a speech bubble). No CSS moves a figure; a bundled figure with an idle loop plays it while it is on screen
and the setting allows ([[sub-agent-library]] "Idle loops").
Data comes from the existing sub-agent watch ([[agent-workflow-features]], item 23) and, for
who waits, from the gate's pending decisions (see "Who waits" below).

## Layout

- **Column:** a flex child of the pane next to the terminal (never an overlay), right of it by
  default or left (setting `crewSide`; on the left it comes first in the DOM, so the focus order
  follows the screen). The terminal fits to the remaining width through its existing resize
  observer and the PTY gets the new size as usual. Width per size, not resizable and not
  remembered: figures 156 px (an 88 px high figure, its bubble, stage and name tag) on a floor
  that darkens softly towards the bottom; cards 264 px and rows 232 px on a plain panel.
- **Shown** only when the session supports sub-agents (`SessionInfo.subAgents`), the switch is on
  and at least one sub-agent is running, quiet, or finished at most `RESULT_SHOWN_MS` (60 s) ago
  (see "Finished ones leave"). A quiet one older than `QUIET_SHOWN_MS` (10 min) is not shown: it is
  history, not crew. Sub-agents the user dismissed in the sidebar tree stay hidden here too. With
  nobody left the column is gone and the terminal takes the full width again.
- **Fallback, crew strip:** a pane narrower than `CREW_COLUMN_MIN_PANE` for the chosen size
  (figures 560 px, rows 630 px, cards 670 px, so the terminal keeps about 400 px) gets a strip
  between header and terminal instead: one pill per sub-agent with the face (30 px) in a ring of
  the state color, the name on the first line and the text on the second, a "View" button beside a
  waiting one. Chips wrap, no horizontal scrollbar. At the app's minimum window width (720 px) with
  the sidebar open the pane is narrower than every minimum, so it shows the strip.
- **Switch:** "Hide crew" on the column or strip itself; "Show crew" / "Hide crew" in the session
  menu (below the sub-agents entry) and in quick access for a session that has sub-agents; and
  "Show sub-agents next to the terminal" in Settings (`crewColumn`, default on, one setting for
  all three). Off means no column and no watch for it.
- **Fold:** a button in the column's head (chevron, "Fold crew", `aria-expanded`) turns the column
  into a 40 px bar with a chevron, the number of sub-agents and, while one waits, a warn dot with a
  ring; the whole bar is one button that unfolds it ("Unfold crew, Sub-agents: 2, Waiting for you:
  1"). The state is one flag for all sessions in the layout (`Layout.crewFolded`, default open;
  older layouts read as open), not a setting. "Hide crew" stays and still switches the crew off.
  The strip cannot fold: it is already one line.
- **Split view:** the watch is one per window, so only the active pane shows its crew.
- **Order:** waiting first, then working, quiet, done; within each group the start order, so
  nobody jumps while its state stays (`crewOf`). How many stand there depends on the size
  (`crewLimit`, `CREW_LIMITS`): figures 6 (`MAX_CREW`), cards 8, rows 10, the strip always 6, so
  a crew of 5 to 10 fits without scrolling in the smaller sizes. The rest is a "+N more" line that
  opens the list of all of them.
- **Click** on a card, row or figure opens the sub-agent view with that sub-agent's log (same as
  a row in the tree).
- **Main agent head (cards and rows):** the main agent heads the crew in a quiet line ("Main
  agent" and its state word: working, waiting for you, ready, from the session's attention state,
  `mainAgentState`) above a hairline. The org-chart lines below it are gone since 2026-12-18:
  the data knows no parent of a sub-agent (the transcript gives only `spawnDepth`), so every line
  said the same thing and only added noise. The figures size has no head.

## Sizes, look and side

Settings, Sub-agents, below "Show sub-agents next to the terminal" (only while it is on):
"Size" with the labels Large, Medium and Compact (stored as `figures`, `cards`, `rows` in
`crewSize`, default `cards`; the labels name how big, the values stay, so no migration), "Side"
(left, right; `crewSide`, default right) and "Calm look" (`crewCalm`, default off). Below the
group, "Figures move" is a switch (stored as `figureMotion` `animated` or `still`, unchanged)
whose help line says why figures stand still when reduced motion or power saving holds them.
Stored settings without these keys and unknown values read as the defaults (`parseCrewSize`,
`parseCrewSide`).

- **Cards:** a portrait (`crop="bust"`, 63 by 72 px: head and chest of the figure at about
  160 %, lifted like the face crop for wide figures) in a rounded frame lit from below in the
  state color with a rim of the same color. The state reads at the figure: a corner mark ("!" on
  amber for waiting, a check on green for done), a breathing amber halo for waiting, and a quiet
  one greyed and faded. To its right the name (cut, whole in the tooltip) with the run time, the
  task (`description`) when it differs from the name, and what it does in words in up to two
  lines. Tokens and cost are not on the card: the tooltip has them on its third line
  (`4:12 · ↓ 96.3k · ~$0.42`) and the accessible name names them, so the card stays calm with
  eight. File chips show only while it works or waits.
- **Rows:** a face (26 px) in a ring of the state color, the name above what it does, the run
  time on the right; cost and tokens in the tooltip and the accessible name.
- **Tooltip (all sizes and the strip):** three lines, "name, state word", the task when it
  differs from the name, and run time, tokens and cost; a value the data lacks (no start time, no
  tokens, no cost) is left out, calm mode leaves out the numbers.
- **Cost per sub-agent:** the cost overview ([[costs-and-handover]]) already reads every
  `subagents/agent-<id>.jsonl` of a session and prices it; `agent_costs` in `cost_service.rs`
  sums each file (`SessionTally::files`) and keeps the result by agent id, and the sub-agent watch
  looks it up on each poll (`subagents::with_costs`) and sends it as `cost` in dollars (a number or
  `null`). A sub-agent with a response that has no price, or with no tokens yet, gets no cost
  rather than too small a one. It lags the overview's 5 s poll at most. Older backends send no
  field, which parses as unknown. Calm mode leaves it out with the other numbers.
- **Figures:** as before, see "States, colors, texts".
- **Calm look:** no stage, no light, no ring, no corner mark, no halo and no typing dots; the
  figure stays, and a state dot by the name whose shape
  tells the state as well as its color (filled works, filled with a ring waits, a ring is quiet, a
  small square is done). Calm mode ([[0042-many-sessions-daily-use]]) always uses it and also leaves out figures
  and numbers; the figures size then shows as cards (`crewSizeShown`). Before this change the crew
  was off in calm mode altogether; now it stays, calm.

**Waiting signal.** Only the card or row of a sub-agent that waits for a decision stands out: a
warm tint, an edge in `--warn`, the amber halo and "!" mark on its portrait, its step "I need
your OK" in bold, and a "View" button. View
activates the session and gives the decision card the focus, like Ctrl+Shift+A (`lookAtDecision`
in `App.tsx`); without a card on screen the session's terminal gets the focus.

**File chips (cards).** The watch sends only the newest tool call, so `RecentFiles` (`crew.ts`)
collects the targets of file tools (Read, Write, Edit, MultiEdit, notebook tools) from one
snapshot to the next: at most three, newest first, file name on the chip, whole path in the
tooltip, only in memory, forgotten when the sub-agent leaves. Targets come only with excerpts on.
Where the second brain is offered (`brainOffered`), a chip is a button ("Show crew.ts in the
Second Brain"): it opens the brain at the session's folder and searches the file's path below
that folder (`brainQueryFor` in `brainDock.ts`, the file name for a path outside it), so the
existing search flies to the neuron. `BrainPage` takes the request as `focusPath` with a token,
so the same file asked twice flies there twice (`focusQuery`). Elsewhere the chips stay display
only.

## Finished ones leave

A finished sub-agent shows its **result sentence** for `RESULT_SHOWN_MS` (60 s) after its last
write, then leaves by itself, in the crew and in the sidebar's tree (`isCurrent`,
`currentAgents` in `subAgents.ts`). One that finished longer ago, such as a resumed conversation
after a restart of Hangar, is never shown there; a finished one without a time counts as long
finished. The one open in the sub-agent view stays in the tree. The list of all sub-agents (the
view's list, "+N more") keeps the history. Dismissing by hand still works and stays in memory per
watch key for the session; nothing about finished or dismissed sub-agents is persisted. The app's
count of tree rows (`useSubAgentSummary`) has no clock: it wakes once when the next finished one
leaves (`nextDeparture`).

The result sentence is the first sentence of the sub-agent's last assistant text (`excerpt`, at
most 400 characters, redacted by the backend), without Markdown marks (an underscore inside a
name stays), skipping heading lines unless nothing else is written, cut to 110 characters
(`resultSentence` in `crewText.ts`); without a text (excerpts off) it says "Done".

## States, colors, texts

**Stage.** A round stage seen slightly from above (`.crew-stage`): an elliptical top face with a
faint light from the top and a light edge, a darker side band (a box shadow of the same ellipse,
moved down) and a soft shadow on the floor. The state color is only ever the rim with a soft glow,
never a filled face, so it stays calm with six figures. The figure's feet stand in the middle of
the top face on a contact shadow; bundled figures stand on their file's bottom edge whatever their
width (`tools/figures.py`), so the same overlap fits all of them (`--figure-lift` only concerns the
face crop). Below the stage the sub-agent's name (the user's choice) sits on a small tag in the text
color on the raised panel color, which keeps 4.5:1 in both themes. On screen the ring's color tells
the state, plus a small check in the bubble of a finished one; the state word stays in the tooltip
and the accessible name. Colors change with a short transition (allowed under reduced motion).

**Bubble (figures).** A speech bubble whose tail continues its fill and edge without a seam: the tail is a
square of the same fill with the edge on two sides, turned by 45 degrees (a static transform), so
it covers the bubble's edge where they meet. A downward shadow, a light tint of the state color
(none for quiet, stronger and bold for waiting). A quiet bubble steps back: panel color, plain
border, muted text, no shadow, and the figure at 72 % opacity. Each text is its own element (keyed by the
text); only a text that replaces another fades in over 0.3 s, by opacity alone. The first text and
an unchanged one stand still (all sizes and the strip).

**Typing dots (figures in the full look only).** While a working figure still shows the start
text (no tool yet), the bubble shows three dots that light up in turn instead of "Starting …" (`crewText.ts`, `bubbleTyping`). The
check reads the shown text, not the agent, so dots and a text the throttle still holds back never
disagree. The accessible name keeps the words.

**Waiting** draws a second ring at the stage's edge (in the strip: around the chip) that breathes
between 25 % and full opacity every 1.6 s. **Hover** only tints the card behind the figure; the
figure itself never moves. **Picked** (the figure whose card is open) is a calm raised card with an
accent edge in the column and an accent border in the strip, never a strong accent fill, so it
does not outshout a waiting figure and its muted text keeps 4.5:1.

**Motion and paint.** Every loop animates opacity only (`dots-fade`, `crew-wait-glow`), so the
compositor runs it without repainting. Reduced motion and power saving (`:root.power-saving`)
still all of it: no rising texts, the dots stand at three steps of light (0.4, 0.7, 1)
and the waiting ring stays fully lit. Measured with a test page of the real `CrewColumn` (one
figure per state, both forms): 0 `Paint` events in 3 s in each mode
([[crew-paint-measurement-2026-11-22]]).

| State | When | Token | State word (tooltip, label) | Bubble |
| ----- | ---- | ----- | --------------------------- | ------ |
| working | status `running` | `--accent` | Working | tool and target, e.g. "Reading terminal.ts" |
| waiting | the session has a pending gate decision (reason `gate`, never `bell`) whose hook named this sub-agent (`agent_id`); for a decision that names nobody, the fallback below | `--warn` (amber in both themes), stronger tint and a breathing ring | Waiting for you | "I need your OK" |
| done | status `finished`, hidden after 60 s | `--ok` | Done | its result sentence, else "Done" |
| quiet | status `stale` (no writes for a minute: cancelled, crashed or waiting long) | `--muted` | Quiet | "Quiet for over a minute" |

No failed state: the transcript does not say whether a sub-agent failed or was cancelled, so
nothing is claimed. `stale` stays honest as "quiet". `bell` does not count: Claude Code also
rings it for the main agent's idle notice ([[agent-prompt-shapes]]).

**Who waits.** Claude Code 2.1.330 sends `agent_id` and `agent_type` in the `PreToolUse` input of
a sub-agent's tool call, over command and http hooks, and leaves both out for the main agent;
`agent_id` is the id of the sub-agent's transcript, which the watch uses
([[claude-hook-agent-id-measurement]]). The gate keeps them only in the expected shape (an id of
1 to 64 letters, digits, `_` or `-`; a type of up to 128 such characters plus `.` and `:`; a type
without an id is dropped, since `--agent` sends it for a main agent too) and never refuses a
request over them (`src-tauri/src/gate.rs`, `sub_agent_ref`). The helper `hangar gate-hook`
passes them on from any agent that sends them. Each pending decision lists the sub-agents of the
requests still waiting on it (`PendingDecision.agents`, at most four, one per request); a request
that stops waiting takes its name along. The column marks every named sub-agent as waiting, so
several can wait at once; a name the watch does not know marks nobody (`src/crew.ts`,
`waitingSubAgents`).

**A decision that names nobody** is the main agent's; nothing is guessed. Claude Code sends
`agent_id` on a sub-agent's tool calls since 2.1.69 ([[subagent-transcripts]]), and the column
exists only for Claude Code (`SubAgentKind` has only `Claude`). An earlier version guessed the
sub-agent that wrote last before the decision, which marked a quiet sub-agent as "Waiting for
you" while the main agent was the one asking.

Bubble text from the newest tool call (`crewText.ts`): known tools get a verb with the target
("Reading terminal.ts", "Searching for trackTyped", "Editing SessionLook.tsx"), paths shortened to
the file name, patterns cut at 28 characters on the first line. A shell command (Bash,
PowerShell) is said in words by its purpose (`commandPurpose`): the first line is split at
`&&`, `||`, `|` and `;`, setup words (`cd`, `export`, `echo`) and prefixes (`sudo`, `env`, `npx`,
`VAR=`) are skipped, and the most telling part wins (tests, build, check, install, edit, Git,
fetch, search, read, list). So `cd src-tauri && cargo test 2>&1 | tail` says "Running the
tests", `sed -n 1,9p src/crew.ts` says "Reading crew.ts", `grep -rn test` says "Searching the
project", and any other program says "Running node" by its plain name.
Without a target (excerpts switched off) the verb stands alone ("Reading a file"). Unknown tools:
"Using {tool}" with the tool name cut to 24 characters (MCP names to their last segment). No
tool yet: "Starting …", which the bubble shows as typing dots (see "Typing dots").

## Throttle

A text changes at most once per `BUBBLE_MIN_MS` (2 s) per sub-agent; the newest text wins when
the time is over. A change of state (waiting, done, quiet) shows at once. The column re-renders on
a 500 ms clock, which also carries the linger of finished figures; the clock only runs while the
session has sub-agents.

## Data flow and privacy

- One shared watch store (`useSubAgents.ts`, `subAgentStore.ts`) serves the sidebar tree, the
  sub-agent view and the column; the backend keeps one watch per session, so no second
  subscription exists. `watchedSession` now also returns the active session while the column is
  possible, which keeps the watch running without the tree.
- The watch runs only when the session supports sub-agents and the column is not switched off.
- Excerpts (tool targets) flow while the column is possible and Settings "Show sub-agent text" is
  on; off means no target and no assistant text is read.
- Used: tool name, target, call note (unknown tools only), status, type, start time, tokens, and
  for a finished sub-agent the first sentence of its last assistant text. A working one never
  shows assistant text. Texts and file chips live only in memory and are cut to short lengths;
  the backend already redacts.

## Figures

Whole figure (88 px high, 59 px wide, [[sub-agent-library]] "Whole figure and head") of the sub-agent type (`agentType`) through `runningFigure` with the session's folder, like the
tree: a project definition that overrides a global one gets the neutral figure, but only in
sessions started in that project. Unknown types get a role figure
from the name or the initial. No CSS animates a figure: the old breathing and bobbing of figure
heads (`figure-breathe`, `figure-bob`, `busy`) is removed in the tree, the pane header and the
session look as well. A crew figure does not move on hover either; a test in
`AgentFigure.test.tsx` forbids animation, transition and transform in every rule that styles a
figure. The only motion of a figure is its own idle loop, an animated WebP of the bundled figure
([[sub-agent-library]] "Idle loops"): in the column's whole figures, not in the strip's faces.

The figure button's tooltip (`title`) names the sub-agent in full with its state word
("hangar-social-media-campaign-planner, Working"): the name tag cuts a long name, and the stage
tells the state by color alone.
