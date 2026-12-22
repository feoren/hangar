# Measurement record: Kimi Code 2.10.2 and Hangar's gate (2026-12-22)

Windows 11, Node 26.15.1, `@moonshot-ai/kimi-code` 2.10.2 installed locally into a scratch folder.
`KIMI_CODE_HOME`, `HOME` and `USERPROFILE` pointed into that folder; no account. Model: a local
probe server speaking OpenAI chat completions that returns scripted tool calls
(`KIMI_MODEL_*`), so no real model ran. `~/.kimi-code` did not exist before and after.

## Hook semantics (a Node script as the hook)

| Hook does | Result |
| --- | --- |
| exit 0, no output | `Write` and `Edit` run |
| exit 2, reason on stderr | tool not run, the model reads the reason |
| exit 0, `hookSpecificOutput.permissionDecision: "deny"` | tool not run, the model reads the reason |
| exit 1 | tool runs (fail open) |
| answers after the entry's `timeout` (5 s, answer after 8 s) | tool runs (fail open) |

- Payload: `hook_event_name`, `session_id`, `cwd`, `client_type`, `tool_name`, `tool_input`,
  `tool_call_id`. `Write`: `path`, `content`, `mode`. `Edit`: `path`, `old_string`, `new_string`.
- Tools offered to the model: `Agent`, `AgentSwarm`, `AskUserQuestion`, `Bash`, `CreateGoal`,
  `CronCreate`, `CronDelete`, `CronList`, `Edit`, `ExitPlanMode`, `FetchURL`, `GetGoal`, `Glob`,
  `Grep`, `Read`, `ReadMediaFile`, `SetGoalBudget`, `Skill`, `TaskList`, `TaskOutput`, `TaskStop`,
  `TodoList`, `UpdateGoal`, `Write`. Files are written by `Write` (also append) and `Edit`;
  `Bash` writes without a path. The experimental Tower tools were off and not measured.
- A sub-agent's `Write` runs the hook too. `AgentSwarm` did not start (swarm mode off).
- `path` arrives as the model wrote it. `~/x` is the home folder; on Windows `/tmp/x` is the
  `%TEMP%` folder, and the source (`translateShellDrivePath`) maps `/c/x`, `/c:/x` and
  `/cygdrive/c/x` to the drive.
- One `[[hooks]]` entry with an unknown `event` elsewhere in the file: no hook ran at all.
- A `config.toml` that is not valid TOML: Kimi starts anyway, without any hook.
- Hooks are reloaded while Kimi runs: the first hook call removed the entry, the next two tool
  calls ran without a hook.

## End to end: the entry as Hangar writes it, the worktree's `hangar.exe` (debug build)

The entry's command is
`@if defined HANGAR_GATE_EXE "%HANGAR_GATE_EXE%" gate-hook kimi pre-tool-use`; Kimi runs it with
`cmd.exe`. A probe server stood in for Hangar's endpoint (same route, `Content-Length`).

| Case | Result |
| --- | --- |
| endpoint denies | `Write`, `Edit` and a sub-agent's `Write` not run |
| endpoint asks | the same (the helper turns "ask" into deny) |
| endpoint allows | all run |
| interactive terminal interface (`--auto`, driven through pywinpty 3.1.2), deny / allow | blocked / run |
| neither `HANGAR_GATE_EXE` nor `HANGAR_GATE` set | all run, no request |
| `HANGAR_GATE_EXE` names a missing program | all run |
| nothing listens on the port | all run |
| Windows command read by `sh` (Git Bash, WSL) | exit 127, never 2 |
| POSIX command read by `cmd.exe` | exit 1, never 2 |

Not measured: macOS and Linux with Kimi Code, the release (GUI subsystem) build of the helper with
Kimi, a managed enterprise policy (`allowManagedOnly` in the source drops user hooks).
