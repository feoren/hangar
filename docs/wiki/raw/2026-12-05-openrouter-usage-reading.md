# Reading: OpenRouter prices and key usage, and Claude Code transcripts against OpenRouter (2026-12-05)

Source: measurements of a previous working session of this project (hand-over to this one), not
re-measured when the note was written. Numbers and shapes only; no key, no account data.

## `GET https://openrouter.ai/api/v1/models`

- Measured on 464 listed models.
- `pricing.prompt` and `pricing.completion`: US dollars per token, as a string (for example
  `"0.000003"`).
- Optional strings of the same kind: `input_cache_read`, `input_cache_write`,
  `input_cache_write_1h`.
- `"-1"` stands for routers (the price depends on the model they pick), `"0"` for `:free` models.

## Claude Code transcripts when started against OpenRouter

- `message.model` is exactly the OpenRouter id, for example `deepseek/deepseek-v4.1-flash-1017`.
- `message.usage` has the usual Anthropic fields (`input_tokens`, `output_tokens`,
  `cache_creation_input_tokens`, `cache_read_input_tokens`), but no cost field.
- Before this change Hangar counted these tokens as unpriced (the built-in table knows Claude ids
  only).

## `GET https://openrouter.ai/api/v1/key`

- Answers with `usage`, `usage_daily` (the UTC day), `usage_weekly` and `usage_monthly`, in
  credits.
- That one credit equals one US dollar was not verified.
- The values are sums for the key, over every program that uses it.
