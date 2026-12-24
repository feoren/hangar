---
title: Agent catalog
type: agent
tags: [agents, catalog, installation]
sources: ["[[agent-clis-research]]", "[[agent-icons]]", "[[agent-commands-measurement]]", "[[agent-vendors-licenses]]", "[[0022-models-and-local-llm-servers]]", "[[local-models-per-agent]]"]
created: 2026-11-07
updated: 2026-12-24
---

# Agent catalog

Hangar ships a built-in catalog of well-known terminal coding agents
(`src-tauri/src/agent_catalog.toml`). For each entry Hangar checks PATH (and PATHEXT on Windows) for
one of the program names, on every list request (at startup and whenever the window regains focus),
so that freshly installed agents appear without a restart.
User profiles in `profiles.toml` with the same `id` replace the catalog entry's name, icon, command, arguments and
position; the homepage and install command still come from the catalog, so that
existing users with the old default profiles also see how to install a missing agent.
Entries that are not installed appear dimmed in the sidebar under "Not installed (n)"; a click
copies the install command. Where Hangar may run it (a plain command, or the vendor's one-line
`curl ... | bash` or `irm ... | iex`), an "Install" button starts it in a visible session on a
click ([[0045-easy-start]]).

## Inclusion rules
- Only agents that exist as an interactive terminal application and are documented in an official source
  ([[agent-clis-research]]).
- Install commands only if the vendor documentation lists them; otherwise the field stays empty.
- Generic program names only if the vendor uses them. The collision risk is noted here:
  `agent` (Cursor CLI), `kd` (Kode, hence not in the catalog), `q` (old Amazon Q CLI, hence not in the catalog).
- Not in the catalog: Warp (a terminal application), VibePod (container wrapper), Plandex (winding down, WSL only),
  Mini-Kode (learning project), nori-cli (niche).
- `resume_args` (resuming after a Hangar restart) only with evidence; values and sources in [[resume]].
- `latest` and `update_hint` (showing a newer version) only with evidence; values and sources in [[updates]].

## Agent commands
`agent_commands` lists the slash commands the session menu, quick access and the compact button
offer for a running session ([[agent-commands]]). Only commands found in the installed program or
its docs ([[agent-commands-measurement]]):

- Claude Code 2.1.325: `/compact`, `/context`, `/usage` (`/cost` is an alias), `/model`, `/clear`
  (asks first).
- Codex CLI 0.169.0: `/compact`, `/status`, `/model`, `/new` (asks first).
- Gemini CLI (docs only, not installed): `/compress`, `/stats`, `/model`, `/clear` (asks first).

All other catalog agents have none until a measurement; a test requires that.

## Models and local servers
Three optional fields per entry choose the model a session starts with; the decision, the values
and their sources are in [[0022-models-and-local-llm-servers]]. A user profile with the same `id`
and program inherits each of them it does not set itself; its own value replaces the catalog's.

- `models`: the vendor's models the "›" menu of a program row in "New session" offers, in order,
  as `{ id, label }`. Claude Code (Fable, Opus, Sonnet, Haiku), Codex CLI (GPT-6.2 Sol, GPT-6.2
  Astra, GPT-6.1 Terra, GPT-6 Luna) and Gemini CLI (Auto, Pro, Flash, Flash Lite) have them.
- `model_args`: how a vendor model goes into the start, with the placeholder `{model}`; required
  with `models`. Placed after the start arguments (on a resume after `resume_args`; the CLIs
  accept the model flag there, evidence in the decision).
- `local`: how the program runs against Ollama, LM Studio, Llama (llama.app), Strata, Unsloth or Magnitude on this
  machine, `args` and `env` with `{model}` and `{base}`; `{model}` in the args or in at least one
  env value. Claude Code, Codex CLI, Aider, Hermes Agent, Qwen Code and Oh My Pi run against both
  Ollama and LM Studio, GitHub Copilot CLI and Goose against Ollama only; Claude Code, Codex CLI,
  Aider, Copilot CLI, Kimi Code CLI and Qwen Code also against Llama and Strata; Claude Code and Codex CLI
  also against Unsloth (key in the keychain, `{key}` in `env`; not Aider, whose own config and
  `.env` would override the key); Claude Code, Codex CLI and Aider against Magnitude. Every local server may also have a key (Unsloth demands one):
  `{key:fallback}` in an `env` value is that key, or the dummy without one; set for Claude Code, Kimi
  Code CLI, Qwen Code and Copilot CLI; entries without it are not offered for a server that answers
  only with its key (`local_keyless`). Every other
  catalog agent, why it is not offered, the exact argv and env and the sources:
  [[local-models-per-agent]].

The id of a model is checked before anything starts; a new start with a model the program does
not offer is refused, a restored session whose stored model is gone starts with the program's
default.

## Hermes Agent and OpenClaw
- `hermes` (Nous Research): starts with `hermes`; with a model of a local server as
  `hermes chat --cli --ignore-user-config --provider custom --base-url <address>/v1 -m <model>`
  (not Unsloth, which needs a key; [[local-models-per-agent]]), with an OpenRouter model as
  `hermes chat --cli --provider openrouter -m <model>` with the key stored in Hermes
  ([[cloud-models-per-agent]]).
- `openclaw`: starts as `openclaw tui --local`, which needs no gateway. It has no model flag at the
  start (models change with `/model` inside the session), so it offers no models.

Both have a monogram icon (no logo under a clear license, `src/assets/agent-icons/NOTICE.md`) and a
description in all 12 languages. No agent commands until a measurement.

## Descriptions
Every catalog entry has a one-line description in all 12 languages (`agent.<id>.description` in
`src/i18n/`, shown under "Available" in Settings > Programs). One pattern for all: what it is, the
vendor, and "open source (license)" only where the LICENSE file proves it. Vendors, licenses and
the pattern with its tests: [[agent-vendors-licenses]].

## Icons
Every catalog entry has a bundled icon, `src/assets/agent-icons/<id>.svg`: a rounded 24 × 24 tile
with a monogram drawn for Hangar. From 0.20.0 on all 24 are monograms: up to 0.19.0 ten icons
showed the vendor's mark from Simple Icons in white on a tile in the brand color, that is a
recolored, reset logo, while brand guidelines restrict how a mark may be colored (GitHub's allow
white, black and in few cases grey or green, [[agent-icons]]). Trademark notes are in
`src/assets/agent-icons/NOTICE.md`. The tile carries the color, so the icon reads the same in the
light and dark theme. The letters of two monograms differ from the catalog's `icon` field, which
the "Letters" choice shows: `opencode.svg` has "O" (`icon = "OC"`, the same as OpenClaw's) and
`hermes.svg` has "He" (`icon = "H"`).

"Automatic" in Settings picks, in this order: the bundled icon, the icon of the program file
(Windows .exe), the letters from `icon` on a color (`resolveBadge` in `src/programPrefs.ts`). The
bundled icon wins because the program icon depends on the install method: on Windows only the
native `claude.exe` carries one, npm and uv installs do not ([[agent-icons]]). Shells and the
user's own programs have no bundled icon and keep their exe icon. The user's own icon (letters or
image) wins over all of these, and "Show program icons" off shows letters everywhere. A user
profile with a catalog id is that agent and gets its icon too. A test (`src/agentIcons.test.ts`)
requires an icon for every catalog id and allows only small static SVG (no scripts, styles,
entities or links).

> [!question] Unverified
> For many agents there is no evidence yet that they run natively on Windows (Gemini, ForgeCode, Cline,
> Droid, Amp, OpenCode), nor that they start interactively without arguments (Gemini, Kimi, Qwen, OpenCode,
> Crush, Kode, Aider). According to its docs, Goose starts with `goose session`.
