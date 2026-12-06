---
title: "ADR 0042: Daily use with many sessions"
type: decision
status: accepted
superseded_by:
tags: [sidebar, sessions, attention, pin, calm-mode, shortcuts, workspace]
sources: []
created: 2026-12-05
updated: 2026-12-06
---

# ADR 0042: Daily use with many sessions

## Context
The owner runs many sessions at once and asked for four things: a short sentence on each row that
changed while the window was away, one button that visits the sessions waiting for an answer,
pinned and colored sessions, and a calm mode that leaves only the terminal and the session list.
Each builds on what exists: the attention states and chips, the wait hint (`waitHint.ts`), the
claims (`claims.ts`), the recap, the peek and the session marker (`marker.ts`, color and emoji).

## Options
Where `pinned` and the marker `icon` are stored. Every Hangar up to 0.20 reads `workspace.json`
with `deny_unknown_fields`; a file it cannot read makes it start with no sessions, and its next
save overwrites the file (and the git snapshots of the vanished sessions are cleaned up).

| Option | For | Against |
| --- | --- | --- |
| Two new fields in `workspace.json` | one file, simplest | any pin or icon locks every older Hangar out of the file and costs the person all sessions on a downgrade |
| Companion file `session-marks.json` (chosen) | `workspace.json` keeps exactly the old schema, an older Hangar never sees the new data, a broken companion costs only the marks | a second file, written first and read together with the first |
| Accept the risk and say so | no code | silent data loss for a downgrade, not acceptable |

For the recently opened list (`recently-closed.json`, `ClosedSession`) the same reasoning gives a
smaller risk: the file has the same strictness, but an older Hangar then ignores only that list
(at most ten entries, never a session), so the field is added there.

## Decision

### While you were away (`awaySummary.ts`)
- "Away" is the window not watched (hidden or without keyboard focus, as `attention.ts` counts
  it). A locked screen takes the focus from the window, so it counts without an event of its own.
- Threshold: 10 minutes (`AWAY_AFTER_MS`). Shorter looks at a browser or a chat say nothing; ten
  minutes is also the wait hint's default for "long".
- At leaving, each session's phase (from its chip), its changed paths (claims) and the start of its
  working phase are kept in memory. At return the rows that differ get one sentence, parts joined
  by " · ": "Done · Files changed: 3 · Waiting for you", "Working for 12 min", "Needs your answer".
  Files counted are paths that came into the claims since leaving; committed files drop out.
- The sentence is state of the window, not stored. It goes when the session is on screen, and a
  session on screen at return gets none. No setting: it is one muted line, only after a long absence.
- The daily work log (`work_log.rs`) is not read. It records finished phases per day for the
  review; the live state already says the same for the minutes in question and needs no backend call.

### Waiting sessions (`waitingTour.ts`)
- "Waiting" is what the wait hint counts: the attention state with the gate's and the agent's own
  waits on top, not the sessions on screen, not ended processes (nothing to answer).
- `WaitMonitor.waitingSince()` gives since when each waits. The tour visits them oldest first (ties
  by id) and moves on to the next younger one on every press, wrapping around.
- One slim button above the session list shows the count and the shortcut, only while a session
  waits. The shortcut is the existing Ctrl+Shift+A (`nextWaiting`), now with this order instead
  of the sidebar order; it ignores key repeat so a held key does not run through all sessions.
  `nextWaitingId` (sidebar order) was removed.

### Pinning and color
- `pinned` and `icon` per session are stored in `session-marks.json` beside `workspace.json`
  (`persist.rs`): a map from the normalized session key to `{pinned?, icon?}`. `save_workspace`
  writes it first, then `workspace.json` in exactly the schema of 0.20 (no `pinned`, no `icon`; a
  test reads it with a copy of that schema under `deny_unknown_fields`), and keeps only marks of
  sessions the workspace lists. `load_workspace` merges both and reads the companion leniently: a
  missing or broken file, or a bad entry, costs only the marks. Unknown fields in `workspace.json`
  are tolerated from 0.21.0 on, so a later version may add some. The command interface to the
  window is unchanged (`pinned` and `icon` stay on the session). The recently opened list gets an
  optional `icon` (`main_store.rs`), left out when there is none.
- Pinned sessions stand at the top of their sidebar group: `groupedOrder` (`sessionGroups.ts`)
  partitions each group stably, so the list, cycling, the rail and moving by keyboard or drag all
  follow. A drag across the border lands the session at the nearest allowed place. A link group's
  members with different pins are split by the pin; the link stays, the box follows the order.
- Menu: "Pin to top" or "Unpin" in the session menu (context menu and row menu) and in the app
  menu for the active session. The row shows a small tilted pin before the title.
- Color and symbol: the session marker already exists (`marker.ts`, "Marker ..." in the context
  menu, a dot before the title, kept per session in the workspace). It is extended, not
  duplicated, as the owner asked for "much more choice there":
  - Palette: twelve hues in rows, each light, medium and vivid (36 colors) plus an own color. The
    eight earlier colors are the medium tones, so every saved color stays valid; `#rrggbb` is still
    what is stored. Tones are checked by test: light at 1.85 : 1 or more on the light panel, vivid
    at 3 : 1 or more on the dark one, medium on both; the dot carries a hairline.
  - Line icons: 84 drawn in the style of `icons.tsx` (`markerIconShapes.ts`, drawn by
    `markerIcons.tsx`), named in the 12 UI languages (`markerIconNames.ts`). The id is stored as
    `icon` in `session-marks.json` and in the recently opened list (`persist.rs`, `main_store.rs`:
    1 to 32 bytes of `a-z`, `0-9`, `-`, read leniently, so a bad value costs only the icon; the
    frontend drops ids it does not know, so marks written by a newer Hangar still load). Shown like
    the emoji, in the marker's color or neutral.
  - Emoji: about 670 in categories (work, technology, nature, animals, food, faces, symbols,
    travel, flags) with English search words (`markerEmojiData.ts`); the free text field stays.
    Only emoji from before 2019 (Emoji 11 and older) are listed, and `markerPicker.test.ts` keeps
    the rule. Country flags are left out on purpose; the flags category holds the chequered,
    triangular, black, white, rainbow and pirate flags.

    > [!question] Unverified
    > Windows 10 1809, the oldest supported version, predates Emoji 12 and draws newer emoji as
    > boxes or as two pictures side by side, and Windows draws country flags as two letters. Both
    > need a look on a Windows 10 1809 machine.
  - The dialog (`MarkerDialog.tsx`): search over names and words, Icons and Emoji tabs, a grid that
    scrolls inside the dialog and moves with the arrow keys, Home and End (one tab stop), names for
    screen readers, and the last picks on top (`markerRecent.ts`, localStorage). Choosing an icon
    replaces the emoji and the other way round; clicking the chosen one releases it.
  - "Recently opened" (`recentlyOpened.ts`, `ClosedSession` in `main_store.rs`) keeps the icon,
    so a session reopened from there gets it back. Not covered: title texts (launcher, window bar)
    can only show the emoji.

### Calm mode (`calm.ts`)
- Setting `calmMode` (Settings > General, app menu, Ctrl+Shift+Q), remembered like the other
  switches. Nothing else is turned off: leaving calm mode brings everything back.
- Left out: every row element but title, state, program and signs (numbers, folder, branch, recap,
  test light), the system bar, the bar above the terminal, the crew column, sub-agent figures
  (the program's badge stands in), the docked minimap, and every CSS animation and transition
  (`:root[data-calm]`). The peek on hover still shows its details; it is asked for.
- Ctrl+Shift+Q follows the shortcut rules: Ctrl+Q alone is XON in a terminal and stays with it.

## Consequences
- `workspace.json` stays readable for every Hangar up to 0.20. A downgrade loses the pins and icons
  (the companion file is ignored) and, once, the "Recently opened" list when an entry carries an
  icon (at most ten entries, never a session); newer versions keep both.
- Two files are written per save; a crash between them leaves marks of keys the workspace may not
  list, which loading drops. When the companion cannot be written, `workspace.json` is written
  anyway and the save reports the error, so the window tries again: the marks are never worth the
  sessions.
- The away sentence is lost with a restart; it is meant for the minutes after returning.
- Pins and colors make two sessions' places depend on the person's choice; a new session starts
  below the pinned ones of its group.

## Evidence
Unit tests: `awaySummary.test.ts`, `waitingTour.test.ts`, `calm.test.ts`, the pin cases in
`sessions.test.ts`, `sessionGroups.test.ts`, `workspace.test.ts`, `sessionMenu.test.ts`,
`SessionRow.test.tsx`, `shortcuts.test.ts`, `recentlyOpened.test.ts`. `persist.rs`: the written
`workspace.json` deserializes with a copy of the 0.20 structures under `deny_unknown_fields`, pins and
icons round trip through the companion file, a missing or broken companion loads the sessions
unmarked, a companion that cannot be written still leaves `workspace.json` saved, a bad mark
costs only itself, orphan marks fall away, an old workspace plus a companion
file brings the marks back, unknown fields are tolerated; `main_store.rs`: the icon of a recent
session round trips and a bad one costs only itself.
