# Claude Code: managed settings, precedence and CLAUDE_CONFIG_DIR (read 2026-12-05)

Read from https://code.claude.com/docs/en/settings and
https://code.claude.com/docs/en/managed-settings.md on 2026-12-05 (Claude Code docs, version not
stated on the pages; the research machine runs 2.1.337).

## Where managed settings lie (managed-settings.md, "Deploy a managed settings file")
- macOS: `/Library/Application Support/ClaudeCode/managed-settings.json`
- Linux and WSL: `/etc/claude-code/managed-settings.json`
- Windows: `C:\Program Files\ClaudeCode\managed-settings.json`
- "File-based: `managed-settings.json`, an optional `managed-settings.d/` directory, and
  `managed-mcp.json` in the system directory". "Claude Code doesn't read the legacy Windows path
  `C:\ProgramData\ClaudeCode\managed-settings.json`."
- "Managed settings files, `managed-settings.d/*.json` and `managed-settings.json` merged
  together" is one step of the combination order; MDM policies, the Windows registry (HKLM) and
  server-managed settings from the claude.ai console are other managed sources and are not files.

## Precedence (settings.md, "Settings precedence")
Highest first: managed settings, command line (`--settings`), project local
(`.claude/settings.local.json`), shared project (`.claude/settings.json`), user
(`~/.claude/settings.json`). "A key set at a higher level overrides the same key set lower down."
"Nothing in your own settings files or `--settings` overrides a managed key."

## CLAUDE_CONFIG_DIR (settings.md)
"On Windows, `~/.claude` means `%USERPROFILE%\.claude`. To keep the home-directory files somewhere
else, set `CLAUDE_CONFIG_DIR`; Claude Code then stores your settings, session history, and plugins
there instead." `~/.claude.json` is "a fifth file ... that it writes for itself" (account details,
MCP servers, per-project state, global config keys).
