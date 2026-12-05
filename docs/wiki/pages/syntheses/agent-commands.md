---
title: Agent commands and compacting from the context meter
type: synthesis
tags: [agents, slash-commands, session-menu, quick-access, context-meter, profiles]
sources: ["[[agent-commands-measurement]]", "[[agent-commands-extended-measurement]]"]
created: 2026-11-14
updated: 2026-12-05
---

# Agent commands and compacting from the context meter

Hangar can type a program's common slash commands into a running session: from the session menu
("Commands …"), from quick access, and, for the compact command, from a button in the session
row's actions. The commands are data, not code.

## Where the commands come from

- `agent_commands` per `[[agent]]` in `src-tauri/src/agent_catalog.toml`, only commands found in the
  installed program or its docs ([[agent-commands-measurement]]). The key is not `commands`: the
  catalog already uses that for the program names.
- `agent_commands` per `[[profile]]` in `profiles.toml`. A profile with a catalog id that starts
  the catalog's program inherits the catalog's commands and adds its own after them; an own
  command with the same text replaces the catalog's in place (relabel it, drop its confirmation).
  A profile for another program has only its own. Same inheritance rule as `capabilities`
  ([[catalog]]).
- One entry: `{ label_key = "compact", text = "/compact", submit = true, confirm = false }`.
  Exactly one of `label_key` (translated by Hangar: `compact`, `clear`, `new`, `model`, `usage`,
  `context`, `status`, `stats`, `effort`, `plan`, `rewind`, `resume`, `init`, `memory`, `mcp`,
  `review`, `diff`, `permissions`) or `label` (own text, 1 to 40 characters). `text`: one line, 1 to
  200 characters, no leading space (it would turn `/clear` into a plain prompt), each text once
  per program. `submit` (default true): Enter follows. `confirm` (default false): a dialog asks
  first; only for the label keys `clear` and `new` it also says that the context starts empty.
- Checked by `agent_commands::check` when loading (`src-tauri/src/agent_commands.rs`). A broken
  entry fails the file like any other field: the catalog test fails, `profiles.toml` shows the
  reload notice with the profile and the reason, and the previous profiles stay in use.
- The frontend gets the merged list as `agentCommands` on each `Profile` (`list_profiles`); no
  new command or capability.

## Built-in lists

| Program | Commands (label key) | Evidence |
| ------- | -------------------- | -------- |
| Claude Code 2.1.337 | `/compact`, `/context`, `/usage`, `/model`, `/effort`, `/plan`, `/diff`, `/memory`, `/mcp`, `/rewind`, `/resume`, `/clear` (confirm) | command table in the binary ([[agent-commands-extended-measurement]]) |
| Codex CLI 0.174.0 | `/compact`, `/status`, `/model`, `/plan`, `/diff`, `/review`, `/permissions`, `/mcp`, `/init`, `/resume`, `/new` (confirm) | popup descriptions and help text in the binary ([[agent-commands-extended-measurement]]) |
| Gemini CLI | `/compress` (compact), `/stats` (stats), `/model` (model), `/clear` (clear, confirm) | vendor command reference only |

`/clear` and `/new` start over with an empty context at once, so they ask first. `/resume` and
`/rewind` do not: each opens the program's own chooser, which Esc leaves without a change, so a
second question in Hangar would only add a click. Claude Code keeps the
previous session on disk and Codex in its history ([[agent-commands-measurement]]); the dialog
does not promise that, because Gemini's reference does not say so.

## Choosing the commands

- Order: what a running session needs most comes first (compact, context, usage, model), then
  settings and views, and last the commands that replace the conversation (`resume`, `clear`,
  `new`), so a stray click on a top entry never discards anything. Quick access keeps the same
  order.
- At most 12 per program (`agent_catalog.rs` test): with 12 entries and the caption the menu is
  381 px high (measured in Chromium with `src/styles.css`), and the smallest window is 420 px
  high. Commands a profile adds can make it longer; then the menu scrolls inside the window
  (`.command-menu` in `src/styles.css`). No groups or separators: a flat list of 12 short rows is quicker than
  headings, and the order already groups it.
- Only commands that run without an argument. `/effort`, `/resume` and `/rewind` open a chooser
  in the terminal; `/add-dir <path>` and Codex `/mention` need input and are left out.
- Left out of Claude Code on purpose: `/exit`, `/logout`, `/login`, `/vim`, `/terminal-setup`,
  `/theme`, `/config` (reconfigure without helping a running task), and `/permissions`, `/init`,
  `/status`, `/export`, `/hooks`, `/doctor`, `/release-notes`, `/help` (rarely needed in the
  middle of a task, and the program's own `/help` lists them). `/review` and `/security-review`
  do not exist as commands in 2.1.337, `/todos` neither, `/agents` is removed.
- Left out of Codex: `/mention`, `/fork`, `/rename`, `/clear` (it clears the screen and starts a
  chat, like `/new`), `/logout`, `/quit`, `/exit` and the debug entries.

## Sending

Exactly like "Send to several" (`src/broadcast.ts` `sendToTargets`): the text as a bracketed
paste, and after the paste reached the backend and 80 ms passed, Enter as a separate write, so a
TUI does not take the Enter as part of the paste. `submit = false` sends the paste only. The
session that got the command becomes the active one, so its answer is in view.

## Where they show (only what works)

- Session menu: "Commands …" only for a running session (not starting, ended or an update
  session) whose program has commands; otherwise the entry is left out. It opens a second menu
  at the same place: the session's name as a caption, one entry per command with its text.
- Quick access: one entry per command of the active session in "Commands", label plus
  "text · session", found by label, text, program name and the word "command".
- Compact button: in the row's actions strip (`.session-actions`, shown on hover and keyboard
  focus), not in the facts line, so it takes no column of the row. Shown when the context meter
  reaches its warning share (`HIGH_SHARE`, 80 %), the program has a `compact` command, and the
  agent is not busy (`commandBusy`: working, or waiting after a bell or for a gate decision). A
  second click on the same row within 3 s sends nothing (`compactRepeated`), since the button
  only hides once the agent's answer marks it as working. Icon in the meter's warning color, accessible name "Kontext
  komprimieren", tooltip with the text.

## Decision: hidden while the agent is busy

The button is hidden, not disabled, while the agent is busy. Busy covers a bell and a pending gate
decision as well as a running turn: both usually mean a question on screen, and the Enter after
the paste would answer it (for example approve a tool) instead of sending the command. Reasons: the project offers only what
works right now; a disabled button cannot take keyboard focus, so its reason in a tooltip would
not reach keyboard users; and the strip shows only on hover, where a greyed button would add noise
for a few seconds at a time. The click handler checks the state once more and sends nothing when
the agent started in between. Menu and quick access send while the agent merely works, since the
person picked the command deliberately; after a bell or during a gate decision
(`awaitsAnswer`) they offer no commands until the person has looked at the session, and an open
commands submenu or question closes. Mid-turn behavior, from binary strings only (no session run,
[[agent-commands-measurement]]): Claude Code 2.1.325 queues slash commands typed while it works;
Codex CLI 0.169.0 has the text "'/…' is disabled while a task is in progress." and refuses such
commands during a turn.

## Decision: no command into a question on screen

Permission dialogs of Claude Code and Codex ring no bell in Hangar's terminal
([[agent-prompt-shapes]]), so `awaitsAnswer` alone misses them. Commands therefore use the queued
message's screen check as well (`asksQuestion` in `agentCommands.ts`, built on `looksLikeQuestion`
in `promptGuard.ts`): the session menu leaves out "Commands" and quick access lists no commands
while the newest screen lines show a question or a choice list, and every send checks again
(`withholdCommand` in `App.tsx`). The row's compact button cannot watch the screen, since the
screen is read only where a command is offered or sent, never on every render; a click on it into
a question sends nothing and a notice says to answer the question first. A false match only
withholds a command, which is the safe direction. An Enter sent into such a prompt is not
measured.
