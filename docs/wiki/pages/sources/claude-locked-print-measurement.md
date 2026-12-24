---
title: "Measurement: agent programs as a plain model without tools"
type: source
tags: [claude-code, gemini-cli, codex, ollama, security, hangar-note, measurement, windows]
sources: []
raw: raw/2026-12-24-claude-locked-print-measurement.md
retrieved: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
---

# Measurement: agent programs as a plain model without tools

Whether an installed agent program can answer a text from outside without that text, or anything on
the computer, starting something. Fake provider on 127.0.0.1, planted markers, no real request
(`raw/2026-12-24-claude-locked-print-measurement.md`).

## Key points
- **Claude Code 2.1.357: yes.** With the arguments in the raw notes the request holds no tool, MCP
  server, skill or instruction file, no hook runs and no transcript is written.
- **`@path` in the text is read from the working folder even with `--tools ""`.** Written as
  `\u0040` inside JSON it is not. A folder that is empty is the second lock.
- **Hooks on the prompt or the end of an answer are reported only with `--include-hook-events`**, and
  only once they have started; the one on the prompt before the start report.
- A text that is too long is summarized (`compacting`) or refused (`blocking_limit`); the first is
  visible in the stream before a request goes out.
- **Gemini CLI 0.72.0: no.** Every run writes the whole text to its chat folder, without a switch,
  and the user's `GEMINI.md` goes along.
- **Codex CLI 0.180.0: no.** The user's `AGENTS.md` goes along, and having no tools rests on a list
  of feature names that changes per version.
- **Ollama's OpenAI-compatible route cuts silently**; `/api/chat` refuses with `truncate: false`
  from 0.12.6.

> [!question] Unverified
> Claude Code settings sent by an organization's server were not tested. macOS and Linux were not
> measured.

## Used by
- [[0052-ai-in-a-note]]
