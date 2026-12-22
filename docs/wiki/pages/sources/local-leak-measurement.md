---
title: "Measurement: can a local session reach another model or address?"
type: source
tags: [measurement, local-llm, agents, security, opencode, pi, omp, goose, qwen, copilot, aider, kimi, claude-code]
sources: []
raw: raw/2026-12-22-local-leak-measurement.md
url: https://github.com/anomalyco/opencode
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: can a local session reach another model or address?

Hostile project and user settings against a "local" and a "cloud" probe server
(`raw/2026-12-22-local-leak-measurement.md`).

## Key points
- A model on the command line is not enough: side models, sub-agents, resumes and project files
  redirected Oh My Pi, Goose, Qwen Code, Copilot CLI, Aider, Kimi and Claude Code.
- Closed per session: OpenCode (provider policies plus two questions before the start), Oh My Pi
  (settings overlay), Copilot CLI (no sub-agents), Aider (flags and a model settings file).
- Not closable: Goose, Qwen Code (no longer offered); Kimi (`--continue`, `[secondary_model]`).
- Claude Code: a project's `env.ANTHROPIC_BASE_URL` wins over the environment; open.

## Significance for Hangar
[[0022-models-and-local-llm-servers]] (amendment "a local session stays local"),
[[local-models-per-agent]].
