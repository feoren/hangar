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

## Addendum 2026-11-29: sync roots and the sibling environment
Hangar Drive's security review asked all three apps of the Hangar family for three rules. Hangar
follows them as described here; [[0024-hangar-drive-integration]] and
[[0026-hangar-note-channel]] point to this section.

**Why.** A sync root is a folder Hangar Drive keeps in step with the account's other devices.
Every file in it can be replaced from any of those devices, a locally built
`target\release\hangar-note.exe` in a synced repository folder included. The install file and the
registry entry were already information only, but the program they name was started with one
click and the user's rights: one compromised device of the account would turn into code running
on this one. And a sibling started by Hangar inherited Hangar's environment, which can carry a
calling agent session's markers, a gate token, an editor's IPC handles or whatever a project's
shell added. `child_env::scrub` removes the names Hangar knows; a list of what to keep does not
need to know them.

**1. No sibling from a sync root.** Detection follows Hangar Drive's contract
(`src-tauri/src/sync_root.rs`, `verdict`, `inside`):
- The program's path is resolved first (`fs::canonicalize`), so a link or junction cannot hide
  where the program lies.
- The program's folder and every folder above it, the root of the drive or share included, is
  looked at. A folder that holds a **directory** named `.hangar-drive` is a sync root; a plain file
  by that name is not. A link or junction by that name counts by what it points to.
- Every failure counts as a sync root: a path that does not resolve, a folder that cannot be looked
  at, a dangling link as the marker. The answer only decides whether something starts, and "not
  startable" is the safe side. No running Hangar Drive is needed.
- On Windows `canonicalize` gives verbatim paths. `Path::ancestors` ends at `\\?\C:\` or
  `\\?\UNC\server\share\` (never at `\\?\UNC` or the server alone), and that root is looked at
  too; joining the marker adds a plain `\`, so nothing in it is parsed as `/` or `..`.

It applies to every start: `hangar_note::read_install` leaves out a Hangar Note in a sync root, so
`installed()` is false and Open, the quick note, the capture (`hangar_note_routing.rs` asks the
same `install()`) and the sidebar logo are not offered; the Hangar family shows "Learn more".
`hangar_drive::program` does the same for Hangar Drive on Windows, which covers `installed()`,
Open and the add-folder link (`ready_list` asks `installed()`). Right before a start,
`desktop::start_hangar_note`, `run_hangar_note_capture`, `start_hangar_drive` and
`start_drive_link` look again (`outside_sync_roots`) and refuse with `PermissionDenied`, which
reaches the window as the existing `[hangar_note_start]` or `[hangar_drive_start]`. No new UI text.

**The add-folder link on Windows.** Before, `ShellExecuteW` opened the link and the shell
started the scheme's program with Hangar's own environment and without the second look. Now
Hangar starts that program itself (`hangar_drive::add_folder` → `desktop::start_drive_link`): the
second sync root look, `sibling_app_command` with the link as the one argument, `spawn_quiet`.
That matches the registered open command `"<exe>" "%1"`. Hangar reads that command from the
registry and hands over a link only when exactly `"%1"` follows the program
(`hangar_drive::passes_only_the_link`, `DriveProgram::takes_link`); with any other form (more
arguments, an unquoted `%1`) Hangar would pass something other than the shell does, so it starts
nothing: `ready_list` treats such a Hangar Drive as not ready (no add-folder offer, no marks), and
a start that gets there anyway ends with `[hangar_drive_start]`. Open, without arguments, still
works for such a program.

**2. Hangar's own install file only from outside a sync root.** `install_file::record` writes
only when `WRITES` holds (release build) **and** the program it would name lies in no sync root;
otherwise `Outcome::SyncRoot`, nothing is read or written, a file already there stays unchanged,
and one log line says why. For an AppImage the image file is the program checked.

**3. The sibling inherits nothing of Hangar's environment** (`child_env::sibling`, used by
`desktop::sibling_app_command`):
- Windows: `env_clear`, then the user's own block from `CreateEnvironmentBlock(token, FALSE)` with
  the token of Hangar's own process (`OpenProcessToken`, `TOKEN_QUERY | TOKEN_DUPLICATE`), freed
  with `DestroyEnvironmentBlock` after the copy. Hidden per-drive entries (`=C:=…`) are skipped.
  Any failure, or an empty block, aborts the start; it never falls back to the inherited
  environment. Bindings come from the `windows-sys` feature `Win32_System_Environment` (no new
  crate; userenv.dll ships with Windows).
- Linux and macOS: only `HOME`, `USER`, `LOGNAME`, `PATH`, `TMPDIR`, `LANG`, `LANGUAGE`, `TZ`,
  `LC_*`, `DISPLAY`, `XAUTHORITY`, `WAYLAND_DISPLAY`, `XDG_*` and `DBUS_SESSION_BUS_ADDRESS`
  (`SIBLING_NAMES`, `SIBLING_PREFIXES`; each one's reason is in the code). Inside an AppImage the
  kept variables lose the image's entries first (`appimage_fixes`).
- No `scrub` runs over the sibling's command afterwards (`spawn_quiet`), since it could set an
  AppImage-fixed variable again that the list leaves out. A capture still sets nothing but its
  argv and stdin.

**Consequences of the addendum.**
- A Hangar Note or Hangar Drive built inside a synced repository is not started by Hangar any
  more; to try a local build, install it or copy it outside the sync root. A checkout of this
  repository can itself be a sync root (Hangar Drive backs up project folders; `.gitignore` lists
  `.hangar-drive/`), so the tests judge only their own folders under `tests/.tmp`
  (`sync_root::Below`).
- Known limit, Linux: Hangar Drive's add-folder link goes through `xdg-open` to the desktop
  entry `xdg-mime` names. That entry's program is not checked for a sync root, and it starts with
  the environment `child_env::scrub` cleaned (inherited minus the known names), not the sibling
  environment. Closing it needs reading the desktop entry's `Exec` line.

> [!question] Unverified
> Not seen live: that Hangar Note and Hangar Drive start and behave the same with the user's block
> instead of Hangar's environment (only the test program ran). On Linux the list leaves out
> `GTK_THEME`, `GDK_BACKEND` and WebKitGTK workarounds such as `WEBKIT_DISABLE_DMABUF_RENDERER`
> that a user may set; on macOS `__CF_USER_TEXT_ENCODING` and `SSH_AUTH_SOCK`. Whether a sibling
> needs any of them is not measured. The access rights `CreateEnvironmentBlock` needs are taken
> from Microsoft Learn's page for it; the test run on Windows 11 shows the call succeeds with them.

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
- Addendum, unit tests on Windows 11 (`cargo test`, 2026-11-29): `sync_root.rs` (marker as a
  directory next to the program and two levels up, a marker file, no marker, a missing program, a
  junction into a sync root, a junction as the marker and a dangling one, a failing look, every
  folder up to `\\?\C:\` and `\\?\UNC\server\share\` looked at, a marker at the root);
  `install_file.rs` (`a_program_in_a_sync_root_writes_nothing`: neither created nor changed);
  `hangar_note.rs` (a program in a sync root counts as not installed); `desktop.rs` (a family app
  in a sync root is refused before its start, and `a_family_app_inherits_nothing_of_hangars_environment`:
  a test program started the way Hangar starts a sibling does not see a variable set in its
  starter, only names from the user's block and the two it was given); `child_env.rs` (the block
  parser, the real user block, the Unix list and the AppImage case). For the add-folder link,
  `desktop.rs`: `the_drive_link_is_the_one_argument` (the link alone in argv, the program's own
  folder), `a_drive_open_command_with_more_arguments_gets_no_link` (four other forms refused) and
  `a_hangar_drive_in_a_sync_root_gets_no_link`.

> [!question] Unverified
> Not seen live: the file written by an installed release build on Windows, macOS and Linux (only
> the code path and the unit tests ran). On macOS, an app started from a quarantined download can
> run from a randomized App Translocation path; `current_exe` would then name that path until the
> app is moved to `/Applications`. Not tested.
