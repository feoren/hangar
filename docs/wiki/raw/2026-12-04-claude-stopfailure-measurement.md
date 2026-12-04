# Measurement: Claude Code's `StopFailure` hook input after a failing API server

- Date: 2026-12-04
- Platform: Windows 11 Pro 10.0.26300, x64
- Claude Code: 2.1.337 (`claude --version`)
- Mode: print mode (`claude -p`), one prompt per run
- Paths below are masked: `<probe>` is the test folder `tests/.tmp/stopfailure` inside a Hangar
  checkout, `<work>` its `work` subfolder. Session and prompt ids are shortened.
- Claude Code's own text contains an em dash (U+2014); the project's text rules forbid that
  character, so it is written here as the JSON escape `\u2014`, which JSON decodes to the same
  string.

## Setup

A mock server on 127.0.0.1 (Python 3, `ThreadingHTTPServer`, `<probe>/mock.py`):

- `POST /v1/messages` answers with a fixed HTTP status and an error body; `POST /hook` appends
  the request body to `<probe>/hooks.jsonl` and answers `200 {}`; every request is logged with
  its time and size to `<probe>/requests.log`.
- Error text (as LM Studio words a chat template that fails, shortened):
  `Error rendering prompt with jinja template: "Error: System message must be at the beginning.". This is usually an issue with the model's prompt template. If you are using a popular model, you can try to search the model under lmstudio-community, which will have fixed prompt templates.`
- Run 1: port 47811, HTTP 500, body `{"error": "<text>"}` (LM Studio's shape).
- Run 2: port 47812, HTTP 400, body `{"type":"error","error":{"type":"api_error","message":"<text>"}}`
  (Anthropic's shape). The hook still posts to port 47811.

Settings (`<probe>/settings.json`), http hooks on `StopFailure`, `Stop` and `UserPromptSubmit`:

```json
{
  "hooks": {
    "StopFailure": [
      { "hooks": [ { "type": "http", "url": "http://127.0.0.1:47811/hook", "timeout": 5 } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "http", "url": "http://127.0.0.1:47811/hook", "timeout": 5 } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "http", "url": "http://127.0.0.1:47811/hook", "timeout": 5 } ] }
    ]
  }
}
```

Command (Git Bash, in `<work>`, with an empty configuration folder so no user setting, hook or
login takes part):

```
env -u ANTHROPIC_API_KEY CLAUDE_CONFIG_DIR="<probe>/config" \
  ANTHROPIC_BASE_URL=http://127.0.0.1:47811 ANTHROPIC_AUTH_TOKEN=test \
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 \
  claude -p "say hi" --model claude-sonnet-4-5 --setting-sources user --strict-mcp-config \
  --settings "<probe>/settings.json" --output-format json
```

Run 2 the same with `ANTHROPIC_BASE_URL=http://127.0.0.1:47812`.

## Run 1: HTTP 500, LM Studio's shape

Duration 2 min 57 s, exit code 1. Request log:

```
21:27:55 POST /hook 609 bytes
21:27:55 POST /v1/messages?beta=true 94464 bytes
21:27:56 POST /v1/messages?beta=true 94464 bytes
21:27:57 POST /v1/messages?beta=true 94464 bytes
21:27:59 POST /v1/messages?beta=true 94464 bytes
21:28:04 POST /v1/messages?beta=true 94464 bytes
21:28:14 POST /v1/messages?beta=true 94464 bytes
21:28:33 POST /v1/messages?beta=true 94464 bytes
21:29:07 POST /v1/messages?beta=true 94464 bytes
21:29:40 POST /v1/messages?beta=true 94464 bytes
21:30:19 POST /v1/messages?beta=true 94464 bytes
21:30:52 POST /v1/messages?beta=true 94464 bytes
21:30:52 POST /hook 1070 bytes
```

Hook bodies (first `UserPromptSubmit`, then `StopFailure`; no `Stop`):

```json
{"session_id":"5ab90378-…","transcript_path":"<probe>\\config\\projects\\…\\5ab90378-….jsonl","cwd":"<work>","prompt_id":"31dd713d-…","permission_mode":"default","hook_event_name":"UserPromptSubmit","prompt":"say hi"}
{"session_id":"5ab90378-…","transcript_path":"<probe>\\config\\projects\\…\\5ab90378-….jsonl","cwd":"<work>","prompt_id":"31dd713d-…","hook_event_name":"StopFailure","error":"server_error","last_assistant_message":"API Error: 500 {\"error\":\"Error rendering prompt with jinja template: \\\"Error: System message must be at the beginning.\\\". This is usually an issue with the model's prompt template. If you are using a popular model, you can try to search the model under lmstudio-community, which will have fixed prompt templates.\"}. This is a server-side issue, usually temporary \u2014 try again in a moment. If it persists, check your inference gateway (127.0.0.1:47811)."}
```

Print mode result (excerpt): `"is_error":true`, `"terminal_reason":"api_error"`,
`"api_error_status":500`, `"result"` the same text as `last_assistant_message`.

## Run 2: HTTP 400, Anthropic's shape

Duration 1.8 s. Six requests to `/v1/messages` within one second (two body sizes, 94 464 and
134 492 bytes), then one hook. Hook body (`StopFailure`, no `Stop`):

```json
{"session_id":"24e43518-…","transcript_path":"…","cwd":"<work>","prompt_id":"5d4327a4-…","hook_event_name":"StopFailure","error":"unknown","last_assistant_message":"API Error: 400 Error rendering prompt with jinja template: \"Error: System message must be at the beginning.\". This is usually an issue with the model's prompt template. If you are using a popular model, you can try to search the model under lmstudio-community, which will have fixed prompt templates."}
```

## Not measured

- `error_details`: absent in both runs. Rate limits (429), authentication errors and the
  interactive mode were not run.
- A real LM Studio server: the mock only copies the error text the user saw.
