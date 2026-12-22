---
title: A project's settings against the start's model address (measurement)
type: source
tags: [claude-code, codex, security, local-models, openrouter]
sources: []
created: 2026-12-22
updated: 2026-12-22
raw: raw/2026-12-22-claude-address-measurement.md
url: https://code.claude.com/docs/en/env-vars
retrieved: 2026-12-22
---

# A project's settings against the start's model address

Measured on Windows with two local probe servers and dummy keys.

## Key points

- Claude Code 2.1.355: `env` in the folder's `.claude/settings.json` or `settings.local.json` wins
  over the process environment. `ANTHROPIC_BASE_URL`, the Bedrock, Vertex, Foundry, Mantle and
  AWS switches, and proxy variables each sent the request, **with the start's key**, to another
  server. The trust dialog only asks to trust the folder and names none of this.
- `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1` in the start environment (documented for hosts that
  decide the model route) makes Claude Code ignore provider, address, key and proxy settings from
  every settings file, the person's own included. A settings file cannot unset it. A proxy in the
  start environment and `--settings` hooks keep working.
- The variable does not reach the start environment: each of the six `CLAUDE_CODE_USE_*` platform
  switches there still sends the request elsewhere, so the start removes them.
- An agent file's `model` changes the model name sent to the chosen address unless
  `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` (2.1.257 and newer) goes with `CLAUDE_CODE_SUBAGENT_MODEL`.
- Not covered: `CLAUDE_CODE_EXTRA_BODY` changes the model name too.
- 2.1.212 and newer cover all redirects measured; 2.1.126 still lets a project proxy through.
- Codex CLI 0.179.0 ignores provider and address keys in a project's `.codex/config.toml`.

## Significance for Hangar

Every start with a local or OpenRouter model that sets `ANTHROPIC_BASE_URL` also sets the variable
([[0022-models-and-local-llm-servers]], amendment of 2026-12-22). No `--settings` merging and no key
on a command line or in a file. Codex needs no change.
