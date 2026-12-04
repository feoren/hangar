# LM Studio: chat template rejects a system message (owner's screenshot)

Recorded 2026-12-04 from a screenshot the owner took of a Claude Code session that Hangar started
against an LM Studio server on another computer (address set in Settings > Providers). Versions of
LM Studio and Claude Code were not visible in the screenshot.

Model: a community GGUF build `qwen3.8-27b-uncensored`.

LM Studio server log (verbatim excerpts):

```
Running Anthropic messages API on conversation with 3 messages.
Reasoning setting 'high' is not supported ... falling back to 'on'
Error rendering prompt with jinja template: ... line 106 ...
{{- raise_exception('System message must be at the beginning.') }}
```

Claude Code showed the server's answer as an API error 500 with a hint that the error is
temporary and to try again. The same error came back on the next prompt.

Claude Code footer: "Model isn't recognized · context assumed to be 1m tokens".
