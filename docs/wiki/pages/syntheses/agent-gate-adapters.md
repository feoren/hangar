---
title: "Agent gate adapters: how each agent CLI gets Hangar's gate"
type: synthesis
tags: [gate, hooks, team, codex, gemini, copilot, qwen, pi, omp, opencode, droid, vibe, crush, kode, goose, openclaw, cline, antigravity, kimi, catalog, helper]
sources: ["[[agent-hooks-per-session-research]]", "[[agent-hooks-remaining-agents-research]]", "[[gate-hook-helper-measurement]]", "[[codex-gate-live-measurement]]", "[[opencode-gate-live-measurement]]", "[[pi-gate-live-measurement]]", "[[copilot-gate-live-measurement]]", "[[opencode2-and-gemini-gate-findings]]", "[[opencode2-gate-live-measurement]]", "[[agent-hooks-cursor-cline-gemini-opencode2-research]]", "[[cursor-gate-live-measurement]]", "[[claude-http-hook-measurement]]", "[[mixed-team-live-measurement]]", "[[claude-repo-settings-hooks-measurement]]", "[[codex-shell-environment-measurement]]", "[[opencode-pi-project-plugins-measurement]]", "[[agent-gate-end-to-end-measurement]]", "[[kimi-gate-live-measurement]]"]
created: 2026-11-12
updated: 2026-12-22
---

# Agent gate adapters: how each agent CLI gets Hangar's gate

How Hangar's agent gate ([[team-service-v1]] step B) reaches one session of each agent CLI, so
that the CLI can be a team session ([[0008-private-and-team-sessions]]). The recipes follow
[[agent-hooks-per-session-research]] section 5 and [[agent-hooks-remaining-agents-research]]
section 2; [[gate-hook-helper-measurement]] settled the Windows start of the helper and the Codex
`-c` value. Code: `src-tauri/src/hook_recipes.rs` (recipes, pure), `gate_plugins/*.js` (the
in-process extension and plugin), `gate_service.rs` (install, folders, cleanup), `gate_hook.rs`
(helper), `agent_catalog.rs` (`HookFormat`), `agent_catalog.toml` (flags).

> [!note] What is offered
> Team-capable besides Claude Code, with the catalog's floor: **Codex CLI** 0.167.2
> ([[codex-gate-live-measurement]]), **Copilot CLI** 1.0.114 ([[copilot-gate-live-measurement]]),
> **OpenCode** 1.19.5 ([[opencode-gate-live-measurement]]) and 2.3.2 on
> ([[opencode2-gate-live-measurement]]; 2.0.0 to 2.3.1 unmeasured, `version_gap`), **Pi** 1.5.2
> ([[pi-gate-live-measurement]]), **Cursor CLI** 2026.11.19 ([[cursor-gate-live-measurement]]),
> and, each run end to end with Hangar's own endpoint ([[agent-gate-end-to-end-measurement]]):
> **Gemini CLI** 0.74.1, **Qwen Code** 0.27.2, **Droid** 1.38.1, **Mistral Vibe** 3.2.7,
> **Crush** 1.1.0, **Oh My Pi** 19.8.8, **Kode** 2.2.1, **Goose** 1.64.0, **OpenClaw** 2026.12.17
> and **Cline CLI** 3.0.77. Droid 0.174.0 passes headless but is below the floor: its terminal
> interface refuses the dummy key, so it could not be measured.
>
> **Antigravity CLI** has its recipe (`measured = false`): only headless `-p` was run, not the
> terminal interface.
>
> macOS and Linux are [UNVERIFIED] for every agent of the second group.

### Kimi Code: only with the person's switch

**Kimi Code** 2.10.2 takes hooks only from its own `config.toml`, so it is offered only while the
person has switched Hangar's entry on in Settings ([[0050-kimi-gate-entry]],
[[kimi-gate-live-measurement]]). Code: `src-tauri/src/kimi_hook.rs`.

### Not offered, and why

| CLI | Reason (measured unless marked) |
| --- | --- |
| Aider | no official hook before an edit. Wrapping its internals through `PYTHONPATH` and `sitecustomize` stopped writes in a measurement; it depends on private functions [owner's decision] |
| Kiro | hooks only through an agent definition that replaces the person's own [owner's decision] |
| ForgeCode | no hook that can stop an edit |
| Amp | loads a project plugin, but a real run needs an account; `tool.call` never seen [UNVERIFIED] |
| Hermes Agent | the agent runs in one gateway process per profile whose environment is frozen: a session's plugin and token would miss or leak into other sessions |

## Shape

- **Data-driven.** Each catalog entry names its `hook_format`; `Capabilities::gate()` needs
  `pre_edit_block`, `per_session_config`, `measured` and a format. No code names a program; a
  format is a `HookFormat` variant with its recipe.
- **Only what works on this machine.** `ProfileView.teamCapable` and the Team check of
  `create_session` both use `Capabilities::team_ready` (`manager.rs`, `team_ready`): the catalog
  data, the installed version at or above the catalog's `min_version` (from the version query of
  [[0003-program-versions]] and its cache; an unknown version does not count), and no
  administrator's system settings that the session's file would replace (Qwen Code:
  the variable already set in Hangar's own environment, or the default file present:
  `C:\ProgramData\qwen-code\settings.json` from its docs, `/etc/qwen-code/settings.json` and
  `/Library/Application Support/QwenCode/settings.json` by analogy [UNVERIFIED]). Floors:
  the versions in the note above. For OpenCode
  an `OPENCODE_CONFIG_CONTENT` already in Hangar's own environment counts like an administrator's
  settings: the session's value would take its place, so OpenCode is not offered then.
  `Capabilities::team_block` names which of these stands in the way (`TeamBlock`); the window
  lists installed agents with a fixable reason below the Team list ([[gate-rules]]).
- **Variables a child Hangar strips.** `hook_recipes::GATE_ENV_NAMES` lists every variable the
  gate sets. `child_env` always removes the token variables (`HANGAR_HOOK_TOKEN`, `HANGAR_GATE`);
  when Hangar itself inherited one of them (it runs inside a gated session), it removes the
  settings and trust variables too. Without a token they are the user's or an administrator's own
  and stay for private sessions.
- **One endpoint.** Every format ends at the same loopback endpoint and the same decision logic
  as Claude Code (`/v1/pre-tool-use`). Qwen Code calls it as an HTTP hook; the others with a
  command hook run the helper `hangar gate-hook <agent> <event>`, which turns their hook input
  into Claude Code's request and the answer back into their own format; Pi, Oh My Pi, OpenCode
  and OpenClaw run Hangar's extension inside the agent, which sends the same request itself.
- **Browser requests are refused.** An `Origin` or any `Sec-Fetch-*` header gets 403, with one
  exception on the two `/json` routes Qwen Code calls: `sec-fetch-mode: cors` alone, which
  Node's `fetch` adds. A browser never sends it without `Sec-Fetch-Site`, and a cross-origin
  POST always carries `Origin`.
- **Agents that stop waiting first.** Qwen Code lets the tool run after 60 s without an answer,
  Cline after 120 s: Hangar answers these sessions with its own deny after 55 s and 100 s
  (`PendingDecision.answerWithinSecs`, the card says so); OpenClaw blocks after 600 s and is
  answered after 570 s.
- **One time limit per tool call.** A call that names several files gets one limit for all of
  them (helper 100 s for Cline, 630 s else; in-process extensions 630 s, OpenClaw 570 s; Qwen's
  calls name one file). When it is up the call is denied; a file not asked about never counts as
  allowed.
- **An edit whose file is unknown is blocked.** A known edit tool in whose input Hangar finds no
  path is refused by the helper (second group), the `/json` route and the extensions.
- **Token only in the environment.** `HANGAR_HOOK_TOKEN` for HTTP hooks (header interpolation),
  `HANGAR_GATE=<port>:<token>` for the helper and the in-process extensions (a neutral name:
  Gemini CLI may strip names with TOKEN, KEY, AUTH, and a Codex shell environment policy with
  the default excludes on drops such names; Codex 0.172.0 has them off by default and hands hooks
  the process environment, [[codex-shell-environment-measurement]]). No file, no argument holds it (unit tests per format read every file and
  argument); the extension file is the same text for every session.
- **Session folders.** Formats that need files write them to
  `<app local data>/gate/sessions/<port>-<session>-<n>/`, one fresh folder per process start,
  created with `create_dir` (an existing folder is skipped, never reused), files with
  `create_new`; on Unix folders 0700 and files 0600.
  `LaunchGate::ended` removes them on a thread of its own (it runs under the session lock); a
  later start of the endpoint removes folders whose port no longer listens, as for the Claude Code
  launcher settings files.
  Neither cleanup follows a junction: one that is itself a session folder, or lies inside one, is
  removed as a link and its target stays (measured on Windows 11 with `mklink /J`,
  `gate_service.rs` `cleaning_up_session_folders_never_follows_a_junction`; Rust's
  `remove_dir_all` does not descend into reparse points).
- **Arguments before the user's.** `GateLaunch.prepend` puts global options before the profile's
  arguments, because Codex's may start with a subcommand (`resume --last`).
- **Conflicts.** A profile that already sets `QWEN_CODE_SYSTEM_SETTINGS_PATH` gets no gate (`ProfileSettings`), as Claude Code with its own
  `--settings`. Copilot plugin folders add up and never conflict. A Codex profile or resume
  argument `-c`/`--config` that sets `hooks` or `hooks.PreToolUse` conflicts: it names the key of
  Hangar's layer and, coming later, would replace it [UNVERIFIED last wins, so treated as a
  conflict]. Pi `-e` extensions add up and never conflict; Oh My Pi conflicts with the user's
  `--trusted-extension` (refused next to `-e`), OpenCode with a profile's
  `OPENCODE_CONFIG_CONTENT`, Droid with the user's own `--settings`. A variable counts whether
  the profile keeps it plain (`env`) or in the keychain (`secret_env`). Start arguments that
  would take the gate away conflict too: Qwen `--safe-mode`, `--bare`, `--sandbox`; Gemini
  `--skip-trust`, `--sandbox` or `GEMINI_SANDBOX`; Crush `--clean`, `--cwd`, `--host`;
  Antigravity `--server`; Kode `--cwd`; Cline `--cwd`, `--config`, `--data-dir`, `--zen`,
  `--acp`; OpenClaw anything but its local mode, and `--profile`, `--dev`, `--container`.

> [!note] Shell commands
> Since [[0010-command-guard]] Claude Code's matcher also names `Bash` and `PowerShell`; the Pi
> extension sends `bash` as `Bash` and `powershell` as `PowerShell`, the OpenCode 1.x plugin
> `bash` and the OpenCode 2.x plugin `shell` as `Bash` (on Windows as `Shell`) with its `workdir`,
> each with `tool_input.command` ([[shell-tool-input-shapes]], [[opencode2-gate-live-measurement]]).
> A command over 128 KiB is cut on a whole character and sent with `tool_input.command_chars`,
> its whole length, so the card can count what it does not show; a known shell tool whose
> `command` is there but no text is sent as `null` and blocked by the endpoint (fail closed).
> The other recipes, Codex's included, still match edit tools only; the reasons are in the ADR.

## Recipe per CLI

| CLI | Format | What the start gets | Edit tools |
| --- | --- | --- | --- |
| Qwen Code | `qwen_system_settings` | env `QWEN_CODE_SYSTEM_SETTINGS_PATH=<folder>/qwen-settings.json`, `HANGAR_HOOK_TOKEN` | matcher `^(write_file\|edit\|notebook_edit)$` |
| Gemini CLI | `gemini_project_settings` | worktree `.gemini/settings.json`, env `GEMINI_CLI_TRUST_WORKSPACE=true`, `HANGAR_GATE` | matcher `write_file\|replace` |
| Copilot CLI | `copilot_plugin` | argv `--plugin-dir <folder>/copilot-plugin` first, `HANGAR_GATE` | matcher `edit\|create\|apply_patch` |
| Codex CLI | `codex_config_flags` | argv `--dangerously-bypass-hook-trust -c hooks.PreToolUse=[...]` first, `HANGAR_GATE` | matcher `apply_patch` |
| Pi | `pi_extension` | argv `-e <folder>/hangar-gate.ts` first, `HANGAR_GATE` | `write`, `edit` in the extension |
| Oh My Pi | `omp_extension` | argv `-e <folder>/hangar-gate.ts` first, `HANGAR_GATE` | `write`, `edit`, `ast_edit` in the extension |
| OpenCode 1.x | `opencode_plugin` | env `OPENCODE_CONFIG_CONTENT={"plugin":["file:///<folder>/hangar-gate.ts"]}`, `HANGAR_GATE` | `write`, `edit`, `multiedit`, `patch`, `apply_patch` in the plugin |
| OpenCode 2.x | `opencode_plugin` (version 2.0.0 or later) | argv `--standalone` first, env `OPENCODE_CONFIG_CONTENT={"plugins":["file:///<folder>/hangar-gate"]}` (folder with `index.ts`), `HANGAR_GATE` | `write`, `edit`, `multiedit`, `patch`, `apply_patch` and the shell tool `shell` in the plugin |
| Droid | `droid_settings` | argv `--settings <folder>/droid-settings.json` first, `HANGAR_GATE` | matcher `Edit\|Create\|ApplyPatch` |
| Cursor CLI | `cursor_plugin` | argv `--plugin-dir <folder>/cursor-plugin` first, `HANGAR_GATE` | matcher `Write\|Delete` |
| Mistral Vibe | `vibe_hooks` | argv `--add-dir <folder>/vibe` first (with `.vibe/hooks.toml`), `HANGAR_GATE` | `write_file`, `edit`, `search_replace` |
| Crush | `crush_plugin` | worktree `.crush/plugins/hangar-gate/`, env `CRUSH_CLIENT_SERVER=0`, `HANGAR_GATE` | `write`, `edit`, `multiedit`, `download`, `lsp_replace_symbol`; `lsp_rename` blocked |
| Antigravity CLI | `antigravity_hooks` | argv `--no-server --add-dir <folder>/agy` first (with `.agents/hooks.json`), `HANGAR_GATE` | matcher `write_file\|edit_file` |
| Kode | `kode_plugin` | argv `--plugin-dir <folder>/kode` first, `HANGAR_GATE` | matcher `Write\|Edit\|MultiEdit\|NotebookEdit` |
| Goose | `goose_plugin` | worktree `.agents/plugins/hangar-gate/`, `HANGAR_GATE`, `PATH` with Git's `bin` where it held no `sh` | every tool; the endpoint passes the others |
| OpenClaw | `openclaw_plugin` | env `OPENCLAW_CONFIG_PATH=<folder>/openclaw/session.json`, `OPENCLAW_STATE_DIR`, `OPENCLAW_INCLUDE_ROOTS`, `HANGAR_GATE` | `write`, `edit`, `apply_patch`, shell `exec` in the plugin |
| Cline CLI | `cline_hook` | worktree `.cline/hooks/PreToolUse.mjs`, env `CLINE_SESSION_BACKEND_MODE=local`, `CLINE_TRUST_WORKSPACE=1` (conditions below), `HANGAR_GATE` | every tool; the endpoint passes the others |

- **Qwen Code.** The settings file has Claude Code's shape: `hooks.PreToolUse` with one `http`
  hook to `http://127.0.0.1:<port>/v1/pre-tool-use/json`, `timeout` 660, header
  `Authorization: Bearer ${HANGAR_HOOK_TOKEN}`, `allowedEnvVars`; `UserPromptSubmit` to
  `/v1/user-prompt-submit/json` for context. `notebook_edit` names its file in `notebook_path`. The `/json` routes answer "no decision" with `{}`
  instead of the empty body Claude Code gets, because Qwen reads a body only as JSON; decisions
  carry `hookSpecificOutput.hookEventName`. Content type is always `application/json`.
- **Gemini CLI.** `hooks.BeforeTool`, one `command` hook named `hangar-gate`, `timeout` 660000 ms,
  command `& '<exe>' gate-hook gemini before-tool` (PowerShell on Windows) or
  `"<exe>" gate-hook gemini before-tool` elsewhere, in the worktree's `.gemini/settings.json`.
  Offered only when all hold (`gemini_trust.rs`): the project has no settings file of its own
  there; the person already trusts the main folder in Gemini or switched folder trust off; no
  settings file switches hooks off or disables `hangar-gate`. A file that cannot be read counts
  against the gate. With `--skip-trust` the project's hooks never run, without a word.
- **Copilot CLI.** `plugin.json` (`name` `hangar-gate`, `hooks` = `hooks.json`) and `hooks.json`
  (`version` 1, `preToolUse` with `exec` = the Hangar executable, `args` =
  `[gate-hook, copilot, pre-tool-use]`, `timeoutSec` 660). No shell, so the path needs no quoting.
  Through npm's `copilot.cmd` the folder must pass the cmd.exe check, else `Launcher`.
- **Codex CLI.** `-c` value with TOML literal strings:
  `hooks.PreToolUse=[{matcher='apply_patch',hooks=[{type='command',command='<cmd>',timeout=660}]}]`
  where `<cmd>` is `"<exe>" gate-hook codex pre-tool-use` (quoted path), or the bare path when
  Codex starts through a cmd.exe launcher, which must not get `"`; a path that would need quotes
  there means `InstallPath`. A path with `(`, `)` or `@` is refused for cmd.exe even quoted. The
  matcher is unanchored for the same reason (`^` does not survive cmd.exe); no other Codex tool
  name contains `apply_patch`. The bypass flag is left out when the user's arguments carry it
  (Codex refuses it twice).
- **Pi and Oh My Pi.** One extension file (`gate_plugins/core.js` plus `pi.js`, plain JavaScript
  that is valid TypeScript, no dependency): a `tool_call` handler for `write` and `edit` (Oh My Pi
  also `ast_edit`), looked up as the tool table's own keys only (`Object.hasOwn`). It reads `path`,
  `file_path`, `filePath` and a `paths` list exactly as given (no trimming), and patch text
  (`*** Begin Patch`) only in `edit`'s `input` field (Oh My Pi's `apply_patch` mode), never in file
  content. For Pi a leading `@` is dropped and `~` is the home folder, as Pi's `resolveToCwd`
  does; relative paths are resolved against `ctx.cwd`. It sends
  `tool_name` `Write` or `Edit` with `tool_input.file_path` and `cwd` to `/v1/pre-tool-use` with
  `node:http`, not `fetch`: Node's `fetch` adds `Sec-Fetch-Mode`, which the endpoint refuses as a
  browser. A deny returns `{ block: true, reason }`; an "ask" opens Pi's own confirmation when
  there is a UI and blocks otherwise; an aborted turn aborts the request (the card goes away).
  Through npm's `pi.cmd` the file path must pass the cmd.exe check, else `Launcher`. Oh My Pi's
  other `edit` modes name their files in `input` (`@@:open <path>`, the default `sloppy` mode;
  `*** Edit File:`; `# <path>` sections of `magic`) or in `edits[].rename`; the extension reads
  all of them and blocks an `edit` in which it finds no file. Oh My Pi ends a `tool_call`
  handler after 30 s: Hangar adds `--config hangar-gate.yml`
  (`extensionHandlers.toolCallTimeoutMs: 660000`). Project code under `.omp/` (extensions,
  hooks, tools, commands, or named in its settings) counts as `repoHooks`.
- **OpenCode.** The same core with `opencode.js`: a `tool.execute.before` hook for `write`,
  `edit`, `multiedit`, `patch` and `apply_patch` (measured: `write` with an absolute `filePath`).
  Paths are taken as given; patch text is read only for `patch` and `apply_patch`, from
  `patchText`, `patch` or `input`. `cwd` is the plugin context's `directory`. A deny or ask throws
  an `Error` with Hangar's reason, which OpenCode reports as the tool's failure. The plugin is
  named in `OPENCODE_CONFIG_CONTENT` as a `file://` URL (`url::Url::from_file_path`), not through
  `OPENCODE_CONFIG_DIR`: OpenCode runs an npm install of `@opencode-ai/plugin` in every
  configuration folder it starts with (measured), which reaches the registry and runs install
  scripts with the session's environment. With the inline configuration the session folder holds
  only the plugin file and the user's own plugins still load (measured).
- **Droid.** `droid-settings.json` with `hooks.PreToolUse`, matcher `Edit|Create|ApplyPatch`, one
  `command` hook `"<exe>" gate-hook droid pre-tool-use`, `timeout` 660 s.
- **Mistral Vibe.** Vibe reads `.vibe/hooks.toml` of every `--add-dir` folder. The command runs in
  Git's bash when Vibe finds one, else in PowerShell, and Hangar quotes for the one it will be.
  Tool names arrive with a namespace (`file_system.write_file`). The added folder is part of the
  agent's context and writable to it. The hook is `strict = true`: without it Vibe writes when
  the hook does not start (measured with the helper removed).
- **Crush.** A project plugin, a shell script Crush reads with its own interpreter:
  `hook add PreToolUse --matcher .. --command '"<exe>" gate-hook crush pre-tool-use' --timeout
  660 --on-error deny`; deny `{"version":1,"decision":"deny","reason":..}`. `lsp_rename` names a
  symbol and no file, so it is refused with a hint. A project cannot take the hook away: Crush
  appends the hooks of every configuration and `hook remove` reaches only its own file
  (measured with `crushrc`, four forms of `.crush.json` and a second project plugin).
- **Antigravity CLI.** Input `{cwd, toolCall: {name, args: {Path, ..}}}`; only a JSON deny with
  exit 0 blocks. The agent can edit the hook folder it was given.
- **Kode.** A plugin folder (`.kode-plugin/plugin.json`, `hooks/hooks.json`, `hooks/gate.cjs`).
  The hook command is `node "${CLAUDE_PLUGIN_ROOT}/hooks/gate.cjs"`: on Windows a command with a
  quoted program path does not run and the edit goes through without a word. Deny by exit 2 with
  the reason on stderr. The project's own hooks are added to the plugin's and any exit 2
  blocks: a project with `disableAllHooks` and an allowing hook did not get past the gate
  (measured).
- **Goose.** A project plugin whose command Goose runs with `sh -c`; without `sh` no hook runs, so
  Hangar appends Git's `bin` to the session's `PATH` or does not offer the session
  (`needsShell`). `on_failure: "block"`. Deny `{"decision":"block","reason":..}` (Claude Code's
  answer is not understood). Goose records every plugin it finds in the person's `config.yaml`
  (`plugins.<path>.enabled`), one entry per worktree; Hangar never changes that file, and a plugin
  switched off there for this worktree means no gate (`ownConfig`). Goose writes a long path as
  a YAML complex key (`? <path>`); an entry Hangar cannot read for certain counts as off.
- **OpenClaw.** The overlay `$include`s the person's `openclaw.json` (left out when there is
  none), loads Hangar's plugin and sets `agents.defaults.cwd` to the session's folder;
  `OPENCLAW_STATE_DIR` keeps the person's state. Not offered (`ownConfig`) when their file sets a
  working folder per agent, includes further files, switches plugins off, blocks or does not
  allow `hangar-gate`, or is not plain JSON with comments. A normal OpenClaw session works in
  `~/.openclaw/workspace`, not in the folder it was started in. Paths are resolved as OpenClaw
  does (`~`, `file://`, `/c/` and `/mnt/c/` on Windows); for a leading `@` both readings are
  asked. OpenClaw's two repairs of a garbled path (a trailing `</arg_value>>`, `.docodex` for
  `.docx`) are asked about as further readings.
- **Cline CLI.** `.cline/hooks/PreToolUse.mjs`; allow `{}`, deny
  `{"context":..,"overrideInput":{"path":"","hangar_denied":..}}` (`cancel` would end the run).
  Trusting a folder loads its rules, hooks and plugins, so `CLINE_TRUST_WORKSPACE=1` is set only
  when the person's `trusted-workspaces.json` names the main folder and the worktree brings no
  hooks or plugins of its own; otherwise Cline asks its own question, and does not run without
  a yes.

### Files in the worktree

Gemini CLI, Crush, Goose and Cline take hooks for one session from the project only
(`worktree_hooks.rs`): only in a worktree Hangar made (`needsWorktree`), never over a file that is
there (`projectFile`), never through a link, hidden from git by a `.gitignore` written first, no
port or token inside. Each file appears whole (temporary file, then linked into place), and the
`.gitignore` starts with `# Hangar's agent gate`. The sessions of one worktree share them; when
the last one ends, only what Hangar wrote goes. A crashed run's leftovers go at the next start.

### When the hook itself fails

| Lets the tool run | Blocks |
| --- | --- |
| Droid, Kode and Cline when the helper crashes or is missing; Qwen Code when the endpoint is gone; the other command hooks without a switch (first group, see Accepted risks) | Goose (`on_failure: "block"`), Mistral Vibe (`strict`), Crush (`--on-error deny`) |

### Sub-agents and interactive runs

Gate asked for a sub-agent's edits and the deny held: Mistral Vibe, Droid, Crush, Gemini CLI,
Goose, Qwen Code 0.30.9, Cline CLI and Oh My Pi. In Kode the gate was
asked for the sub-agent's edits and the deny held; the allowed write was then refused by Kode's
own permission prompt, which a sub-agent does not inherit a bypass for. OpenClaw's terminal in
local mode, the only mode offered, listed no `sessions_spawn` tool in the measurement, so no
sub-agent was run there. Not measured: Qwen Code 0.27.2.

The terminal interface was run for Mistral Vibe, Droid 1.38.1, Crush, Gemini CLI, Goose, both
Qwen Code versions, Oh My Pi, Kode, OpenClaw and Cline CLI. A deny given after 540 s still held,
one-shot in Droid, Mistral Vibe, Crush, Gemini CLI, Goose and Oh My Pi and in the terminal
interface in Kode.

## The helper `hangar gate-hook`

- `main.rs` branches to `gate_hook::main` before Tauri, so no window, single instance lock or
  plugin starts. The release build is a GUI-subsystem program; measured, cmd.exe, PowerShell and a
  direct start wait for it and pipe stdin and stdout.
- Input per agent: most `tool_name`, `tool_input`, `cwd` (Goose `working_dir`, Cline
  `tool_call.{name,input}` and `workspaceRoots`, Antigravity `toolCall`); Copilot CLI `toolName`,
  `toolArgs` (object or JSON string; also the snake case shape of its PascalCase events). Path keys
  `file_path`, `path`, `filePath`, `absolute_path`, `notebook_path`; any string field with
  `*** Begin Patch` (for the patch tools also one with the file lines alone, which Cline applies;
  or the whole `toolArgs` string) is read as a patch.
- Patch: every `*** Add File:`, `*** Update File:`, `*** Delete File:` and `*** Move to:` line, in
  order, without repeats, CRLF and indentation tolerated. Relative paths go to the endpoint with
  the hook's `cwd`; the endpoint resolves them and compares keys with `/` for `\`
  (`git::path_key`), so both separator styles match.
- Paths are collected without repeats (a set) and only up to 65. One request per path (at most
  64), one after the other; the first deny or ask decides. A call that names more than 64 files is
  not let through silently: it gets Hangar's "ask" with "touches more than 64 files" (a deny for
  Gemini and Codex).
- Answer: nothing and exit 0 for "go ahead". A deny is JSON on stdout:
  - Gemini `{"decision":"deny","reason":..}` with exit 0, because PowerShell turns a native exit 2
    into 0 (GUI-subsystem build) or 1 (console build, `pnpm tauri dev`;
    [[gate-hook-helper-measurement]]), and Gemini lets the tool run on any code but 0 and 2.
  - Codex `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny",..}}`
    with exit 0 and nothing on stderr. Measured live: this blocks the patch, while the same JSON
    with exit 2 and the reason on stderr counts as a failed hook and the patch goes ahead
    ([[codex-gate-live-measurement]]).
  - Copilot `{"permissionDecision":"deny","permissionDecisionReason":..}` with the reason on
    stderr and exit 2 (documented: exit 2 denies whatever stdout says; not measured).
  - Droid: Claude Code's `hookSpecificOutput` with `deny` (or `ask`, which Droid documents) and
    exit 0, nothing on stderr. Droid documents exit 2 and the JSON both as a block; the Codex
    measurement showed exit 2 together with JSON can fail open, so the JSON goes with exit 0 [not
    measured for Droid].
  Hangar's "ask" (queue full) stays an ask for Copilot and Droid and becomes a deny that says so
  for the others, which have no usable ask.
- Fails open with a line on stderr: no `HANGAR_GATE`, endpoint unreachable, a non-200 answer (an
  ended session's token gives 401), malformed input, input over 16 MiB, stdin not closed within
  the deadline (read on a thread of its own). Total wait at most 630 s (Cline 100 s), above
  Hangar's decision time and below the agent's own limit. A decision that has not come by then
  is a deny, not a failure that lets the edit through.

## New gate states

`hooksDisabled` (Qwen `disableAllHooks`, Gemini `hooksConfig`), `projectFile`,
`folderNotTrusted`, `needsWorktree`, `ownConfig` and `needsShell` name why a session of the
second group goes without the gate (above).

`GateStatus` gained `installPath` (the Hangar executable's path holds a character the agent's hook
shell would read, or needs quotes through a cmd.exe launcher) and `hookFiles` (the session folder
could not be written). The window shows both like the other states; `profileSettings` now names
"hook settings" instead of `--settings`.

Two more read the working folder's own settings before a start (`src-tauri/src/repo_hooks.rs`,
from the working folder up to the git root, plus the root checkout of a linked worktree):
`repoHooks` (Codex: the folder brings `.codex/hooks.json` or a `hooks` table in
`.codex/config.toml`; the session starts without the trust bypass and so without the gate.
OpenCode: `.opencode/plugin/`, `.opencode/plugins/`, `.opencode/tool/` or `.opencode/tools/` with an entry, or a `plugin` or `plugins`
list in `opencode.json`, `opencode.jsonc` or `.opencode/opencode.json(c)`, in the working folder
or any folder above it, past the git root. Pi: `.pi/extensions/` with an entry, or `extensions`
or `packages` in `.pi/settings.json`, of the working folder only. Both CLIs load such plugins
into the process that runs Hangar's gate, OpenCode without asking and before Hangar's, Pi after
the folder is trusted ([[opencode-pi-project-plugins-measurement]]); the session starts without
the gate) and
`repoSettings` (Claude Code: `disableAllHooks`, `allowManagedHooksOnly`, an `allowedHttpHookUrls`
without the endpoint's URLs or an `httpHookAllowedEnvVars` without the token variables; the hooks
still go in, but the gate never shows as active, [[claude-repo-settings-hooks-measurement]]).

Links in a project are never looked up when they lead off this machine (`no_links`): the walk
follows a link only when its target, judged by text, lies on a fixed local drive. A **relative**
link inside a mapped (non-fixed) drive resolves to a path on that drive and so counts as leaving
the machine too, though nothing leaves it. Consequences for a project there: no branch in the
sidebar when `.git` is such a link, no `HANGAR.md` when it is one, and a `.codex` folder or file
behind one counts as project hooks (Codex then starts without the trust bypass and without the
gate; for the send plan the config counts as unreadable, so no sending). Reasoned from the code
(`no_links::metadata`, `local_target`); not run on a mapped drive [unverified].

## Accepted risks

- **Codex trust bypass.** `--dangerously-bypass-hook-trust` applies to the whole run: repository
  and user hooks that the user never reviewed run too. Choosing a repository is not reviewing its
  hooks: a cloned repository can ship `.codex/hooks.json` or a `[hooks]` table that would then run
  unasked. So Hangar looks for project hooks first (the worktree up to its git root and the root
  checkout, which Codex reads for a linked worktree) and passes the bypass only where there are
  none; otherwise the session starts without the gate and shows `repoHooks`. A profile that passes
  the bypass itself keeps it. What remains: the user's own hooks in `~/.codex` run unreviewed
  (the user wrote them), and a project hook added while the session runs is not seen. A reviewed
  `hooks.state` trust hash would avoid the bypass altogether, but its hash is not a public
  contract.
- **Gemini workspace trust.** `GEMINI_CLI_TRUST_WORKSPACE=true` trusts the session's worktree:
  its `.env` too. It is set only for a repository whose main folder the person already trusts
  (above). Child processes of the session inherit the variable.
- **Plugins of the project in the agent's process.** OpenCode and Pi load plugins the working
  folder brings along into the same process as Hangar's gate ([[opencode-pi-project-plugins-measurement]]);
  such a plugin could remove or change `HANGAR_GATE`, patch `node:http` or run commands itself.
  Hangar therefore starts such a folder without the gate (`repoHooks`, above). As a second line
  the gate plugin reads `HANGAR_GATE` once at load: when it is gone or different at a tool call,
  shell commands are blocked and edits are still asked with the value read at load. That only
  helps where Hangar's plugin loads first (Pi's `-e`), not against OpenCode's project plugins,
  which load before it. A plugin added while the session runs, or one in the user's own plugin
  folders, is not seen; Pi with a trusted folder is detected only by the folder's files, not by
  the stored trust.
- **`HANGAR_GATE` visible to the agent.** The agent's shell commands see `HANGAR_GATE` (port and
  token), as Claude Code's see `HANGAR_HOOK_TOKEN` today. The token only lets that session ask the
  local gate about its own edits; it dies with the process.
- **System settings.** For Qwen Code the session's file would take the place of an
  administrator's system settings file; Hangar therefore does not offer it where such a file or
  variable is present (see above).
- **Fail open and coverage.** Each CLI lets the tool run on a hook error or timeout; shell tools
  write files without a hook path (measured with OpenCode: after two denied writes the model wrote
  the file with PowerShell). The file watcher (claims) stays the second line.
- **In-process extensions fail open by choice.** Pi blocks a tool when a `tool_call` handler
  throws, and OpenCode when `tool.execute.before` throws, so a fail-closed gate would be easy. It
  is not used: the endpoint closes connections over its limits unanswered (64 unauthenticated,
  128 known: `MAX_UNAUTHENTICATED` and `MAX_CONNECTIONS` in `src-tauri/src/gate_service.rs`) and
  answers 503, which would turn a busy moment into denied edits, and a session whose endpoint is
  gone has no way to recover. So the extension catches every error and lets the edit
  through (Pi shows a warning in its UI), like the helper and Claude Code's HTTP hook; the
  extension waits at most 630 s. Shell commands are the exception ([[0010-command-guard]]): a
  failed question, a handler error, a `command` that is no text and a `HANGAR_GATE` changed
  after load all block the command.
- **`OPENCODE_CONFIG_CONTENT` for the session.** Child processes of the OpenCode session inherit
  it, together with `HANGAR_GATE`, so an OpenCode started from its shell also loads the gate plugin
  and asks with the parent session's token while that session lives. It replaces an inline
  configuration of the user's own; Hangar therefore does not offer OpenCode where Hangar's
  environment or the profile already sets it.

## Measured and not measured

| Point | State |
| --- | --- |
| Helper reads stdin, answers on stdout, exit codes; round trip through cmd.exe, PowerShell and a direct start against a real endpoint | measured, `tests/gate_hook.rs` (debug build) and [[gate-hook-helper-measurement]] (GUI-subsystem probe) |
| Codex accepts and registers the `-c` value, also through `codex.cmd` | measured with 0.167.2 |
| Codex runs the hook on a live `apply_patch`; `HANGAR_GATE` in the hook environment; real patch text (LF, paths relative to `cwd`); a JSON deny with exit 0 stops the write, exit 2 does not | measured with 0.167.2 through `codex.cmd`, [[codex-gate-live-measurement]] (probe as hook command; the helper itself in `tests/gate_hook.rs`) |
| Gemini CLI: system settings file from `GEMINI_CLI_SYSTEM_SETTINGS_PATH` | skipped by 0.70.0 unless an administrator owns the file and its folders, [[opencode2-and-gemini-gate-findings]]; replaced by the project file |
| The second group end to end: Gemini CLI, Qwen Code, Droid, Mistral Vibe, Crush, Oh My Pi, Antigravity (headless), Kode, Goose, OpenClaw, Cline | measured, [[agent-gate-end-to-end-measurement]] |
| Copilot CLI: plugin loads from `--plugin-dir` headless and interactive (only the usual folder trust dialog), `exec` without a shell, `HANGAR_GATE` arrives, `apply_patch` with the patch string in `toolArgs`, deny (exit 2) stops the write, an empty answer lets add and update through | measured with 1.0.114, [[copilot-gate-live-measurement]] |
| Copilot CLI: `edit` and `create` tool input shapes, first release with `exec` | not measured (the model used `apply_patch` only) |
| OpenCode 2.x: 1.x plugin named in `OPENCODE_CONFIG_CONTENT` | not called by 2.3.2, a denied write went through, [[opencode2-and-gemini-gate-findings]] |
| Cursor CLI: `--plugin-dir` plugin with `preToolUse` (signed in), PowerShell hook shell through `cursor-agent.cmd`, `Write`/`Delete` with absolute `file_path`, `workspace_roots` instead of `cwd`, matcher, deny JSON with exit 0, interactive after the workspace trust question, the helper end to end | measured with 2026.11.19, [[cursor-gate-live-measurement]] |
| OpenCode 2.x: V2 plugin folder in `plugins`, `--standalone`, `execute.before` holds `write`, `edit` and `shell`, nothing installed, headless and TUI | measured with 2.3.2, [[opencode2-gate-live-measurement]] |
| OpenCode: plugin loads from `OPENCODE_CONFIG_DIR/plugins` (with an npm install there) | measured with 1.19.5, three live turns, [[opencode-gate-live-measurement]]; no longer used |
| OpenCode: plugin loads from an `OPENCODE_CONFIG_CONTENT` `file://` URL without any install, `HANGAR_GATE` and the token arrive, `write` (`filePath`) is held before it runs, a thrown deny stops it, an empty answer lets it run, the user's own plugins in `~/.config/opencode/plugins` still load | measured with 1.19.5, two live turns, [[opencode-gate-live-measurement]] |
| OpenCode: `edit`, `multiedit`, `apply_patch` argument names; merging with a `plugin` list in the user's `opencode.json` | not measured |
| Pi: `-e` loads without a trust prompt next to the user's packages, `HANGAR_GATE` and the token arrive, `write` is held before it runs, `{ block: true }` stops it | measured with 1.5.2, live process and scripted model, [[pi-gate-live-measurement]] |
| Pi: `edit` live, Hangar's "ask" in the TUI, a real model's reaction to the reason | not measured (Node test of the extension in `tests/gate_hook.rs`) |
| OpenCode 2.4.4 and Pi 1.8.0: project plugins and extensions load into the gate's process (OpenCode without asking, from every folder above, before Hangar's; Pi after trust, working folder only, after Hangar's `-e`) | measured with `debug config` and `--help`, no session, [[opencode-pi-project-plugins-measurement]] |
| Mixed team: a Claude Code and a Codex session of two people hold each other's claimed file, each through its own hook path, and the deny stops the edit; Claude Code's context names the Codex teammate's file and reservation | measured live with Claude Code 2.1.330 and Codex 0.171.0 against `hangar-server` 0.5.1, [[mixed-team-live-measurement]]; files and reservations in both directions in `tests/team.rs` |

Minimum versions are enforced from the catalog's `min_version` (see Shape). Context injection
stays off for the helper CLIs and the in-process extensions until their output shapes are
measured; Qwen Code gets it through its HTTP prompt hook.

## Mixed team: Claude Code and Codex

Owner's open point "Claude + Codex in one team project", settled on 2026-11-22.

- **Integration test** `a_claude_code_and_a_codex_session_hold_each_others_files_and_reservations`
  (`src-tauri/tests/team.rs`): two people over the in-test relay, each device with its own
  `GateService` wired to its `TeamService` as `lib.rs` wires it, both agents started from their
  shipped catalog entries. Claude Code's hooks go over HTTP from its `--settings` (there is no
  `hangar gate-hook claude`); Codex's command from its `-c` layer runs the real
  `hangar gate-hook codex pre-tool-use` through cmd.exe (`sh -c` elsewhere), with the hook inputs
  recorded live ([[codex-gate-live-measurement]], [[claude-http-hook-measurement]]). Held in both
  directions: the other person's claimed file and the area of the other person's reservation;
  the decision names the teammate (`#alice (Claude Code)`, `#bob (Codex)`) or the reservation
  (title `Fix checkout`, holder `#alice`), the agent reads it in the deny (Codex: JSON with exit
  0, nothing on stderr). An edit in one's own reservation and a file nobody claims go ahead at once. A check
  with the teammate lookup cut off fails the test.
- **Live run** ([[mixed-team-live-measurement]]): real `claude -p` and `codex exec` against
  `hangar-server` 0.5.1; both claimed-file directions held and stopped, files unchanged, Claude
  Code's context carried the Codex teammate's file and reservation.
- **Context for Codex:** none. Codex has `context_inject = false` and its start carries only the
  `PreToolUse` hook; it has no `UserPromptSubmit` and Hangar does not use its `SessionStart`
  `additionalContext` ([[team-service-v1]] section 1). A Codex session learns of a teammate's
  file or reservation only when an edit is held and denied; a reservation it has not touched yet
  stays unknown to it. Claude Code gets the teammates' files and reservations with every prompt.
- **Reservation wording** (fixed 2026-11-22): an edit inside a teammate's reservation was
  denied with the file wording ("another running session in this repository is changing the
  file", the reservation listed under "Other sessions"), although nobody changes that file; for
  Codex the deny is the only place the reservation shows. The reasons (`gate::denied_reason`,
  `rule_denied_reason`, `timeout_reason`, `full_reason`) now take the reservations apart from the
  sessions. A reservation alone reads "the file is in a task a teammate reserved", lists
  `Reserved tasks: ["Fix checkout" by "#alice"]` instead of "Other sessions" and ends "To work on
  a reserved task, ask the person who reserved it first."; an edit that meets both a claimed file
  and a reservation names both causes and both lists. Title and holder stay `gate::literal`
  JSON strings, at most three listed, the rest counted. Unit tests in `src-tauri/src/gate.rs`,
  end to end in the mixed team test above.
- **Ellipsis in names** (fixed 2026-11-22): without a display name a teammate is named by the
  shortened member id (`team_share::person_tag`, `#u_jyQLRz…`), and `gate::literal` marked
  Hangar's own ellipsis as `<U+2026>`, which agents repeated. U+2026 is now a plain name
  character: bidi-neutral punctuation, no quote, no control, not invisible, so it cannot leave
  the literal or reorder text. In a sender's own display name it can at most pretend that the
  name was cut; imitating a member tag was already possible with `#`, and the real tag from the
  verified log always follows the name. Unit tests `a_shortened_member_id_reads_the_same_*` in
  `src-tauri/src/gate.rs`.
