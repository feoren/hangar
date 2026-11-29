---
title: "ADR 0028: Hangar's own install file for Hangar Note and Hangar Drive"
type: decision
status: accepted
superseded_by:
tags: [hangar-note, hangar-drive, install, detection, release]
sources: []
created: 2026-11-29
updated: 2026-11-29
---

# ADR 0028: Hangar's own install file for Hangar Note and Hangar Drive

## Context
Hangar finds Hangar Note through the `install.json` Hangar Note writes on every start
([[0026-hangar-note-channel]]) and Hangar Drive through its registry entry
([[0024-hangar-drive-integration]]). The other direction was missing: Hangar Note and Hangar Drive
could not tell whether Hangar is installed, nor start it with one click. Hangar Note proposed the
same file the other way round; this decision records the contract Hangar writes.

## Options
1. **Registry entry or link scheme**, as Hangar Drive is found. Windows only, and a link scheme
   would be a new way into Hangar that has to be guarded.
2. **The installer writes the path.** NSIS, `.deb`, `.app` and AppImage would each need their own
   step, an AppImage has no installer at all, and a moved app would keep a stale path.
3. **Hangar writes `install.json` at every start** (chosen). One format on every platform, the
   same one Hangar Note writes, and the path is always the one that ran last.

## Decision
- **Place:** `install.json` in Tauri's `app_local_data_dir`, so the identifier comes from the
  configuration (`com.feoren.hangar`), never from code. Tauri 2.12.5 builds that folder as
  `dirs::data_local_dir().join(identifier)` unless `appDirectoriesOverride` is set, and Hangar's
  `tauri.conf.json` sets none; Tauri and Hangar both use `dirs` 7. So the file lies at:
  - Windows: `%LOCALAPPDATA%\com.feoren.hangar\install.json` (`FOLDERID_LocalAppData`)
  - macOS: `~/Library/Application Support/com.feoren.hangar/install.json`
  - Linux: `$XDG_DATA_HOME/com.feoren.hangar/install.json`, else
    `~/.local/share/com.feoren.hangar/install.json`
- **Content, contract version 1:** compact JSON
  `{"version":1,"exe":"<absolute program>","appVersion":"X.Y.Z"}`.
  - `exe` is `std::env::current_exe()`: on macOS the binary inside the bundle
    (`…/Hangar.app/Contents/MacOS/…`). Exception: a Linux AppImage runs from a mount point under
    `/tmp/.mount_*` that disappears when Hangar quits, so there `exe` is the image file
    (`APPIMAGE`), but only when the running executable lies inside an absolute `APPDIR` other
    than `/`, the check [[0013-linux-release|ADR 0013]]'s `appimage_fixes`
    makes before it trusts those variables. A relative path is never written (readers refuse
    one); a path that is not valid Unicode cannot be written as JSON and is logged instead.
  - `appVersion` is Tauri's package version without SemVer build metadata: release builds carry
    the build number after `+` ([[0002-version-scheme|ADR 0002]]), so `0.18.0+860`
    becomes `0.18.0`. A pre-release part would stay.
  - Readers ignore unknown fields; a later field does not change `version`.
- **Writing:** at the start (`setup`, right after the exit marker), through `persist::write_atomic`
  (a unique temporary file in the same folder, `sync_all`, rename; owner-only modes on Unix), and
  only when the file does not already hold exactly these bytes. A missing, foreign, damaged or
  oversized (more than 16 KiB) file is replaced. Every failure is logged as one line and the start
  goes on.
- **Release builds only** (`install_file::WRITES`, `!cfg!(debug_assertions)`, like
  `single_instance::ENFORCED`). Debug builds run next to the installed Hangar and would point the
  other apps at `target/debug/hangar.exe`. A release build started with another identifier (the
  preview configuration) writes into its own folder and so never touches the installed app's file.
- **Uninstall:** the file stays behind. No uninstaller removes it; readers check that `exe`
  exists before they offer or start Hangar, as Hangar does for Hangar Note's file.
- **Trust:** the file is information, never a permission. Any program of the same user can write
  it; readers start only an existing absolute local program, as in [[0026-hangar-note-channel]].
- Code: `src-tauri/src/install_file.rs` (`program`, `app_version`, `content`, `write_if_changed`,
  `record`, `record_at_start`), called from `src-tauri/src/lib.rs`.

## Consequences
- Hangar Note and Hangar Drive can offer "Open in Hangar" as soon as Hangar ran once after this
  version; before that, and after a dev-only use, they see no Hangar.
- A moved or updated Hangar corrects the file at its next start; the file is rewritten only when
  the path or the version changes, so a normal start writes nothing.
- A stale file after an uninstall is harmless: its program no longer exists.

## Evidence
- Tauri 2.12.5 source, `src/path/desktop.rs` (`app_local_data_dir`) and `src/path/mod.rs`
  (`app_dir`, `app_directory_override`); `tauri` 2.12.5 depends on `dirs` 7. `dirs` 7.0.0
  `src/win.rs`, `src/mac.rs`, `src/lin.rs`: `data_local_dir` is `FOLDERID_LocalAppData`,
  `~/Library/Application Support`, `$XDG_DATA_HOME` or `~/.local/share`.
- Unit tests in `src-tauri/src/install_file.rs`, test folders under `tests/.tmp/`: content and
  field names, build number dropped, written into a new folder with no temporary file left, the
  same content not written again (modification time unchanged), another program, version, foreign
  or oversized file replaced, relative program refused, nothing written for a debug build, the
  AppImage image file instead of its mount point and the cases where the variables are not
  trusted.

> [!question] Unverified
> Not seen live: the file written by an installed release build on Windows, macOS and Linux (only
> the code path and the unit tests ran). On macOS, an app started from a quarantined download can
> run from a randomized App Translocation path; `current_exe` would then name that path until the
> app is moved to `/Applications`. Not tested.
