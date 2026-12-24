---
title: "Measurement: broken answers in Claude Code's stream"
type: source
tags: [claude-code, openrouter, llama-cpp, hangar-note, measurement, windows]
sources: []
raw: raw/2026-12-24-claude-broken-stream-measurement.md
retrieved: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
---

# Measurement: broken answers in Claude Code's stream

What `--output-format stream-json --include-partial-messages` shows when the provider breaks off.
Fake provider on 127.0.0.1 (`raw/2026-12-24-claude-broken-stream-measurement.md`).

## Key points
- **Claude Code 2.1.357 reports a broken answer as a success.** The broken text stays in the stream and
  the second try comes behind it; one asked without a stream is only in the `assistant` line.
- **One `assistant` line per content block**, not per message, with exactly the block's deltas. Streamed
  text without such a line is not part of the answer.
- **`result` holds only the last part** after `max_tokens`, so it is no measure for the whole.
- After `max_tokens` the program lets the model go on, three times at most, then ends with
  `max_output_tokens`. After a refusal it asks for another answer and puts it behind the refused one.
- llama.cpp's server refuses a prompt that does not fit from b6800 on (source). Older ones may cut it
  silently: up to b6100 by default, b6300 to b6700 with `--context-shift`.
- OpenRouter's account defaults can shorten a prompt or search the web with it; a request can switch both
  off unless the account forbids it. 403 is a block, not a missing sign-in (documentation).

## Used by
- [[0052-ai-in-a-note]]
