---
title: "ADR 0046: Work states in Recently opened"
type: decision
status: accepted
superseded_by:
tags: [sessions, sidebar, links, restore]
sources: ["[[0014-session-links]]", "[[0044-pane-content]]"]
created: 2026-12-09
updated: 2026-12-09
---

# ADR 0046: Work states in Recently opened

## Context
"Recently opened" offered single sessions. The owner wants the tabs, their arrangement and their
links remembered like that and opened again with one click. Parts existed: recently opened
sessions (program, folder, title, marker, model, conversation), workspace templates that start a
set of sessions and link them, remembered link groups, the split view's slots.

## Decision
- **A work state** is one entry of "Recently opened" (`workStates.ts`, `work_states.rs`, file
  `work-states.json`, version 1, main window only like the recent sessions): per session the
  fields of a recent session, in tab order; the snap layout with the session in each pane and the
  focused pane; the link group as member names, lead and "Ask before pasting".
- **Not kept:** scrollback, messages, session ids, environment values, secrets, team and worktree
  sessions and sub-agent definition sessions (they would not come back, as for the recent list),
  sub-agent and second brain panes, splitter positions (the layout keeps its own). One link
  group per entry: the one with most of the sessions.
- **Shown** above the single sessions, at most 3, hidden while all its sessions run. A row shows
  the name (the person's, else its folders), the number of sessions, the age, the program icons
  (a mosaic for several programs) and the link mark.
- **Opening** starts the sessions one after another through the normal start (so program missing,
  folder gone and title numbering behave as before). A session that already runs is used instead
  of a second one: first every step with a conversation id takes the open session that holds
  that conversation, then the other steps take an open session of the same program and folder,
  but never one that holds another known conversation (that is different work). Then the panes
  are set and the agents are linked with the remembered names, lead and toggle (introduction as
  when linking by hand). When the old group still runs in part, the new sessions join it
  (`add_to_link_group`; its lead and "Ask before pasting" stay, a remembered name the group
  already has is dropped, and with no room left in the group the report says the link failed)
  instead of forming a second group; without such a group they form a new one, which needs two
  sessions with the send client. A partial result is one message.
- **Resume:** the stored conversation id is passed on as a restore does; without an id the
  program's last conversation in the folder is resumed only where no other session of the entry
  uses that program and folder, else the session starts fresh (two would resume one). A program
  without resume starts normally. Limit: the choice "last conversation in the folder" is the
  program's, Hangar cannot check it.
- **Remembering:** on its own when a member of a link group is closed (the whole group, before
  it ends; an entry that an existing one holds as a part is not kept, and automatic parts of a new
  one go), and by "Remember work state" in the File menu (every open session, two at least).
  Same sessions (program and folder) give one entry: newer content, old id and name. At most 5
  automatic and 20 of the person's own; a 21st own one is refused with a message. Rename (blank
  gives the folder names back) and remove per row.
- **Safety:** the backend validates on reading and writing (limits, ids, names, layouts, panes,
  link names, one lead); a damaged, oversized, foreign-version or invalid file gives no entries.
  Nothing is linked or started before the person clicks.

## Consequences
- New glossary term: work state. New commands `load_work_states`, `save_work_states`.
- Splits of sessions without a link are not remembered on their own (too noisy); "Remember work
  state" covers them.
- Not verified on a real app run (no instance was started here): [UNVERIFIED] opening with real
  agents, resume per CLI and linking right after the start.
