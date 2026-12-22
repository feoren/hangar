---
title: "ADR 0033: Set up a project in one click"
type: decision
status: accepted
superseded_by:
tags: [instructions, sub-agents, checks, templates, files, onboarding, trust, security]
sources: ["[[agent-instruction-flags-measurement]]"]
created: 2026-11-29
updated: 2026-11-29
---

# ADR 0033: Set up a project in one click

## Context
A folder without any agent setup (no `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, no project
sub-agents) gets nothing but the user's global `HANGAR.md` ([[agent-instructions]]): the agents
do not know the project's check commands, nor which of Hangar's sub-agents to hand work to. Every
user writes the same first file by hand, and once per agent CLI, since each reads its own name.

What Hangar already has:

- **One instruction file** (`src-tauri/src/instructions.rs`): `HANGAR.md` in the config folder,
  handed to every agent whose catalog entry has `instruction_args` (Claude Code
  `--append-system-prompt`, Codex CLI `-c developer_instructions=...`, Aider `--read`), behind one
  switch in Settings > Programs. Gemini CLI takes none (`GEMINI_SYSTEM_MD` replaces the whole
  system prompt).
- **The sub-agent library** ([[sub-agent-library]]): fifteen bundled definitions placed in
  `~/.claude/agents` (`bundled_agents.rs`) and copied to Codex CLI, Copilot CLI, OpenCode and
  Gemini CLI (`agent_provision.rs`). They reach every project already.
- **Workspace templates** (`templates.ts`, `main_store.rs`): named sets of sessions, kept as JSON
  by the backend for the main window. **Profiles as files** (`profiles.toml`): programs, arguments
  and environment, in the config folder.

## Options
1. **Write each CLI's own file** (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`) from one text. Three
   copies drift apart as soon as one is edited, and Codex CLI would read `AGENTS.md` beside what
   Hangar hands it: a parallel way next to the one instruction file.
2. **`AGENTS.md` plus a `CLAUDE.md` that imports it.** Still two mechanisms (native reading and
   Hangar's handover), Aider and Claude Code without the import get nothing, and `AGENTS.md`
   would reach Codex CLI twice once the global `HANGAR.md` has text.
3. **A project `HANGAR.md`, handed over by the existing mechanism.** The same file name, the same
   switch, the same per agent rules (`instruction_args`), only one more place: the project.
   No agent CLI reads `HANGAR.md` on its own, so nothing arrives twice.

For the sub-agents:

- **a.** Copy the chosen definitions into `<project>/.claude/agents/`. A project definition
  shadows the global one of the same name in Claude Code, so the copy freezes the role at the
  day of the setup and stops the updates `bundled_agents.rs` brings; a user who switched the
  bundled agents off would get them back through the side door.
- **b.** Name the roles in the instruction file. The definitions already reach every program.

For the template's home:

- **Workspace templates** describe sessions (program, folder, mode, link group) and are window
  state the backend validates as such; a file template fits neither their shape nor their store.
- **Profiles** describe programs. Neither is the right home.
- **A data file of its own in the config folder**, like `profiles.toml` and `command-guard.toml`.

## Decision
Option 3, sub-agents by **b**, and a template file of its own.

- **Project instructions.** `HANGAR.md` in a project folder is handed over after the global one
  whenever the switch "Use HANGAR.md for every agent" is on: inline programs get both texts in
  one argument (global first, a blank line between), a program that takes a file (`{file}`, Aider)
  gets the spec once per file. Which file: only the `HANGAR.md` at the project root, the folder
  holding `.git` above the working folder (the repository root, a worktree's own root for a
  worktree); outside a repository the working folder itself. A `HANGAR.md` in a subfolder is
  never read: the start hands over exactly the file the status, the setup dialog and the review
  look at, and a stray file in the home folder never reaches every session below it. Considered:
  the nearest file between working folder and root, which needs a review per subfolder and leaves
  the offer and the start looking at different files. The global file itself is never read
  twice. Read at every process start, like the global file (`instructions::project_file`,
  `manager.rs`), and handed over only as an allowed text (next point).
- **Trust: only an allowed text reaches the agents** (`project_trust.rs`). The handover is a
  system instruction (Claude Code `--append-system-prompt`, Codex CLI `developer_instructions`),
  which the model weighs above a repository's `CLAUDE.md` or `AGENTS.md`: the CLIs read those as
  project context, not as part of their system prompt. Handing over any `HANGAR.md` a cloned
  repository ships would let a stranger's text into that place without the person ever seeing
  it. So a project file goes on only when the SHA-256 of its bytes is in the backend's store
  `project-instructions.json` (config folder, never the window's storage; a store that cannot be
  read allows nothing). A text gets there two ways: Hangar wrote it ("Set up project" creates the
  file whole from the preview; an addition keeps the file allowed only when the text it was added
  to was allowed, since the dialog showed only the addition), or the person read it in the review
  dialog ("HANGAR.md of this project", the text without comments, exactly as the agents get it)
  and chose "Pass on to agents"; the backend allows it only when the file still has the
  fingerprint the dialog showed. A changed file has another fingerprint and is held back until it
  is read again. Keyed by content, not by path: the risk lies in the text, and a worktree's
  checkout of an allowed text is the same text. At most 512 texts, the oldest go first. A start
  hands over a copy (`project-instructions/<fingerprint>.md` in the config folder, named by the
  fingerprint of the file's bytes), never the project file, so a file that changes after the
  check (a `git pull`, Aider reading `{file}` later) never reaches an agent unread. The copy holds
  the delivered text, comments removed, exactly what the review shows: Aider reads it as it is
  (`--read`), so a comment cannot reach it unseen. Comments are removed until none is left, in at most 8
  passes (`instructions::strip_comments`, so `<!<!-- a -->-- b -->` goes whole); a text that still
  holds a comment after them hides content on purpose: it cannot be passed on, the review shows
  it as written, a start never hands it over, and a global `HANGAR.md` like that counts as
  missing (logged). The same function serves the review, the copy and the start, so shown and
  delivered text agree for every program. A text with a character that does not show or
  reorders what shows cannot be passed on: the review names the character and offers no button,
  and a start never hands such a text over, even when its fingerprint is in the store
  (`project_trust::hidden_character`). The block "invisible or reordering" (Unicode 16, to be
  brought up to date with each new Unicode version): format characters (Cf, among them U+200B
  and the bidirectional controls U+202A to U+202E and U+2066 to U+2069), controls (Cc) other than
  tab, line feed and carriage return, the tag characters U+E0000 to U+E007F, U+034F, the fillers
  U+115F, U+1160, U+3164, U+FFA0, U+17B4, U+17B5, U+180B to U+180D, U+180F, U+2028, U+2029 and the
  variation selectors U+E0100 to U+E01EF. A variation selector U+FE00 to U+FE0F passes only right
  after a character that shows (not after a selector, a joiner, blank space or at the start), a
  zero width joiner only between two emoji (U+2600 to U+27BF, U+1F000 to U+1FAFF), the left one
  optionally followed by one U+FE0F. A store that exists but cannot be read allows nothing and
  is never overwritten by the next allow, which fails instead of forgetting every text allowed
  before; each write removes the copies whose fingerprint left the store (only `<64 hex>.md`). A project `HANGAR.md` that is a link is
  never read: a repository could point it at a private file of the person's, which would then go
  to the model provider.
  Residual risk: a program that can write to Hangar's config folder (an agent running as the
  person without a sandbox, for example) can add a fingerprint to the store or change a copy
  between the check and the start, and so get any text handed over. The model protects against a
  repository's file, not against a process that already acts as the person; such a process could
  edit the global `HANGAR.md` just as well.
  Options weighed: a confirmation in localStorage (the window could be talked into writing it,
  and it is lost with the storage), trust per folder (a `git pull` would change the text under an
  old yes), no project file at all (loses the feature for the person's own projects).
- **Template as data.** `project-setup.toml` in the config folder; while it is missing, the
  bundled default (`src-tauri/src/project_setup.toml`, embedded) applies, so a user who never
  edited it gets improvements with updates. "Edit template" in the dialog writes the default
  there once and opens it. A file that does not parse is reported in the dialog and the default
  applies. The template holds: the markers of an existing setup, the instruction text with
  `{project}`, `{checks}` and `{roles}`, the texts for no checks and no roles, the roles with
  their use and the project kinds they fit, the check rules per project kind, and optional
  further files (`[[files]]`, relative paths, checked).
- **Check commands.** Detected from the project root only, from data: `package.json` scripts
  from a name list in the template's order, run through the package manager of `packageManager`
  or the lock file (`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`, default npm);
  `Cargo.toml`, `go.mod` and their fixed commands; `pyproject.toml` tools found by their
  `[tool.*]` table or a dependency of that name, prefixed by `uv run` or `poetry run` from the
  lock file; Makefile targets from a name list. Nothing is run; script and target names come from
  the template's lists only, so no text of the project's files reaches the output.
- **Roles.** The template's roles that fit the detected kinds and whose definition exists in the
  global Claude Code agents folder (where the bundled ones live); none is written as a file.
- **Plan, then write.** The backend plans every file: `create` (missing), `append` (exists and
  lacks some of the template's `## ` sections, compared by heading outside code fences; only those
  sections are added at the end), `unchanged` (has all of them), `blocked` (a folder, a link, not
  UTF-8, larger than 256 KiB, unreadable). The dialog lists each with its preview; new files are
  chosen, additions only when the person ticks them, unchanged and blocked rows cannot be chosen.
  Writing replans and refuses a file whose plan changed since the preview (fingerprint: the
  SHA-256 of the existing text for an addition, of the new text for a new file).
- **Writing.** Only into a folder the backend knows (session folders, their repositories, favorite
  and recent folders), only from the main window. The root is a local folder
  (`no_links::folder_place`); every segment below it is checked for links and created one by
  one. A new file goes through a temporary file and a hard link, which fails when the name exists
  meanwhile (`agent_defs::create_beside`); an addition through a temporary file renamed over the
  original after its fingerprint is checked again. Never a silent overwrite.
- **Where it is offered.** A quiet bar above an agent session whose project shows no marker of a
  setup (the same walk up to the repository root), once per folder: closing it hides it for good
  on this machine (localStorage, at most 200 folders). When the project's `HANGAR.md` is not
  allowed, the bar offers "Read" instead (the review dialog); closing it hides it for this text
  only, so a changed file is offered again. The setup dialog names a held back file with the same
  link. Closing an offer never allows anything. Always in the session menu (Project > "Set up
  project ...") for a session with a local folder, also once a setup exists: the dialog then
  shows what is unchanged and what could be added. Both only while the HANGAR.md switch is on,
  since the project's file reaches the agents through it alone; the bar only above a program the
  file reaches (`ProfileView.instructions` is `yes`).

## Consequences
- A repository's `HANGAR.md` reaches the agents only after the person read and passed on its
  current text, or when Hangar wrote it. Every edit, also the person's own, asks again: the price
  of the system instruction's weight. A file of comments alone has nothing to pass on and is not
  offered.
- Only the project root's `HANGAR.md` counts. A worktree whose checkout differs from its
  repository's gets its file only once that text is allowed, without an offer of its own (the
  start logs why it was left out).
- Outside Hangar no agent reads the project `HANGAR.md`. Gemini CLI does not get it inside Hangar
  either (no `instruction_args`, [[agent-instructions]]).
- Global and project text share the command line limit of 32 766 UTF-16 units; over it both are
  left out together with a logged warning, as before.
- Check commands are found in the project root only: a project whose `Cargo.toml` or
  `package.json` lies in a subfolder (`src-tauri/`) gets those checks by editing the file.
- The race between the last check and the rename of an addition stays open: an editor that saves
  in that moment loses its save. It takes a write within milliseconds of a click in the dialog.

## Evidence
- `src-tauri/src/project_setup.rs`: template parsing, detection, plan, apply, path checks, tests
  (detection per project kind, plan states, never overwriting, writing under `tests/.tmp/`).
- `src-tauri/src/instructions.rs`: `project_file`, `combine`, one `{file}` spec per file.
- `src-tauri/src/project_trust.rs`: the store, the allowed copy, links refused, hidden
  characters, tests (only allowed texts, a changed file held back, a broken store allows nothing
  and is never overwritten, stale copies removed, the limit, no comment reaches Aider and shown
  equals delivered also for nested comments, the marker `Rules.\u{200B}\u{E0041}` refused);
  `project_setup.rs` `allow_written`, `review`, `allow_reviewed` with tests.
- `src/ProjectInstructionsDialog.tsx`: the review dialog, focus on Cancel.
- `src/ProjectSetupDialog.tsx`, `src/ProjectSetupNotice.tsx`, `src/projectSetup.ts`.

> [!question] Unverified
> That Aider takes `--read` more than once comes from its help text ("can be used multiple
> times"), not from a run with two files.
