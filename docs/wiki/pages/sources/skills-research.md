---
title: "Research: agent skills, their folders per CLI and their switches"
type: source
tags: [skills, agents, agentskills, claude-code, codex, catalog]
sources: []
raw: raw/2026-12-05-skills-research.md
url: https://agentskills.io/specification
retrieved: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
---

# Research: agent skills

Vendor documentation read on 2026-12-05, plus the folders (not the contents) of the research
machine's installs. Record: `raw/2026-12-05-skills-research.md`.

## Key points

- **Format:** a folder with a `SKILL.md` and a YAML frontmatter (`name` equal to the folder,
  `description`); optional `scripts/`, `references/`, `assets/`. No version or category field.
  Claude Code adds many fields and ignores unknown ones; `synced` is reserved.
- **Folders:** every CLI reads its own `~/.<cli>/skills`; `~/.agents/skills` and `.agents/skills`
  are the shared convention (Codex, Gemini, Copilot, OpenCode, Pi, Qwen, Kimi, Amp, Goose, Hermes
  for projects); Claude Code's `.claude/skills` is read by OpenCode, Copilot (project), Amp and
  Goose as well. Table in the raw record.
- **Switches:** only Claude Code (`skillOverrides`), Codex CLI (`[[skills.config]]`), Gemini CLI
  and Copilot CLI (own commands), OpenCode (a rule), Qwen Code (`skills.disabled`) document one.
  Hangar uses the first two, which are plain files ([[0039-skills-area]]).
- **Updating:** no standard field. Plugins carry a version or commit; `npx skills` writes a lock
  file with hashes; the CLIs have their own installers.
- **Security:** skills are software: scripts, `allowed-tools` and hooks run with the person's
  rights; review before use.
- **Usage:** `skillUsage` in `~/.claude.json` holds `usageCount` and `lastUsedAt` (milliseconds)
  per name; undocumented.

## Significance for Hangar

Basis of [[0039-skills-area]] and [[skills-area]]; the folders became the catalog field
`skill_dirs`, the two switches `skill_switch`.
