---
title: "ADR 0013: Linux x64 release"
type: decision
status: accepted
superseded_by:
tags: [linux, release, appimage, deb, rpm, aur, polkit, updater, environment, platform]
sources: ["[[linux-bundling-reading]]", "[[tauri-updater-and-nsis]]", "[[freedesktop-notifications]]", "[[platform-parity-reading]]", "[[launcher-entry-and-macos-usage-reading]]", "[[linux-packages-measurement]]", "[[linux-distributions-measurement]]", "[[linux-update-notices-measurement]]"]
created: 2026-11-18
updated: 2026-12-23
---

# ADR 0013: Linux x64 release

## Context
Hangar ships for Windows only. The code already builds and tests on Linux in CI (the `check`
job on ubuntu-latest), but nothing is bundled, and three things would hurt a first Linux user:

- **No agent found.** A program started from the application menu or as an AppImage gets the
  desktop session's environment, not the shell's. Whatever `~/.profile`, `~/.bashrc` or
  `~/.zshrc` add to `PATH` (`~/.local/bin`, nvm, npm's global folder) is missing, and Claude Code
  or Codex count as not installed ([[linux-bundling-reading]]).
- **The AppImage leaks into child processes.** AppRun and linuxdeploy's GTK hook point GTK and
  GLib search paths into the image's mount point and force `GDK_BACKEND=x11`. A shell, an agent or
  the file manager Hangar opens would inherit them.
- **Features without effect.** GPU readings (`gpu.rs`) and, at first, desktop notifications
  (`notify.rs`) exist only on Windows; the launcher badge count needs the Unity launcher API, which most desktops
  do not show.

## Options
1. **Formats:** AppImage only; .deb only; AppImage plus .deb; also .rpm or Flatpak.
2. **Build machine:** ubuntu-latest (24.04) or ubuntu-22.04.
3. **Signing:** updater key as a CI secret, or signing on the owner's machine as for Windows.
4. **`PATH`:** the `fix-path-env-rs` crate; ask the login shell with own code; tell users to
   start Hangar from a terminal.

## Decision
- **AppImage plus .deb, x64.** The AppImage is the only format the updater replaces on Linux
  (platform key `linux-x86_64`), so it is the update format. The .deb is for users who want the
  package manager; it gets no in-app update. No .rpm or Flatpak for now. (Changed on 2026-12-22:
  .rpm added, both packages update in the app; see the addendum.)
- **One target list:** `bundle.targets` is `["nsis", "appimage", "deb"]`. The bundler drops
  targets the platform cannot build, so Windows keeps building NSIS alone and the Windows release
  does not change.
- **Built on ubuntu-22.04** (glibc 2.35): a binary runs only where glibc is at least as new as on
  the build machine. (Changed on 2026-12-23: the AppImage is built on 24.04; see the addendum.)
- **Pinned AppImage tools (2026-12-23).** Tauri's bundler (cli 2.12.4, `prepare_tools` in
  `linuxdeploy.rs`) downloads AppRun, linuxdeploy and its AppImage plugin without a checksum, the
  plugin from a moving `continuous` release, and the plugin fetches the AppImage runtime. It takes
  files that already lie in `~/.cache/tauri`, so CI puts fixed versions with SHA-256 there and names
  the runtime in `LDAI_RUNTIME_FILE`. The build fails when Tauri downloads a tool after all, for
  example under a new name after an update. Tried in WSL: the plugin takes the given runtime byte
  for byte and the image starts. Not yet run in CI.
- **Signed locally, no key in CI.** CI builds both bundles with updater artifacts off (the same
  `--config` override `tools/release.py` uses) and uploads them as a workflow artifact. Updater
  signatures come from the owner's machine, as for Windows ([[release-rollout]]).
- **Login shell `PATH`, own code** (`src-tauri/src/login_path.rs`). At startup, before any other
  thread, Hangar runs `$SHELL` (fallback `/bin/sh`) once with `-ilc` and a `printf` that prints
  `PATH` between two markers, stdin empty, stderr discarded, in a session of its own, 3 s timeout.
  Text the dotfiles print around the markers is ignored. The result goes in front of Hangar's own
  `PATH` (each folder once, only absolute entries: `.` or `./node_modules/.bin` would resolve in
  a session's foreign working folder) and is set on the process, so every program search and every child
  process sees it without changes at each call site. A crate would add a dependency for about one
  hundred lines; starting from a terminal is no answer for a desktop app. Windows is unchanged.
- **AppImage variables removed for children** (`child_env::appimage_fixes`): `APPIMAGE`,
  `APPDIR`, `ARGV0`, `OWD` go; entries below the mount point are taken out of every variable;
  `GDK_BACKEND=x11` and `GTK_THEME` go (the hook of the 2026-12-22 build sets `Adwaita:light` or
  `Adwaita:dark` instead of an empty value and leaves `GDK_BACKEND` alone). Only when Hangar's own
  executable lies inside `APPDIR`: an `APPDIR` inherited from another program's environment stays
  untouched. Hangar's own process keeps them, its bundled GTK needs them.
- **Only offer what works:** "Show in Explorer" reads "Show in file manager" on Linux
  (`src/platform.ts`). Since 2026-11-20 the GPU shows on Linux too ([[gpu-readings]]), the
  launcher icon carries the count ("Platform check" below), and desktop notifications are offered
  on every platform.
- **Desktop notifications on Linux** through `org.freedesktop.Notifications` with zbus directly
  (already in the tree as zbus 5; notify-rust would add zbus 6,
  tauri-plugin-notification a second path next to WinRT): one per session via `replaces_id`, a
  click switches to the session where the server reports actions ([[freedesktop-notifications]]).
  On 2026-12-04 a port to zbus 6 was measured and deliberately deferred: keyring and the
  single-instance plugin still pull zbus 5, so it would add a second D-Bus stack, and it was not
  tried on a real desktop ([[freedesktop-notifications]]).

## Platform check (Linux)
| Area | State on Linux | What Hangar does |
| --- | --- | --- |
| Desktop notifications | `org.freedesktop.Notifications` through zbus ([[freedesktop-notifications]]) | offered |
| GPU readings | per session from DRM fdinfo; machine from amdgpu sysfs and `nvidia-smi` ([[gpu-readings]]) | offered (new 2026-11-20); an Intel GPU has no system bar figure, its rows still show one |
| Battery or AC | `/sys/class/power_supply`, no battery saver ([[power-detection]]) | offered |
| Launcher badge | Tauri 2.12.5's `setBadgeCount` goes through tao's libunity wrapper, which acts only while the Unity shell runs and sends no D-Bus signal itself ([[platform-parity-reading]]) | Hangar sends the `LauncherEntry` signal itself (new 2026-11-20, `badgeKind` `launcher`) |

**Real desktops** (2026-12-13, `raw/2026-12-13-linux-desktop-vm-run.md`): 0.22.0 started under
GNOME and KDE Plasma, each on Wayland and X11, in a virtual machine. Paste (GNOME on Wayland), Secret
Service (gnome-keyring), dictation (GNOME on X11) and the tray (GNOME and KDE on Wayland) worked
where tried. Two findings: a desktop without notification area icons (GNOME without
the AppIndicator extension) lost the window on close, so `src-tauri/src/tray.rs` now asks
`org.kde.StatusNotifierWatcher` for a host and minimizes where there is none (checked under GNOME
on Wayland only); and endless
animations cost several cores where everything is drawn in software (open).

**More distributions** (2026-12-22, [[linux-distributions-measurement]]): the bundles were
installed and driven in containers of sixteen distributions, and in Fedora 45 (GNOME), Linux
Mint 22.3 (Cinnamon) and Arch (Plasma) as virtual machines. Which system takes which format is in
[[linux-distributions]].

**Launcher count** (`src-tauri/src/launcher_badge.rs`, command `set_launcher_count`): Hangar
emits `com.canonical.Unity.LauncherEntry` `Update` with `application://<desktop id>` and the
properties `count` (int64) and `count-visible` (false for 0) on the session bus through zbus
(already in the Linux tree), the signal KDE Plasma's task manager and Dash to Dock listen for.
Nothing is read at start: the desktop id is worked out on the first count, on the command's blocking thread. AppImageLauncher files are checked on the opened handle (a regular file of at most 64 KiB, read through `take`; on Unix opened without blocking), so a symbolic link counts by its target and a FIFO cannot hold the read up. The bus is opened on the first count and kept; a failed send drops it, and the window's badge
retries on its next change. Quitting sends 0. The desktop id, most reliable first
([[launcher-entry-and-macos-usage-reading]]):

1. `GIO_LAUNCHED_DESKTOP_FILE`'s file name, only when `GIO_LAUNCHED_DESKTOP_FILE_PID` is Hangar's
   own process or its parent (an AppImage's runtime). A terminal started from its desktop file
   passes the variable on to everything started in it; the pid tells that apart. GLib-based
   launchers (GNOME Shell, among others) set both.
2. For an AppImage (`APPIMAGE` set): the AppImageLauncher file `appimagekit_*.desktop` in
   `$XDG_DATA_HOME/applications` (default `~/.local/share/applications`) whose `Exec=` starts with
   exactly this AppImage's path.
3. Otherwise `Hangar.desktop`, the file the Tauri bundler writes for the .deb and the id Tauri's
   own badge count names. An AppImage that was never integrated has no desktop file and no
   launcher icon to badge.

`BAMF_DESKTOP_FILE_HINT` is not read: only Unity's BAMF sets it, and Unity is the one desktop that
Tauri's own path already reached.

> [!question] Unverified
> - That KDE Plasma and Dash to Dock show the count from the signal without a `Query` method on
>   Hangar's side (libunity offers one; Hangar answers none), and that the object path
>   (`/com/feoren/hangar/LauncherEntry`) does not matter to them.
> - What KDE Plasma's launcher sets in the environment (assumed: no GIO variables, so the .deb
>   falls back to `Hangar.desktop`, which is right) and AppImageLauncher's file naming.

## Consequences
- Startup on Linux and macOS waits for the login shell, usually well under a second, at most
  3 s; after a timeout Hangar keeps the inherited `PATH` and says so on stderr.
- After the answer or the timeout the shell's process group gets SIGKILL. A program the dotfiles
  start in a session or group of its own (a daemonizing `ssh-agent`, say) survives that, just as
  it survives closing a terminal; a shell that does not go away within 200 ms is reaped by a
  thread of its own, so it cannot hold the window back.
- A login shell that rejects `-ilc` (csh, tcsh, nushell) yields no `PATH`; Hangar then works as
  before.
- The .deb depends on `libasound2 | libasound2t64` (dictation's ALSA, renamed in Ubuntu 24.04);
  Tauri adds WebKitGTK and GTK itself.
- Part 2 (release tool, website downloads, README and changelog) follows once the CI bundles
  have been tried on a real desktop. The release tool is done: `tools/release.py --linux X.Y.Z`
  signs the CI AppImage locally and announces it under `linux-x86_64-appimage`, not the plain
  `linux-x86_64`: tauri-plugin-updater 2.14.1 tries `linux-x86_64-<bundle type>` first and falls
  back to `linux-x86_64`, so a plain key would offer the AppImage to .deb installations, which
  cannot install it ([[release-rollout]], "Adding Linux").

## Addendum 2026-12-22: .rpm, updates of the packages, AUR
Fedora and openSUSE users had only the AppImage, and a .deb had to be replaced by hand. Evidence:
[[linux-packages-measurement]].

- **.rpm as a third format**, from the same build. `bundle.targets` gets `rpm`. Its dependencies
  are library names (`libwebkit2gtk-4.1.so.0()(64bit)`, ...), which Tauri writes itself; only ALSA is
  added by hand. Package names would differ between Fedora and openSUSE, library names do not.
- **Hangar installs its own packages** (`src-tauri/src/package_update.rs`) instead of the plugin.
  The plugin checks the download, but installs it with `dpkg -i` or `rpm -U`: no dependency is
  fetched, `rpm` on Fedora 45 refuses a package without an OpenPGP signature, the package lies in a
  folder of the user while the password dialog is open, and a cancelled dialog leads to a password
  field of its own that feeds `sudo -S`. Hangar instead starts
  `pkexec /usr/bin/hangar install-update <version> <signature>` and passes the package on standard
  input. That process, as root, checks the updater signature and the signed version again with the
  key built into it, refuses anything not newer than itself, writes the package to a folder only
  root can open and calls apt, zypper or dnf. The signature check got stricter, not weaker: the
  bytes root installs are the bytes it checked. It sets its own umask first and creates every file
  with a fixed mode, because pkexec passes the caller's umask on (Fedora): with 000 the checked
  package would have been writable for everyone until the package manager read it.
- **As root nothing but the update.** polkit before 0.120 (Ubuntu 22.04) ignores `exec.argv1`, so
  there the action covers any call of the program. Hangar therefore ends at once when pkexec
  started it with another subcommand or none. The root step also refuses a copy with the marker of
  a package repository.
- **One dialog, in the person's language**, from the action `com.feoren.hangar.install-update`
  (`src-tauri/linux/`). `auth_admin` without `_keep`: every update asks. Cancelling keeps the
  update on offer. Without polkit, and on rpm-ostree systems, Hangar says so and links to the
  download page. pkexec answers a wrong password, a missing agent and, on KDE Plasma, a cancelled
  dialog with the same code (127) and message ([[linux-distributions-measurement]]), so the update
  stays on offer then too and the notice names all three. While installing, the button has no
  tooltip: WebKitGTK renews a shown one only when the mouse moves
  ([[linux-update-notices-measurement]]). When the installation fails, the notice shows the package
  manager's reason, not the table before it. When the package manager waits for another one,
  Hangar says after a minute that it is still waiting and cancels nothing.
- **A copy of a package manager never replaces itself.** The channel is `managed` when the marker
  `/usr/lib/Hangar/package-managed` exists, when the program is not at `/usr/bin/hangar`, or when
  dpkg or rpm does not list it. Then a manual check says that the package manager brings the
  update, and a background check stays silent. A later package repository ships the same marker.
- **Three keys in `latest.json`**, each signed: `linux-x86_64-appimage` as before,
  `linux-x86_64-deb-pkexec` and `linux-x86_64-rpm-pkexec`. The packages ask for theirs by name
  (`check({ target })`, the name from the backend); the plugin then reads that key and no other
  (`get_urls` in 2.14.1), so a missing entry never turns into another format. Without a target it
  tries `linux-x86_64-<installer>` and `linux-x86_64`, which stay unused: a .deb of 0.22.0 or older
  finds nothing, as before, and is replaced by hand once. Under the plain names it would have
  installed the update the plugin's way, from a folder of the user and with a password field of its
  own.
- **Only the channel `plugin` reaches the plugin's install.** The frontend asks the backend once
  per attempt; `managed`, also the answer for a program that was replaced while it runs, installs
  nothing.
- **AUR: `hangar-desktop-bin`** (`packaging/aur/`), repacked from the .deb, with the marker and
  without the polkit action. `hangar`, `hangar-bin` and `hangar-git` belong to a container image
  tool that also installs `/usr/bin/hangar`, so the package conflicts with `hangar`. The owner
  publishes it ([[release-rollout]], "AUR").

Not chosen: an own apt or dnf repository (another key and a server to keep up, for the same
effect), an OpenPGP signature on the .rpm (the key would have to reach the build in CI; possible
later), Flatpak (a sandbox around an app whose purpose is starting the user's programs).

**Residual risk.** The main window keeps `updater:allow-install`, which the AppImage and Windows
need; the capability cannot depend on the package format. Script running in that window could call
the plugin's install in a .deb or .rpm copy. The plugin would still check the updater signature and
the system would still ask for a password; what is lost then is the second check as root. Such a
script could already start programs through the terminal sessions, so nothing new opens up.

The password dialog and the whole update ran on real desktops:
[[linux-distributions-measurement]].

## Addendum 2026-12-23: the AppImage is built on Ubuntu 24.04
The AppImage carries the WebKitGTK of its build machine. Ubuntu 22.04 stopped at 2.50.4, so every
AppImage shipped a browser engine without security updates. The .deb and the .rpm use the
system's and are not affected.

- **Two builds:** the CI job `linux-build` makes the packages on ubuntu-22.04 (glibc 2.35) and the
  AppImage on ubuntu-24.04 (glibc 2.39, WebKitGTK 2.52.6). `linux-bundle` merges both into the
  artifact `linux-bundles`, so `tools/release.py` did not change. Building the packages on 24.04
  too would have locked out Ubuntu 22.04 and Debian 12 for nothing.
- **The promise is checked:** each build fails when a binary, or a library inside the AppImage,
  needs a newer glibc than the matrix names.
- **Cost:** the AppImage no longer starts on Ubuntu 22.04, Linux Mint 21, Pop!_OS 22.04 and
  Debian 12; the .deb does. An AppImage of 0.23.0 or older on such a system would still update
  itself to one that cannot start. The updater has no field for a glibc version and the installed
  versions cannot be changed, so "What's New" and the website say it: switch to the .deb first.
- **Tried in containers** (2026-12-23, the steps of the CI job): both builds pass, the AppImage
  starts on Ubuntu 24.04 and Debian 13 and ends on Ubuntu 22.04 and Debian 12 with
  `GLIBC_2.38 not found`. Not yet run in CI.

## Evidence
- `raw/2026-11-18-linux-appimage-wsl-run.md`: first CI build (glibc 2.34, .deb Depends, `hangar-send` in both bundles) and a first run of the AppImage in WSLg.
- `raw/2026-12-13-linux-desktop-vm-run.md`: GNOME and KDE on Wayland and X11 in a virtual machine.
- [[linux-distributions-measurement]]: sixteen distributions in containers, three more desktops.
- [[linux-bundling-reading]]: updater format, platform key, glibc advice, target filter, GTK hook.
- [[tauri-updater-and-nsis]]: signing is mandatory; release.py signs after the build.
- `tauri-plugin-updater` 2.14.1 `src/updater.rs` (`get_urls`, `install_appimage`, `install_deb`)
  and `tauri-utils` `platform::bundle_type`: platform key lookup and install per bundle type.
- [[freedesktop-notifications]]: notification protocol, markup escaping, zbus versus notify-rust.
- Code: `src-tauri/src/login_path.rs`, `src-tauri/src/child_env.rs`, `src-tauri/tauri.conf.json`,
  `.github/workflows/ci.yml` (`linux-bundle`), `src/platform.ts`, `src-tauri/src/notify/`.
