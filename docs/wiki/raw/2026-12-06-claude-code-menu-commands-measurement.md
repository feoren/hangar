# Measurement: `/doctor`, `/login`, `/exit` in Claude Code 2.1.337 and the use of its commands

Date: 2026-12-06. Platform: Windows 11 Pro (build 26300), Git Bash. Two readings: strings of the
installed executable, and a count of the slash commands typed in local Claude Code transcripts.
No session was started, no command was typed and no model was called. Paths are masked:
`%USERPROFILE%` for the home folder.

## Installed version

```
$ claude --version
2.1.337 (Claude Code)
```

Executable: `%USERPROFILE%\.local\bin\claude.exe` (381 035 680 bytes).

## Command objects in the bundle

```
$ grep -a -o -E '.{0,160}name:"<name>".{0,260}' claude.exe   # for doctor, login, exit
```

Output, shortened to the command objects:

```
doctor: var pBo={name:"doctor",aliases:["checkup"]};function dVl(o){return o===pBo.name||pBo.aliases.includes(o)}
        function nea(){return r.DISABLE_DOCTOR_COMMAND}function GFr(){return nea()||pos(pBo)==="off"}
login:  var z2n=()=>({type:"local-jsx",name:"login",get description(){return x5t()?"Switch Anthropic accounts":
        "Sign in with your Anthropic account"},isEnabled:()=>{let e=sr();return!r.DISABLE_LOGIN_COMMAND&&...
exit:   function H9n(){return zt()?"Detach from this background session (it keeps running)":"Exit the CLI"}
        var sTs={type:"local-jsx",name:"exit",aliases:["quit"],get description(){return H9n()},immediate:!0,
        requires:{ink:!0},terminalOriented:!0,...}
```

Elsewhere in the same bundle the `/doctor` menu text reads "Health-check your setup and fix issues:
installation, unused extensions, duplicated or bloated memory files, slow hooks, updates,
permissions"; it runs as a prompt without a chooser.

## Frontmatter keys of skills and command files

```
$ grep -a -o -E 'argument-hint.{0,80}' claude.exe
argument-hint     disable-model-invocation  user-invocable  when_to_use ...
argument-hint":o().optional().describe("Placeholder text shown after the slash command name."
$ grep -a -o -E '"?user-invocable"?.{0,80}' claude.exe
user-invocable-only ...
user-invocable  when_to_use  improved_by  engines  defaultEnabled
user-invocable only (...) disabled for model invocation in settings
```

## Use of the commands

Script (Python 3): every `*.jsonl` under `%USERPROFILE%\.claude\projects`, records with
`type == "user"` and a `timestamp` from 2026-11-05 on, counting each
`<command-name>/<name></command-name>` in the message content.

```
transcript files: 2154, sessions with at least one command: 80
compact 57
model 35
login 30
doctor 11
clear 7
exit 2
context 0, usage 0, effort 0, plan 0, diff 0, memory 0, mcp 0, rewind 0, resume 0
```

`skillUsage` in `%USERPROFILE%\.claude.json` keys the person's own skills and commands by name
(`release`, a plugin's as `plugin:skill`), each with `usageCount` and `lastUsedAt`; it also holds
`doctor` (11), a built-in command that runs as a prompt.
