---
title: "ADR 0039: A skills area in Settings"
type: decision
status: accepted
superseded_by:
tags: [skills, agents, settings, catalog, claude-code, codex]
sources: [[skills-research]]
created: 2026-12-05
updated: 2026-12-05
---

# ADR 0039: A skills area in Settings

## Context
Agent skills (folders with a `SKILL.md`, the open Agent Skills standard) pile up in several places:
every CLI has its own folders, `~/.agents/skills` is shared, projects bring their own, plugins ship
more. The owner wants one simple place to see, group, switch and have agents maintain them
("verwalten, updaten, in Kategorien oder Gruppen pflegen"). Facts: [[skills-research]].

## Options
1. **Only link to each CLI's own commands.** Cheap, but no overview and no groups.
2. **Own installer and marketplace** (copy `claude plugin`, `npx skills`). Large, needs a manifest
   and trust model, duplicates tools that exist.
3. **Read-only inventory, a switch where the CLI documents one, own groups, and agents as the
   workers** (chosen).

## Decision
A "Skills" section in Settings beside Sub-agents, version 1:
- **Inventory, read only.** The folders come from the catalog (`skill_dirs`, `global` and
  `project` per agent, only folders its docs name), scanned globally and in the named project
  folders. One entry per name with all places, the programs that read it, description, notes
  (scripts, `allowed-tools`, `hooks`), "copies differ" (hash of `SKILL.md` with normalised line
  ends), usage from Claude Code's `skillUsage` (only `usageCount` and `lastUsedAt` are read).
  Dot folders and `synced` are not listed; links are not followed; files are capped; broken
  entries are listed as problems. Plugin skills (from `installed_plugins.json`, below
  `~/.claude/plugins` only) are shown, never switched.
- **On/off** where a file switch is documented (`skill_switch` in the catalog): Claude Code's
  `skillOverrides` (text edit of that key only, `on` removes the entry, broken JSON is never
  written) and Codex CLI's `[[skills.config]]` (`toml_edit`, already a dependency). Other CLIs
  get no switch, the entry says so.
- **Groups** live in `skill-groups.json` in Hangar's config folder, keyed by skill name, never in
  skill files. A group switch applies to every member in the programs with a switch.
- **Agents do the work.** "New skill with agent", "Improve with agent" and "Update with agent"
  start an agent session with a prompt from `[start_prompts]` of the catalog (English, with
  `{skill}` and `{dir}` filled by the backend from checked values). Claude Code is the default;
  only programs with `prompt_args` and `skill_dirs` are offered.
- **Update** in V1 is only that agent task, offered for skills with an origin (frontmatter
  `source`, `repository` or `homepage`, a git checkout). Hangar's own installer and hash
  manifest (source, commit, hash) are version 2.

## Consequences
- Skills Hangar cannot switch are still listed; nothing greyed out ("only offer what works").
- A copy in `~/.claude/skills` and one in `~/.agents/skills` are two places of one entry; the
  switch of a program applies by name.
- `~/.codex/skills` is scanned for Codex CLI although its docs name only `~/.agents/skills`:
  Codex keeps loading it as a deprecated user folder and its own `skill-installer` writes there
  (review of 2026-12-05, [[skills-area]]). `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are followed
  for the scan and the switches.
- Only the user-level `skillOverrides` is written. The organization's managed settings (files in
  the system folder, [[claude-managed-settings-reading]]) are read: a skill they name gets no
  switch. Project settings are not read; the window says a project can set it differently.
- A skill folder that is a link (a junction on Windows, a symlink) is read when it points into
  another folder the catalog lists, which is how `npx skills` lays its store out; every other
  link shows as a problem and is not followed.
- A skill whose `name` differs from its folder gets no switch until they agree.
- The same reading rules serve a second place (2026-12-06): a Claude Code session's command menu
  lists the person's own skills and command files as "Deine Befehle" (`user_commands.rs`,
  [[agent-commands]]): frontmatter only, known folders only, `user-invocable: false` and
  `skillOverrides` off hidden, ordered by `skillUsage`, at most six.
- A damaged `skill-groups.json` is set aside as `skill-groups.json.broken` before the next save.

## Evidence
[[skills-research]], [[skills-area]], [[sub-agent-library]] (the pattern for lenient reading).
