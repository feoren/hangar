---
title: "ADR 0044: What a pane of the split view shows"
type: decision
status: accepted
superseded_by:
tags: [split-view, panes, sub-agents, second-brain, layout, webgl, accessibility]
sources: []
created: 2026-12-06
updated: 2026-12-06
---

# ADR 0044: What a pane of the split view shows

## Context
The owner asked to offer the second brain in the split view: one pane with the agent, another
with a sub-agent and, if wanted, one with the second brain, chosen freely per pane, without a new
look; only the content of the chosen pane changes. Until now a pane held a session only, the
sub-agent view laid the panes out its own way ([[agent-workflow-features]]), and the second brain
took the whole body ([[0040-second-brain]]).

## Options
| Option | For | Against |
| --- | --- | --- |
| A pane content per slot (session, sub-agents, brain) beside the session slots (chosen) | the session rules of `split.ts` stay; a view only blocks its pane | the session rules learn about blocked panes |
| Sessions and views in one slot type | one list | every session rule (fill, reconcile, place, swap) changes |
| Sub-agents pane bound to a chosen session | any session's sub-agents beside any other | a second watch; the backend and `useSubAgents.ts` hold one watch at a time |
| Sub-agents pane follows the active session (chosen) | the same watch as the tree and the crew column, the same idea as the sub-agent view | with two sessions on screen it follows the focus |

## Decision
- `src/paneContent.ts` keeps, per snap layout, the pane (zone) of each view: `subAgents` and
  `brain`, each at most once. Stored in the layout as `paneViews` (localStorage, no backend), so the
  choice survives a restart; broken or misfitting entries are dropped on reading.
- At least one pane always stays for the sessions, so the active session keeps a pane and the
  keyboard. A view that would take the last session pane is not offered.
- `split.ts` takes the panes with a view as blocked: no session is put there and none of them gets
  the focus. When the focused pane turns into a view, another visible session becomes active first,
  so the pane's session steps aside instead of pushing another one out.
- The sub-agents pane shows the active session's sub-agents with the existing `SubAgentPane`
  (list and activity log). It shares the one watch with the tree and the crew column; a click in
  the tree picks there instead of opening the sub-agent view. A finished sub-agent stays in its
  log with its state. A session whose program keeps no sub-agent transcripts says so ("{title}
  has no sub-agents"); one whose program has them but lacks them now (a resume without a
  conversation id) keeps "not available right now, again after a restart". The window tells the
  two apart by `subAgents` in the program's `ProfileView` (from `sub_agents` in the catalog),
  chosen by `subAgentNotice` in `src/subAgents.ts`.
- The brain pane is the existing `BrainPage`, framed like a pane at the pane's place; it opens on
  the active session's project. At most one brain shows: the big view puts the panes aside and the
  pane's canvas is not mounted then, and the docked minimap rests ("Shown in a pane right now")
  while the pane shows the brain, so only one WebGL context runs at a time.
- A pane can be far narrower than the body (one of three columns is about 285 by 680 px, 0.42
  wide to high). The camera steps back until the whole brain fits, up to its own limit `FIT_MAX`
  (12, enough down to the narrowest aspect `fitDistance` counts with, 0.3), apart from how far
  the wheel may zoom out (`ZOOM.max`, 4.6); the wheel zooms on from the fitted distance, so the
  first step never jumps closer, and a step out never comes closer either, not even after the pane
  got wider while the camera stood far back (`wheelDistance` in `src/brainCamera.ts`).
- Offered only what works: the brain while the setting is on, WebGL2 is there and a project
  exists; the sub-agents while a session can have any. A stored view that cannot show leaves its
  pane to the sessions until it can again.
- Where to choose: a quiet chevron at the end of every split pane's header (session, sub-agents or
  brain pane alike) opens a menu with the sessions and the views; the empty pane offers the views
  as links; the View menu (and with it quick access) holds "Show sub-agents in a pane", "Show
  Second Brain in a pane" and their "Take ... out of the pane" for the keyboard, since a terminal
  keeps Tab for itself. A session dropped on a view pane takes it; "Send to several" shows
  sessions only.

## Consequences
- No new dependency. One backend change: `ProfileView` gains the read-only `subAgents` flag
  (`src-tauri/src/agent_catalog.rs`), so the notice comes from the catalog instead of a program
  list in the window; older backends send none and get the softer notice.
- The sub-agent view (session menu, View menu, quick access) stays as it was; while a pane shows the
  sub-agents, its switch takes them out of the pane.
- Single view: no pane to give away; the views of the split layouts stay stored for the way back.

## Evidence
- Unit tests: `src/paneContent.test.ts`, `src/split.test.ts` ("panes that show a view"),
  `src/subAgents.test.ts` (`subAgentNotice`), `src/brainShapes.test.ts` (whole shape in view at
  0.35 and 0.5), `src/brainLayout.test.ts` (`FIT_MAX`), `src/brainCamera.test.ts`
  (`wheelDistance`), the catalog test of the view flag,
  `src/layout.test.ts`, `src/PaneContentButton.test.tsx`.
- Layout checked in the README mock (`tools/readme-shots`), dark and light.
