# Raw notes: what sends Claude Code to another address, 2026-12-24

Windows 11, Claude Code 2.1.358 (native program), arguments as in
`2026-12-24-claude-locked-print-measurement.md` plus `--include-hook-events`. Fake provider on
127.0.0.1 that answers 400, dummy key or dummy token, a proxy that refuses, and home, `APPDATA` and
`CLAUDE_CONFIG_DIR` in folders of their own. No request reached a real provider. "Note" says whether the
fake provider received the text of the note; "signed in" is `loggedIn` of `claude auth status`.

| Set | Signed in | Note |
| --- | --- | --- |
| nothing but a key | yes | no |
| `ANTHROPIC_BASE_URL` | yes | yes |
| `%APPDATA%\Anthropic\configs\default.json` with `base_url` | yes | yes |
| the same as `other.json`, named in `active_config` | yes | yes |
| the same as `p1.json` with `ANTHROPIC_PROFILE=p1` | yes | yes |
| the same below `ANTHROPIC_CONFIG_DIR` | yes | yes |
| `default.json` with `base_url`, beside `ANTHROPIC_API_KEY` | yes | no |
| `default.json` with `base_url`, beside `ANTHROPIC_BASE_URL` with the official address | yes | no |
| `default.json` without `base_url` | yes | no |
| the profile below `~/.config/anthropic` (Windows) | no | no |
| `env` with `ANTHROPIC_BASE_URL` in `$CLAUDE_CONFIG_DIR/.claude.json` | yes | yes |
| the same, beside the variable with the official address | yes | yes |
| the same in `$CLAUDE_CONFIG_DIR/.config.json` | yes | yes |
| the same in `~/.claude.json`, `CLAUDE_CONFIG_DIR` not set | yes | yes |
| the same in `~/.claude.json`, `CLAUDE_CONFIG_DIR` set | yes | no |
| `env` below `projects.<folder>` of `.claude.json` | yes | no |
| `env` in `settings.json` (`--setting-sources ""`) | yes | no |
| `CLAUDE_CODE_CUSTOM_OAUTH_URL` with a key | no | no |
| `USE_LOCAL_OAUTH=1` and `CLAUDE_LOCAL_OAUTH_API_BASE` with a key | yes | no |
| `env` with `ANTHROPIC_CONFIG_DIR` in `.claude.json`, a profile with `base_url` there | yes | yes |
| `env` with `APPDATA` in `.claude.json`, such a profile below it | yes | yes |
| the same profile, not named anywhere | no | no |
| `env` with `USERPROFILE` and `HOME`, a `.claude.json` with `ANTHROPIC_BASE_URL` there | yes | no |
| `env` with `CLAUDE_CONFIG_DIR`, the same | yes | no |
| `CLAUDE_CONFIG_DIR=../rel`, the same below the working folder's parent | yes | yes |
| `USERPROFILE` elsewhere than the account's folder, the same there | yes | yes |
| `ANTHROPIC_BASE_URL` to a self-signed HTTPS server | yes | no |
| the same with `NODE_TLS_REJECT_UNAUTHORIZED=0` | yes | yes |
| the same with `NODE_TLS_REJECT_UNAUTHORIZED=false` | yes | no |

The two OAuth rows ran with a key, not with a stored sign-in. The place and the fields of a profile are
from the documentation: https://platform.claude.com/docs/en/manage-claude/wif-reference (2026-12-24).
