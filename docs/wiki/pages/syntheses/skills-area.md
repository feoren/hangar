---
title: Skills area
type: synthesis
tags: [skills, agents, settings, claude-code, codex]
sources: [[skills-research]]
created: 2026-12-05
updated: 2026-12-09
---

# Skills area

Contract of Settings > Skills ([[0039-skills-area]]). Code: `src-tauri/src/skills.rs` (scan,
usage, task prompts), `skill_switch.rs` (switches), `skill_groups.rs` (groups), catalog fields
`skill_dirs` and `skill_switch`, prompts in `[start_prompts]`.

## Reading
- Folders: union of the catalog's `skill_dirs`; global below the home folder, project below each
  named project folder (at most 32). Each skill folder needs a `SKILL.md` (at most 256 KiB, 256
  folders per skills folder). Names: ASCII letters, digits, `-`, `_`, `.`, at most 64.
- Frontmatter: [[sub-agent-library]]'s lenient reader; a file without one is listed with the
  note "no description".
- Plugins: `~/.claude/plugins/installed_plugins.json` (`plugins` map, entries with `installPath`
  and `lastUpdated`); the newest install below `~/.claude/plugins` with a `skills/` folder is read.
- Codex CLI's `~/.codex/skills` is read as well (review of 2026-12-05): the docs
  (https://learn.chatgpt.com/docs/build-skills, read 2026-12-05) name only `~/.agents/skills`, but
  codex-rs PR #10437 keeps `$CODEX_HOME/skills` as a deprecated user root, and `codex.exe` 0.174.0
  (Windows x64) holds its `skill-installer` text "Install a skill from a GitHub repo path into
  $CODEX_HOME/skills". Its `.system` folder stays hidden like every dot folder.
- Codex CLI's `[[skills.config]]` selector: the docs say "Use exactly one selector per entry" and
  "A `name` matches every skill with that name"; `codex.exe` 0.174.0 holds `struct SkillConfig with
  3 elements` (`path`, `name`, `enabled`) and "skills/config/write requires exactly one of path or
  name". Hangar writes `name` only.

- Folders the environment moves: `CLAUDE_CONFIG_DIR` (relative values count from the home folder)
  moves Claude Code's folder, so its `skills/`, `plugins/`, `settings.json` and `.claude.json`
  follow it; `CODEX_HOME` moves Codex CLI's home (`skill_switch::Dirs`, the same rule as
  `codex_shell_env::codex_home`). The catalog's `.claude/...` and `.codex/...` global folders
  follow those, every other one stays below the home folder. Hangar reads its own process's
  environment, as a session it starts would see it.
- Links: a skill folder that is a link is read only when its target lies directly inside a skills
  folder the catalog lists (`~/.agents/skills` is where `npx skills` keeps the store, the CLIs'
  folders then hold links to it). The place then says "linked to ...". Any other link, also one
  into a subfolder, stays a problem and is not followed. Links are compared by their real paths.
- Name and folder: Claude Code keys `skillOverrides` by the skill's name in `SKILL.md`, Hangar by
  the folder's. Where the two differ the skill gets no switch (note "name does not match the
  folder"), until an agent task ("Improve with agent") makes them equal.
- Managed settings: `skillOverrides` of `managed-settings.json` and `managed-settings.d/*.json`
  in the system folder ([[claude-managed-settings-reading]]) are read; a skill they name gets no
  Claude Code switch and the note "set by your organization", and a switch is refused with that
  reason. MDM, registry and server-delivered managed settings are not files and are not read, so
  a policy delivered that way is not seen. Project settings (`.claude/settings.json`, `.local`)
  stand above the user file as well; the window says so beside the switches.

> [!question] Unverified
> The plugin layout is read from one Claude Code 2.1.x install, not documented. The switches
> are not run against a live Codex; that Codex 0.174.0 still loads `~/.codex/skills` rests on the
> PR and the installer text, not on a run.

## Switches
- Claude Code: `skillOverrides[name] = "off"`; on removes the entry; `name-only` and
  `user-invocable-only` show as "limited". Text edit, other bytes unchanged; a link, a file over
  4 MiB, invalid JSON or a `skillOverrides` key (or entry) written twice is refused. Hangar's own
  switches run one after the other, so two quick clicks lose no change.
- Codex CLI: `[[skills.config]]` with `name` and `enabled = false`; created only when
  Codex's home exists. Where several entries name a skill the last one counts: next to an entry
  that names it by `path`, which Hangar leaves as written, "off" adds a `name` entry at the end
  (and again when a `path` entry follows ours); "off" in the window is read the same way.
- Groups: `skill-groups.json`. A damaged file (unreadable, too large, invalid) gives no groups,
  the window says so, and the next save copies it to `skill-groups.json.broken` (`.broken.2`, ...,
  never replacing an earlier backup) before the new file is written; the window names the copy.

## The window
Code: `src/SkillSettings.tsx` (list), `SkillRow.tsx` (one skill), `SkillParts.tsx`, `skills.ts`.
- One sentence and "New skill" (opens the choice of agent and place), then a bar that stays in
  view: search, one filter (all, switched off, per agent that reads a skill), new group, reload.
- One card per group, foldable; plugins' skills without a group come last, folded while there are
  others. A search or filter unfolds every block with hits.
- A closed row: name, one line, the badges of the installed agents that read it (dimmed where it
  is off) and one switch for every program with a switch. Without a switch a word says why
  (`skillControl`: unread, plugin, managed, none). "Note" marks differing copies and a name that
  does not match the folder; a skill only in projects names them.
- An open row: switches per agent (with more than one agent), hints, folder, source, usage, the
  group (menu, with "New group"), the agent tasks.
- A switch that failed says so at its row or group.

## Tasks for agents
`create_session` takes `skill` (`name`, `dir`, `project`). The name must be a plain skill name and
`dir` a folder some catalog program lists; the window never sends prompt text.

## Reused for the command menu

`user_commands.rs` reuses the scan of this area (`roots`, `scan_dir`, `plugin_skills`, `usage`,
the link rule and every limit) for a Claude Code session's own `/` commands, and adds
`user-invocable` and `argument-hint` to what the frontmatter read keeps. Contract:
[[agent-commands]].
