# Reading: Codex CLI token usage in rollout files (2026-12-05)

Source: measurements of a previous working session of this project (hand-over to this one), Codex
CLI 0.174.0 on Windows 11, not re-measured when the note was written. Keys and shapes only.

## Rollout records

- `token_count` is an `event_msg`; its numbers sit in `payload.info`:
  - `total_token_usage`: cumulative for the conversation,
  - `last_token_usage`: for the latest response.
- The model is in `turn_context.model`.

## Tying a Hangar session to a rollout

- Uncertain. Hooks need a trust bypass. `logs_2.sqlite` is an internal store, not a contract.
- Idea, not verified: `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`. Measured: `codex exec` writes its value
  as `originator` in `session_meta`. Open: whether the TUI uses it too, and whether the backend
  accepts a foreign `originator` header without side effects.

## Gemini CLI

- Documented telemetry with `GEMINI_TELEMETRY_OUTFILE` and a `session.id`. Gemini CLI was not
  installed, so nothing was measured.
