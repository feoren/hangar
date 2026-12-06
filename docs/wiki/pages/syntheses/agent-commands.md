---
title: Agent commands and compacting from the context meter
type: synthesis
tags: [agents, slash-commands, session-menu, quick-access, context-meter, profiles]
sources: ["[[agent-commands-measurement]]", "[[agent-commands-extended-measurement]]", "[[claude-code-menu-commands-measurement]]"]
created: 2026-11-14
updated: 2026-12-06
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
  `context`, `status`, `stats`, `plan`, `rewind`, `resume`, `init`, `mcp`, `review`, `diff`,
  `permissions`, `doctor`, `login`, `exit`, and `effort` and `memory`, which no built-in list uses
  since 2026-12-06 but an own `profiles.toml` may still name) or `label` (own text, 1 to 40
  characters). `text`: one line, 1 to
  200 characters, no leading space (it would turn `/clear` into a plain prompt), each text once
  per program. `submit` (default true): Enter follows. `confirm` (default false): a dialog asks
  first; only for the label keys `clear` and `new` it also says that the context starts empty,
  and for `exit` that the session ends with the program.
- Checked by `agent_commands::check` when loading (`src-tauri/src/agent_commands.rs`). A broken
  entry fails the file like any other field: the catalog test fails, `profiles.toml` shows the
  reload notice with the profile and the reason, and the previous profiles stay in use.
- The frontend gets the merged list as `agentCommands` on each `Profile` (`list_profiles`); no
  new command or capability.

## Built-in lists

| Program | Commands (label key) | Evidence |
| ------- | -------------------- | -------- |
| Claude Code 2.1.337 | `/compact`, `/model`, `/doctor`, `/login`, `/context`, `/usage`, `/rewind`, `/resume`, `/exit` (confirm), `/clear` (confirm) | command table in the binary ([[agent-commands-extended-measurement]], [[claude-code-menu-commands-measurement]]); order from the owner's own use counts, see below |
| Codex CLI 0.174.0 | `/compact`, `/status`, `/model`, `/plan`, `/diff`, `/review`, `/permissions`, `/mcp`, `/init`, `/resume`, `/new` (confirm) | popup descriptions and help text in the binary ([[agent-commands-extended-measurement]]) |
| Gemini CLI | `/compress` (compact), `/stats` (stats), `/model` (model), `/clear` (clear, confirm) | vendor command reference only |

`/clear` and `/new` start over with an empty context at once, and `/exit` ends the program, so
they ask first. `/resume` and
`/rewind` do not: each opens the program's own chooser, which Esc leaves without a change, so a
second question in Hangar would only add a click. Claude Code keeps the
previous session on disk and Codex in its history ([[agent-commands-measurement]]); the dialog
does not promise that, because Gemini's reference does not say so.

## Choosing the commands

- Order: what a running session needs most comes first, then settings and views, and last the
  commands that replace or end the conversation (`resume`, `exit`, `clear`, `new`), so a stray
  click on a top entry never discards anything. Quick access keeps the same order. Claude Code's
  list follows the owner's own use, counted in the local Claude Code transcripts since 2026-11-05
  ([[claude-code-menu-commands-measurement]]): `/compact` 57, `/model` 35, `/login` 30, `/doctor`
  11, `/clear` 7, `/exit` 2; never typed: `/context`, `/usage`, `/effort`, `/plan`, `/diff`, `/memory`, `/mcp`,
  `/rewind`, `/resume`. So `/effort`, `/plan`, `/diff`, `/memory` and `/mcp` left the list
  (their label keys stay, so an own `profiles.toml` that names `effort` or `memory` still loads:
  an unknown label key fails the whole file; `plan`, `diff` and `mcp` are used by Codex), while `/context`, `/usage`, `/rewind` and `/resume` stay as cheap reads
  and choosers after the used ones.
- At most 12 per program (`agent_catalog.rs` test): with 12 entries and the caption the menu is
  381 px high (measured in Chromium with `src/styles.css`), and the smallest window is 420 px
  high. Commands a profile adds can make it longer; then the menu scrolls inside the window
  (`.command-menu` in `src/styles.css`). No groups or separators: a flat list of 12 short rows is quicker than
  headings, and the order already groups it.
- Only commands that run without an argument. `/effort`, `/resume` and `/rewind` open a chooser
  in the terminal; `/add-dir <path>` and Codex `/mention` need input and are left out.
- Left out of Claude Code on purpose: `/logout`, `/vim`, `/terminal-setup`, `/theme`, `/config`
  (reconfigure without helping a running task), and `/permissions`, `/init`, `/status`,
  `/export`, `/hooks`, `/release-notes`, `/help` (rarely needed in the middle of a task, and the
  program's own `/help` lists them). `/effort`, `/plan`, `/diff`, `/memory` and `/mcp` exist but
  the owner never used them from the menu. `/review` and `/security-review`
  do not exist as commands in 2.1.337, `/todos` neither, `/agents` is removed.
- Left out of Codex: `/mention`, `/fork`, `/rename`, `/clear` (it clears the screen and starts a
  chat, like `/new`), `/logout`, `/quit`, `/exit` and the debug entries.

## The person's own commands ("Deine Befehle")

For a running Claude Code session the commands submenu ends with a section of the person's own
skills and command files, after a separator and the caption "Deine Befehle" (other programs get
none; with no own command the section is left out). The window asks the backend
(`session_user_commands`, main window only, by session id; the backend takes the folder from the
session and answers empty unless the session's program has the Claude Code sub-agent source) when
the submenu opens.

- **What is read** (`src-tauri/src/user_commands.rs`, built on `skills.rs`): the skills of
  Claude Code's global folder and of the session's project folder (the catalog's `skill_dirs` of
  the program that has the `claude_overrides` switch), the `.md` files directly in the `commands`
  folder beside each of them, and the skills of the installed plugins (shown as `plugin:skill`).
  Only the file name and the frontmatter's `description`, `user-invocable` and `argument-hint`
  are kept; the body is never handed on. The limits are the skills area's (256 KB per file, 256
  entries per folder, no hidden or `synced` folders, plain names only). Sub folders of `commands`
  (Claude Code's namespaces) and plugin command files are not read.
- **Links:** a skill folder that is a link is followed only into another known skills folder
  (as in [[skills-area]]); a command file that is a link is skipped.
- **Hidden:** `user-invocable: false` (value compared without case) and every skill whose
  `skillOverrides` entry in Claude Code's settings is `off`. `name-only` and
  `user-invocable-only` stay (a person can still call them). The organization's managed
  overrides are not evaluated here, so a skill they switch off may still show.
- **Order:** by Claude Code's use count (`skillUsage` in `~/.claude.json`, the skills area's
  reader), newer use first on a tie, then alphabetically; at most 6. A name found twice (global
  and project, skill and command) shows once, the first in that order.
- **Sending:** a click types `/<name>` like the other menu commands (bracketed paste, Enter as a
  separate write, no send into a question on screen). An entry whose frontmatter has an
  `argument-hint` is only pasted without Enter, so the person completes it.
- The menu is `.command-menu`, which scrolls inside the window. Measured in the README mock
  (light and dark, Chromium, 2026-12-06): 10 built-in rows, the caption and a section of 3 are
  440 px high (rows of 29 px), so the full section of 6 makes about 527 px; in the smallest window
  (420 px high) the menu scrolls inside it, as intended.
- An own command with the name of one of the menu's built-in commands is left out, because the
  program runs its own command under that name.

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
