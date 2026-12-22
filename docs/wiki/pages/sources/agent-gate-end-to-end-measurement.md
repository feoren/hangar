---
title: "Measurement: agent gate end to end for eleven more agent CLIs"
type: source
tags: [hooks, gate, windows, measurement, live, gemini, qwen, droid, vibe, crush, omp, antigravity, kode, goose, openclaw, cline]
sources: []
raw: raw/2026-12-22-agent-gate-end-to-end.md
url:
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: agent gate end to end for eleven more agent CLIs

Real programs on Windows 11 with a scripted model, Hangar's own recipe, helper and endpoint.
Record: `raw/2026-12-22-agent-gate-end-to-end.md`. Feeds [[agent-gate-adapters]].

## Key points

- A deny stops the change and an allow lets it through, also with spaces in the paths: Droid,
  Mistral Vibe, Crush, Qwen Code, Oh My Pi, Gemini CLI, Antigravity CLI (headless only), Kode,
  Goose, OpenClaw and Cline.
- Qwen Code's HTTP hooks carry `sec-fetch-mode: cors` (Node's `fetch`). The endpoint refused them
  as a browser's with 403, and Qwen lets a tool run after a failed hook: only the end-to-end run
  showed it. A probe server that checks no headers had passed.
- Kode 2.2.1 refuses writes in headless `-p` on its own; its terminal interface works.
- Cline's list of trusted folders is a plain JSON file and can be read reliably.
