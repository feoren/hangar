# Raw notes: broken answers in Claude Code's stream, 2026-12-24

Windows 11, Claude Code 2.1.357 (native program), arguments and environment as in
`2026-12-24-claude-locked-print-measurement.md` plus `--include-hook-events`,
`CLAUDE_CODE_MAX_RETRIES=2`. Fake provider on 127.0.0.1, dummy key, a proxy that refuses, a
configuration folder of its own. No request reached a real provider.

"S" is a streamed request, "P" one without a stream (always answered with `FALLBACK`). "Streamed" is
the text of all `text_delta` lines, "assistant" the text of each `assistant` line, in order.

| What the provider did | Requests | Streamed | assistant | `result` | `is_error` |
| --- | --- | --- | --- | --- | --- |
| whole answer | S | `Hello World` | `Hello World` | the same | false |
| connection ends inside a block, then whole | S S | `Half Whole answer` | `Whole answer` | `Whole answer` | false |
| connection ends inside a block, always | S S P | `Half Half ` | `FALLBACK` | `FALLBACK` | false |
| `overloaded_error` inside a block | S P | `Half ` | `FALLBACK` | `FALLBACK` | false |
| empty stream | S P | nothing | `FALLBACK` | `FALLBACK` | false |
| connection ends after a whole block | S S | `Block Whole answer` | `Block `, `Whole answer` | `Whole answer` | false |
| connection ends inside the second block | S S | `One TwWhole answer` | `One `, `Whole answer` | `Whole answer` | false |
| `max_tokens`, then whole | S S | `Part1 Part2` | `Part1 `, `Part2` | `Part2` | false |
| `max_tokens`, then an empty stream | S S P | `Part1 ` | `Part1 `, `FALLBACK` | `FALLBACK` | false |
| `max_tokens` each time | S S S S | `P1 P2 P3 P4 ` | the four parts, then an error text | error text | true |
| two text blocks in one message | S | `One Two` | `One `, `Two` | `One Two` | false |
| thinking, then text | S | `After` | one line with the thinking, one with `After` | `After` | false |
| only blanks, twice | S S | the blanks, twice | none | the blanks | false |
| no block at all, twice | S S | nothing | none | empty | false |
| `tool_use` | S S | the text after it | a `tool_use` block, then the text | the text | false |
| `refusal`, then whole | S S | `No Fine` | `No `, `Fine` | `Fine` | false |
| `refusal` each time | S S | `No No ` | `No `, `No `, then an error text | error text | true |

- There is one `assistant` line per content block, written after the block's last delta and before its
  `content_block_stop`. Its text equals the deltas byte for byte, blanks included.
- A new request starts with `message_start`, except one without a stream, which has only its
  `assistant` line.
- After a whole block, `max_tokens` or a refusal the program puts a message of its own behind the text
  ("Resume directly", "cut off mid-stream", "stopped by a safety classifier") and asks on. Only whole
  blocks are in that request.
- `max_tokens` each time: the last `assistant` line has `error: "max_output_tokens"`.

## llama.cpp (source, github.com/ggml-org/llama.cpp, cc69a1f7, 2026-12-23)

`tools/server/server-context.cpp`: a prompt of `n_ctx` tokens or more ends as
`ERROR_TYPE_EXCEED_CONTEXT_SIZE`, whatever `--context-shift` says. With `--context-shift` a growing
answer still drops the older half of the text while it is written.

## OpenRouter (documentation, read on this day)

- `docs/guides/features/plugins`: account defaults apply to every request that does not name the
  plugin; `"enabled": false` switches one off for a request; with "Prevent overrides" a request cannot.
- `docs/guides/features/message-transforms`: `context-compression` removes or truncates messages from
  the middle of the prompt; on by default for endpoints of 8,192 tokens or less; off with
  `plugins: [{"id": "context-compression", "enabled": false}]`.
- `docs/guides/features/server-tools/web-search`: the `web` plugin is deprecated but a saved setting
  still counts; server tools have settings of their own, for requests that list the tool.
- `docs/api/reference/errors-and-debugging`: 401 "Invalid credentials"; 403 "Forbidden (insufficient
  permissions, guardrail block, or moderation flag)", also for a used-up budget.

## Addendum, 2026-12-24

The llama.cpp statement above holds for cc69a1f7 only. A review of older versions found: refused in
every setting from b6800 on; cut silently up to b6100 by default and from b6300 to b6700 with
`--context-shift`.
