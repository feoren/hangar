# npm shims on Windows: which ones start Node.js, and what a running process sees of PATH

Measured 2026-12-05 on Windows 11 (10.0.26300), by reading the files under `%APPDATA%\npm`
(read only, nothing run). Paths below use `%APPDATA%`.

## `%APPDATA%\npm\opencode.cmd` (package `@opencode/cli`)

Starts a native program directly, no Node.js involved:

```
@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
"%dp0%\node_modules\@opencode\cli\bin\opencode.exe"   %*
```

## `%APPDATA%\npm\codex.cmd` (package `@openai/codex`, tail of the file)

Runs a script, so it needs `node` (its own `node.exe` next to the shim if present, else `node`
from PATH). `%APPDATA%\npm\cb.cmd` (codebuff) has the same lines with `index.js`.

```
IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
```

## Microsoft documentation, retrieved 2026-12-05

Source: https://learn.microsoft.com/en-us/windows/win32/procthread/environment-variables
(page dated 2025-07-14).

- "Every process has an environment block that contains a set of environment variables and their
  values."
- "By default, a child process inherits the environment variables of its parent process."
- "To programmatically add or modify system environment variables, add them to the
  `HKEY_LOCAL_MACHINE\System\CurrentControlSet\Control\Session Manager\Environment` registry key,
  then broadcast a `WM_SETTINGCHANGE` message with lParam set to the string "Environment". This
  allows applications, such as the shell, to pick up your updates."

Reading: the block is copied when a process starts; the page names no way for a running process
to re-read the registry other than reacting to that broadcast, which Hangar does not do. Hangar
and its children therefore keep the PATH they started with (conclusion, not quoted).
