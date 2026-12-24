---
title: "0052: A model answers in a note of Hangar Note"
type: decision
status: accepted
tags: [hangar-note, channel, models, local-llm, openrouter, claude-code, security, privacy]
sources: [claude-locked-print-measurement, claude-broken-stream-measurement, claude-redirect-measurement, magnitude-measurement]
created: 2026-12-24
updated: 2026-12-24
---

# 0052: A model answers in a note of Hangar Note

Status: accepted (2026-12-24).

## Context

Hangar Note wants an AI to write in a note. Hangar already knows the local model servers
([[0022-models-and-local-llm-servers]]), holds the OpenRouter key ([[0038-cloud-model-providers]])
and serves Hangar Note a proven local channel ([[0035-hangar-channel-for-hangar-note]]). "Own model
API calls" was a non-goal of Hangar. The owner asked for this feature, so the non-goal is opened for
exactly this: Hangar passes a prompt on and streams the answer back. It still has no agent,
no tool and no prompt of its own.

A note is text from outside. Whatever it says must not start anything.

## Options

- **Hangar Note calls the models itself:** a second copy of addresses, keys and model lists in
  another app.
- **Hangar answers through an agent session:** tools, hooks and a transcript for a plain answer.
- **Four additive routes on the channel:** chosen.

## Decision

**Routes** (`hangar_channel.rs`), `token`, same hello, nonce, proof and message version 1:

| Route | Request | Answer |
| --- | --- | --- |
| `chat/models` | `version` | `models` (`id`, `name`, `source`, `place`, `network`, `fit`, `loaded`, `lengthChecked`, `target`), `complete`, `truncated` |
| `chat/start` | `version`, `model`, `target`, `messages` (`role`, `content`) | `run` |
| `chat/next` | `version`, `run`, `cursor` or `null`, `waitMs` | `cursor`, `text`, `done`, then `reason`, `code` |
| `chat/cancel` | `version`, `run` | `ok` |

`version` is `1`, required in every request and in every answer that is not an error. Refusals of
these routes, beside the channel's own:

| Code | Status | When |
| --- | --- | --- |
| `bad-request` | 400 | a missing or unknown field, or one of the wrong type |
| `unsupported-version` | 400 | a `version` other than `1` |
| `invalid` | 400 | more than 64 messages or none, an empty message, a `system` message that is not the first, a last message that is not the user's, a `cursor` this run cannot be read from, `waitMs` above the limit |
| `unknown-model` | 404 | `chat/start`: no such model in a complete list |
| `unknown-run` | 404 | `chat/next`, `chat/cancel`: never started, or forgotten 30 s after the last poll |
| `target-changed` | 409 | `chat/start`: the model now goes elsewhere than `target` names; nothing was sent |
| `busy` with `retryMs` | 503 | `chat/start`: 20 starts in a minute, or 60 with a cloud model in an hour |
| `busy` without `retryMs` | 503 | `chat/start`: two answers running, 32 runs remembered, a model that is not in a list with `complete: false`, or both body slots taken; `chat/next`: four polls waiting |

- An older Hangar answers `unknown-route`; an older Hangar Note never asks.
- `id` is a hash of source and model id, so a file path used as an id never leaves Hangar.
- `fit` is `good`, `slower`, `tooLarge` or `unknown`; `unknown` for a server on another computer
  (`network: true`). `fit` and `loaded` are absent for cloud models.
- `id` stays the same when a server's address in Settings moves to another computer. Hangar Note must
  therefore read `chat/models` anew before each start and show `network` from that answer.
- `network: true` means another computer, which may also be one on the internet, and the way there may
  be plain HTTP. Hangar Note must not promise that the text stays in the person's own network.
- `complete: false`: a cloud way is still being checked (at most 3 s are waited for it).
- `truncated: true`: there are more than 100 models (`MAX_OFFERS`). The local ones at the end are left
  out, never a cloud one.
- `target`: an opaque name of where a text for this model goes (source, place and the address
  used). `chat/start` must name it as the list showed it. A local run also checks the address
  again right before it sends; if it changed, the run ends as `failed` with `unreachable` and nothing
  was sent. For Claude Code it is fixed, because it is offered only while it asks Anthropic itself. It is a truncated digest: it shows no address, but it is no secret
  from someone who can try addresses.
- `lengthChecked: true`: a prompt that does not fit ends as `too-long`. `false`: the server may cut it
  without a word, as far as is known (Llama, LM Studio, Strata, Unsloth, Magnitude); Hangar Note should warn
  before it sends a long note there.
- `reason` is `finished`, `length`, `cancelled` or `failed`, the last with `code`: `unreachable`,
  `sign-in`, `no-credit`, `rate-limited`, `too-long`, `rejected`, `outdated`, `timed-out`, `unsafe`,
  `provider`. A provider's own error text goes nowhere.
- `cursor` counts bytes of the answer. The text before it is confirmed and dropped; the same cursor
  reads the same text again, so a lost answer loses nothing.

**Limits:** `chat/start` 4 MiB (a note of 1 MiB whose line breaks and quotes double in JSON, plus
the instructions), its own two slots before the body is read, 20 a minute, with a cloud model
also 60 an hour; two runs at once, 32 remembered with the ended ones; 64
messages; four polls; 10 KiB per piece (60 KiB at worst in JSON, below Hangar Note's 64 KiB);
256 KiB waiting, then the provider is held back; 1 MiB per answer, then `length`. A run ends after
30 s without a poll, 5 min without a sign of life, 30 min in all. A used-up rate is `busy` with
`retryMs`, never more than 60000: after an hour's limit the next try may be refused again with the
rest.

**Hangar cuts nothing, and says where a server may.** A prompt that does not fit is `too-long`. Ollama
therefore goes through its own `/api/chat` with `truncate: false` and `shift: false`, never through its
OpenAI-compatible route, and a version before 0.12.6 gets no text (`outdated`). OpenRouter is told to
leave its `context-compression` and `web` plugins off, which an account can switch on for every request.
For every other local server `lengthChecked` is `false`. That includes Llama: llama.cpp's server refuses
from b6800 on, but older ones may cut silently (up to b6100 by default, b6300 to b6700 with
`--context-shift`), and Hangar does not ask for the version.

**What is offered:**

| Source | Models | Way |
| --- | --- | --- |
| Ollama | all that answer text on this server, asked again before each run | `/api/chat` |
| LM Studio, Llama, Strata, Unsloth | all of a running server | `/v1/chat/completions` |
| Magnitude | the same | `/inference/v1/chat/completions`, only a model its fresh list names |
| OpenRouter | one, the first listed of `OPENROUTER_MODELS` | with the stored key, `max_tokens` 16384 |
| Claude Code | one, `note_chat.model` in the catalog (`haiku`) | the installed program, locked |

Left out: Gemini CLI and Codex CLI ([[claude-locked-print-measurement]]); Google's smallest model
comes through OpenRouter instead. Embedding models and Ollama's cloud models are no local chat
models.

**Claude Code, locked** (`note_chat/claude.rs`): the measured switches; the messages through stdin
as a JSON array with every `@` escaped; an empty folder of Hangar's own; one Job Object or process
group per run. The start report must name no tool and no MCP server before a word counts, and a
hook, a tool or `compacting` ends the run, so a later version that behaves otherwise fails closed.
This is a second lock: with `--include-hook-events` a hook is reported once it has started, so the run
ends only after that, and a hook on SessionEnd is never seen. Telemetry, debug and recording
variables are taken out of its environment, since they would send or write the text to a second place.
What moves the model itself elsewhere closes this way, since the list would still say Claude
(`note_chat/claude/redirect.rs`, [[claude-redirect-measurement]]): a variable such as
`ANTHROPIC_BASE_URL` or `CLAUDE_CODE_USE_BEDROCK`, `NODE_TLS_REJECT_UNAUTHORIZED=0` (anybody could
answer in Anthropic's place), the same in the `env` block of `.claude.json`, or a profile of Anthropic's
tools with a `base_url` of its own. In that `env` block a telemetry, debug or recording variable and one
that moves a folder (`ANTHROPIC_CONFIG_DIR`, `APPDATA` and their like) close it too: Hangar can neither
take them out nor look where they point. The files are read again before each run. One that cannot be
read, a link in place of `.claude.json` and a folder variable that is not absolute close the way; so
Claude is missing for a person who links that file from elsewhere. Streamed text counts once the
program repeats it in its `assistant` line, one per block: it reports an answer that broke off as a success, with its second try behind the broken text
([[claude-broken-stream-measurement]]). Text left over, a different repetition or no text at all is
`provider`; an answer that came without a stream is passed on whole; going on after `max_tokens` is
left alone; a refusal ends as `rejected` at once. Not offered below 2.1.357, with such a redirect,
through a `.cmd` launcher, without a sign-in, or while administrator settings for Claude Code lie on
the computer or cannot be ruled out (checked again before each run).

**HTTP:** no redirects; local servers only at the address in Settings and without a proxy, their
key only where it was entered and only after a refusal; OpenRouter over HTTPS only.
Its 403 is `rejected` (guardrail, moderation, budget), its 401 `sign-in`; a local server's 403 stays
`sign-in`.

**Privacy:** notes, answers and keys are never logged or written to disk. Hangar's own buffers are
wiped.

## Consequences

- A cloud model costs the person money or quota. Hangar Note must say where a text goes before it
  sends one (`place`).
- A new smallest model needs a new entry in the catalog or in `OPENROUTER_MODELS`.
- The copies inside the HTTP client, the JSON reader and the pipes are not wiped.
- **Prevent overrides:** an OpenRouter account whose administrator locked a plugin can still have the
  text shortened or searched for on the web; no request can change or see that.
- A server started with llama.cpp's `--context-shift` drops the older half of the text while a long
  answer grows, although it took the whole prompt.
- An answer that broke off keeps its text in the note and ends as `provider`: the text was already
  shown and cannot be taken back.
- Claude Code adds the working folder's path, the operating system and the date to the request.

> [!question] Unverified
> Strata, Unsloth and Llama: the chat route is from their documentation only. Whether LM Studio,
> Strata, Unsloth and Magnitude refuse a prompt that is too long instead of cutting it was not
> measured (`lengthChecked: false`); Llama's refusal from b6800 on is
> read from llama.cpp's source. Claude Code settings from an organization's server cannot be seen
> beforehand. macOS and Linux were not run.

## Evidence

- [[claude-locked-print-measurement]], [[claude-broken-stream-measurement]], [[claude-redirect-measurement]], [[magnitude-measurement]], [[local-leak-measurement]].
- Tests: `note_chat/tests.rs`, `note_chat/providers/tests.rs`, `note_chat/claude/tests.rs`,
  `hangar_channel/chat_tests.rs`, each against servers and programs on this computer.
