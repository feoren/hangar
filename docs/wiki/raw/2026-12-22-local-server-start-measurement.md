# Measurement: starting local model servers from another process (Windows 11, 2026-12-22)

Method: PowerShell `Start-Process -WindowStyle Hidden`, then the server's HTTP address polled about
every 0.7 s; afterwards only the newly started processes were ended.

- Ollama 0.40.24, `"%LOCALAPPDATA%\Programs\Ollama\ollama app.exe" hidden`: `/api/tags` answered 200
  after 5.5 s; processes `ollama app.exe` and `ollama.exe`, no main window.
- LM Studio 0.4.31, `~/.lmstudio/bin/lms.exe server start` with the app not running: `/v1/models`
  answered 200 after 8.7 s; `LM Studio.exe` processes without a main window.
- Strata 0.2.35, `strata-desktop.exe`: the window opens; its log says "Strata engine 0.1.73 is
  installed; no model is loaded yet". Port 8080 was held by another program on this machine, so the
  port itself says nothing.
- Uninstall entries (HKCU): `{44E83376-CE68-45EB-8FC1-393500EB558C}_is1` (Ollama), `Strata`,
  `MagnitudeDesktop`, each with `InstallLocation`; LM Studio's has none.
