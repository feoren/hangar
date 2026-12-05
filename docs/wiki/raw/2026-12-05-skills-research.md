# Agent skills: format, folders per CLI, switches, installers and security (research, 2026-12-05)

Read on 2026-12-05 from the vendors' documentation and from the installs on the research machine
(folders only, no skill content). D = vendor documentation, V = vercel-labs/skills
`docs/agents.md` v1.10.1 (commit 71e158f), L = local observation. Paths use `~` for the home folder.

## Format
- Open standard Agent Skills (https://agentskills.io/specification, client guide
  https://agentskills.io/client-implementation/adding-skills-support): a folder with a `SKILL.md`
  and a YAML frontmatter. Required `name` (at most 64 characters, a-z 0-9 and `-`, equal to the
  folder name) and `description` (at most 1024). Optional `license`, `compatibility`, `metadata`
  (string to string), `allowed-tools` (experimental). Folders `scripts/`, `references/`,
  `assets/`. No version field, no category field. The guide: a project's skills override global
  ones of the same name; project skills only after a trust check; broken YAML is read tolerantly.
  `.agents/skills/` is the vendor-neutral convention.
- Claude Code (https://code.claude.com/docs/en/skills): also `when_to_use`, `argument-hint`,
  `arguments`, `disable-model-invocation`, `user-invocable`, `allowed-tools`, `disallowed-tools`,
  `model`, `effort`, `context: fork`, `agent`, `background`, `hooks`, `paths`, `shell`. Unknown
  fields are ignored. Reserved: `synced`, `anthropic-skills`. The description is cut at 1536
  characters in the directory. The folders are watched live, `/reload-skills` reloads.

## Folders per CLI
| CLI | global | project | switch off | source |
| --- | --- | --- | --- | --- |
| Claude Code 2.1.337 | ~/.claude/skills, plugins, ~/.claude/skills/synced (cloud sync, not to manage) | .claude/skills | `skillOverrides` in ~/.claude/settings.json (on, name-only, user-invocable-only, off); plugin skills only through `claude plugin disable` | D, L |
| Codex 0.174.0 | ~/.agents/skills (locally also ~/.codex/skills, older, not in the docs; ~/.codex/skills/.system holds the built-in ones) | .agents/skills | `[[skills.config]]` in ~/.codex/config.toml with `enabled = false` and `path` or `name` | D https://learn.chatgpt.com/docs/build-skills, L |
| Gemini 0.72.0 | ~/.gemini/skills, ~/.agents/skills | .gemini/skills, .agents/skills | `gemini skills disable <name> [--scope]` | D https://geminicli.com/docs/cli/skills/ |
| Copilot 1.0.121 | ~/.copilot/skills, ~/.agents/skills | .github/skills, .agents/skills, .claude/skills | `copilot skill disable/enable` | D https://docs.github.com/en/copilot/concepts/agents/about-agent-skills |
| OpenCode 2.4.4 | ~/.config/opencode/skills, ~/.claude/skills, ~/.agents/skills | .opencode/skills, .claude/skills, .agents/skills | a rule in opencode.json | D https://opencode.ai/docs/skills |
| Pi 1.8.0 | ~/.agents/skills (own path unverified) | .agents/skills | --no-skills | D pi-mono docs/skills.md |
| Cline 3.0.76 | ~/.cline/skills | .cline/skills, .clinerules/skills, .claude/skills | a switch in the UI, CLI unverified | D https://docs.cline.bot/features/skills |
| Hermes | ~/.hermes/skills | .hermes/skills, .agents/skills (after trust) | none per skill | D |
| Qwen Code | ~/.qwen/skills, ~/.agents/skills | .qwen/skills, .agents/skills | `skills.disabled` in the settings | D |
| Kimi | ~/.kimi-code/skills, ~/.agents/skills | .kimi-code/skills, .agents/skills | frontmatter only | D |
| Amp | ~/.config/agents/skills, ~/.agents/skills, ~/.config/amp/skills, ~/.claude/skills | .agents/skills, .claude/skills | whole folders only | D |
| Goose | ~/.agents/skills, ~/.claude/skills, ~/.goose/skills | .agents/skills, .claude/skills, .goose/skills | unverified | D |
| Crush, Cursor, Antigravity, Kiro, Droid, Vibe, Forge, Kode, OpenClaw | own folders according to V | | not evidenced | V |
| Aider | reads no skills (unverified) | | | |

Local (L): ~/.agents/skills and ~/.claude/skills are separate copies (no links), partly
differing (line ends). No lock file. ~/.claude/skills/.trash is a trash folder (hide it),
`synced/` exists in both (UUID folders, not to manage). No skill folders under ~/.gemini,
~/.copilot, ~/.config/opencode, ~/.pi/agent, ~/.cline, ~/.hermes.

## Installing and updating
- Claude plugins: `claude plugin marketplace add|list|remove|update`, `claude plugin
  install|update|enable|disable|list`; the version comes from plugin.json or the commit SHA; the
  plugin is the unit. https://code.claude.com/docs/en/plugin-marketplaces
- `npx skills` (vercel-labs/skills v1.10.1): add, find, list, check, update, remove, install,
  sync; lock file skills-lock.json (computedHash, commit) in the project; telemetry on by default
  (DISABLE_TELEMETRY=1). Third party, Node 22.20 or newer.
- The CLIs' own ways: `gemini skills install|link|uninstall|list`, `copilot skill
  add|remove|list`, `amp skill add|update`, `hermes skills install|update|check|audit`, Codex
  `$skill-installer`, `cline skill add|list|remove` (calls npx skills).
- Detecting an outdated skill: no standard field; the anchors are a plugin's version or commit,
  skills-lock.json, otherwise a hash of Hangar's own (the manifest pattern of the sub-agent
  library).

## Security
- Anthropic (https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview,
  "Security considerations"): trusted sources only; a malicious skill can misuse tools up to data
  exfiltration; review every file first (SKILL.md, scripts); skills that fetch external URLs are
  especially risky; treat them like installing software.
- Claude Code: `disableSkillShellExecution`, rules `Skill(name)` that deny; the `allowed-tools` of
  a project skill also apply in an untrusted folder with `-p`.
- Gemini asks before activating a skill; Hermes has a scanner and a trust step.

## Usage
- `skillUsage` in ~/.claude.json: the key is the skill name (plugins with the prefix
  `plugin:skill`), fields `usageCount` and `lastUsedAt`. Undocumented, may change.
  Local observation: `usageCount` an integer, `lastUsedAt` an integer in milliseconds since 1970.

## Tools the agents have
- Claude Code: `/skills`, `/reload-skills`, `/plugin`; an agent can create skill files directly
  (live detection). Codex: the system skills `skill-creator` and `skill-installer`. Hermes
  `skill_manage`. Qwen `/learn`.

## Proposal for version 1 (the researcher)
1. Inventory (read only) of the known folders, one entry per name with all places and the reading
   CLIs; hide .trash and synced; a tolerant frontmatter reader like the sub-agent one; a note for
   scripts/, allowed-tools, hooks; show copies that differ.
2. On/off for Claude through skillOverrides (plugin skills shown only), for Codex through
   [[skills.config]] with toml_edit; CLIs without a switch: no switch.
3. Groups in a Hangar file, keyed by skill name; a group switch.
4. Usage from skillUsage as a hint.
5./6. Installing and updating only with an own manifest (source, commit, hash), otherwise
   "origin unknown".
Not: an own marketplace, a copy of claude plugin or npx skills (start the command in a Hangar
session instead), editing contents, managing synced or plugin skills, auto update, a switch
without documentation.
