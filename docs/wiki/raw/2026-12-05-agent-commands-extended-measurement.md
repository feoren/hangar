# Measurement: slash command tables of Claude Code 2.1.337 and Codex CLI 0.174.0

Date: 2026-12-05. Platform: Windows 11 Pro (build 26300), Git Bash. Only the installed
executables were searched for strings (a short Python script over the file bytes); no session was
started, no command was typed and no model was called. Paths are masked: `%USERPROFILE%` for the
home folder, `%APPDATA%\npm` for npm's global folder.

## Installed versions

```
$ claude --version
2.1.337 (Claude Code)
$ codex --version
codex-cli 0.174.0
```

Claude Code: native executable in `%USERPROFILE%\.local\bin`. Codex: npm package, executable
`@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe` under `%APPDATA%\npm`.

## Claude Code 2.1.337: command objects in the bundle

Pattern: `name:"<name>"` followed by `description:"..."` (or a getter). Commands relevant for a
running session, with the text found:

```
compact       Free up context by summarizing the conversation so far   (argumentHint: optional custom instructions)
context       Show what fills the context
usage         Show session cost, plan usage, and activity stats   (aliases cost, stats)
model         Switch model (currently <model>)   (argumentHint [model]; without it a chooser opens, local-jsx)
effort        Set the model's effort level   (argumentHint [low|medium|...|auto]; without it a chooser opens, local-jsx)
plan          Turn on plan mode or view the plan
diff          View uncommitted changes and per-turn diffs   (fullscreen: Toggle the diff panel showing uncommitted changes)
memory        Edit CLAUDE.md files and memory settings
mcp           Manage MCP servers
permissions   Manage allow and deny tool permission rules   (aliases allowed-tools)
rewind        Restore earlier code, conversation, or both   (aliases checkpoint, undo; argumentHint empty)
resume        Resume a previous session   (alias continue; argumentHint [session ID or search term])
clear         Start a new session with empty context; loops carry over, and the old one stays in /resume
status        Show version, account, model, MCP servers, and setup warnings
config        Open settings
export        Export this session to a file or clipboard   (argumentHint [filename])
hooks         View hook configurations for tool events
help          Show help and available commands
release-notes View release notes
rename        Rename the current conversation   (argumentHint [name])
tasks         View and manage this session's background work   (alias bashes)
copy          Copy the last response to clipboard
branch        Create a branch of the current conversation at this point
init          Initialize a new CLAUDE.md file with codebase documentation
doctor        (name and alias checkup only; the command object was not found by the pattern)
```

Not found as commands in the bundle: `review` and `security-review` (the name `security-review`
appears only in a table of bundled skill and plugin names and in a message that says it must run in
a git repository), `todos` (only an internal state-cleanup entry), and `agents`, which is marked
`(removed)` and `isHidden:!0`. Ending or reconfiguring commands seen: `logout`, `theme`, `tui`,
`keybindings`, `install`, `upgrade`, `voice`, `terminal-setup` (not found by the pattern).

## Codex CLI 0.174.0: popup descriptions and help

The slash command descriptions sit side by side in one string table of the executable:

```
choose what model and reasoning effort to use          (/model)
choose what Codex is allowed to do                     (/permissions, also in the welcome hints)
review my current changes and find issues              (/review, also in the welcome hints)
rename the current thread
start a new chat during a conversation                 (/new)
resume a saved chat                                    (/resume)
fork the current chat
create an AGENTS.md file with instructions for Codex   (/init, also in the welcome hints)
summarize conversation to prevent hitting the context limit   (/compact)
switch to Plan mode                                    (/plan)
show git diff (including untracked files)              (/diff)
mention a file                                         (/mention, opens a file chooser)
show current session configuration and token usage     (/status)
list MCP tools; /mcp verbose or /mcp login <name> [--environment <id>]   (/mcp)
export the conversation as markdown
clear the terminal and start a new chat                (/clear)
log out of Codex / exit Codex
```

A second string run holds the command names in order: `... setup-default-sandbox import rename new
archive init compact recap side btw copy export daemon rc cdp wd debug-config statusline pets
logout quit exit rollout ps stop clear test-approval ...`. The welcome text lists `/init`,
`/status`, `/permissions`, `/model` and `/review` as the first commands to try.

`codex --help` shows `review` and `resume` as subcommands as well.

## What this is not

- No command was run, so which of them take an argument or open a chooser comes from the argument
  hints and descriptions only. `/effort` and `/resume` open choosers without an argument (their
  hints are optional); `/mention` needs a file, so it is not offered.
- The Gemini CLI part of the earlier measurement (2026-11-14) is unchanged.
