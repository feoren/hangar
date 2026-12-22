---
title: "Measurement: a per-session route for Hermes Agent"
type: source
tags: [measurement, hermes, local-llm, gateway, windows]
sources: []
raw: raw/2026-12-22-hermes-session-route-measurement.md
url: https://github.com/NousResearch/hermes-agent
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: a per-session route for Hermes Agent

Hermes Agent 0.22.2 on Windows 11 against probe servers
(`raw/2026-12-22-hermes-session-route-measurement.md`).

## Key points
- `hermes chat --cli --ignore-user-config --provider custom --base-url <url> -m <model>` holds a
  session at one server: sequential and parallel sessions, resume and a gateway restart. No
  `config.yaml` is read, so no fallback or delegation of the user's applies.
- The worker keeps the gateway's cloud keys, and a tool with a model of its own uses them: with the
  default tools `vision_analyze` on a server that reports no `vision` went to OpenRouter.
- A fixed `--toolsets` list without vision, browser, computer use and delegation closes that: the
  tools cannot be called, a typed image path stays text, `/image`, `/paste`, `/resume` and `/tools`
  are not available, and compression stays on the session's server, also when it fails.
- It costs the user's own settings and the classic REPL, and takes a key only as an argument.
- A typed `/model <name>` in such a session can move it to the user's configured endpoint.
- With a hostname as server address, Hermes sends an existing key named after the domain to it
  (`llm.example.com` gets `EXAMPLE_API_KEY`, `_host_derived_api_key` in
  `hermes_cli/runtime_provider.py`; read in the code, not measured).
- A `providers:` entry in the user's config keeps everything, but the user's `fallback_providers`
  answer when the local server is down.
- A profile of Hangar's own is parked by a gateway that started while only one profile existed.

> [!warning] Contradiction
> [[local-adapter-measurement]] found that `--base-url` is not passed on. That holds for the classic
> REPL (`_CHAT_PASSTHROUGH` in `hermes_cli/main.py`); with `--ignore-user-config` the launch goes
> through `launch_gateway_chat`, which sends it with `session.create`.

## Significance for Hangar
[[0022-models-and-local-llm-servers]] (amendment "Hermes Agent by its arguments"),
[[local-models-per-agent]].
