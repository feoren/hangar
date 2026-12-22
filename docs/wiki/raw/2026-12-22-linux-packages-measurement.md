# Measurement: Hangar's Linux packages, their updates and the AUR package

Date: 2026-12-22. Part A is reading, part B was built and run.

## A. Read

tauri-plugin-updater 2.14.1 (`src/updater.rs`, cargo registry):

- `get_urls` tries `linux-x86_64-<appimage|deb|rpm>`, then `linux-x86_64`. With a target given by
  the caller (`check({ target })`) it reads that key only; a missing one is `TargetNotFound`. Hangar
  0.22.0 used the same plugin version without a target.
- `install_deb` / `install_rpm` write the package into a temp folder of the user and call, in this
  order until one works: `pkexec dpkg -i` / `pkexec rpm -U`; a password field through zenity or
  kdialog whose content goes to `sudo -S`; `sudo` in the terminal. A dismissed polkit dialog counts
  as "did not work", so the next prompt follows.

tauri-bundler of tauri-cli 2.12.4 (`linux/rpm.rs`, `linux/debian.rs`): the .rpm's dependencies on
WebKitGTK, GTK and the AppIndicator are library names; `bundle.license` or Cargo's `license` fills
the License tag; signing only with `TAURI_SIGNING_RPM_KEY`. File name
`Hangar-<version>-1.x86_64.rpm`.

polkit: `org.freedesktop.policykit.exec.argv1` is known from 0.120 on, 0.105 matches by
`exec.path` alone. pkexec(1): 126 dialog dismissed, 127 not authorized or no agent.

Fedora 45 change "Enforcing signature checking by default": `_pkgverify_level all`
(https://fedoraproject.org/wiki/Changes/Enforcing_signature_checking_by_default).

AUR search, 2026-12-22: `hangar`, `hangar-bin`, `hangar-git` exist (container image tool, installs
`/usr/bin/hangar`); `hangar-desktop-bin` is free.

## B. Measured

Host: WSL2, x86_64. All root file systems are the vendors' images, entered with `unshare -r` and
chroot (no polkit, no systemd, one user id; a preload library makes `chown` succeed).

Build in Ubuntu 22.04, Rust 1.100.0, Tauri CLI 2.12.4, `--bundles appimage,deb,rpm`, updater
artifacts off: `Hangar_0.23.0_amd64.AppImage` 127.8 MiB, `Hangar_0.23.0_amd64.deb` 54.7 MiB,
`Hangar-0.23.0-1.x86_64.rpm` 54.7 MiB. Highest glibc symbol of `hangar`: 2.35
(`hypot`, called in `src-tauri/src/tray.rs`). No
`__TAURI_BUNDLE_TYPE_VAR_UNK` left in the .deb's binary.

- .deb Depends: `libasound2 | libasound2t64, libayatana-appindicator3-1, libwebkit2gtk-4.1-0, libgtk-3-0`
- .rpm Requires: `libasound.so.2()(64bit)`, `libayatana-appindicator3.so.1()(64bit)`,
  `libgtk-3.so.0()(64bit)`, `libwebkit2gtk-4.1.so.0()(64bit)`; License MIT; Signature (none)

The AppImage's `apprun-hooks` script sets `GTK_THEME` to `Adwaita:light` or `Adwaita:dark` (after the
desktop's color scheme) and has `GDK_BACKEND=x11` commented out.

Update: two test builds, 0.23.1+1 and 0.23.2+2, with a throwaway updater key. The first installed
through the package manager, then `hangar install-update` of the installed program, called as root
with the package on standard input:

| System | Install | Update | Wrong signature | Wrong version | Same version | Cut-off package | Downgrade |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Debian 12 (apt) | ok | ok | refused | refused | refused | refused | refused |
| Ubuntu 24.04 (apt) | ok | ok | refused | refused | refused | refused | refused |
| Fedora 45 (dnf) | ok | ok | refused | refused | refused | refused | refused |
| openSUSE Tumbleweed (zypper) | ok | ok | refused | refused | refused | refused | refused |
| openSUSE Leap 16.0 (zypper) | ok | ok | refused | refused | refused | refused | refused |

"ok" is the version the package database names afterwards. No `hangar-update-*` folder stayed in
`/var/tmp`. `ldd` found every library.

- The published 0.22.0 .deb, then `dpkg -i` of 0.23.2+2 on Ubuntu 24.04 (what the plugin of an old
  installation would run with an entry of its own): ok.
- `rpm -U` of the unsigned .rpm on Fedora 45: "does not verify: no signature", exit 1.
  `dnf install ./file.rpm`: installs, "skipped OpenPGP checks for 1 package"; with
  `localpkg_gpgcheck=1` it refuses.
- `zypper --non-interactive install` without `--allow-unsigned-rpm` on Tumbleweed: aborts.
- Arch (current image): `makepkg` builds `hangar-desktop-bin` from the .deb, `.SRCINFO` equals
  `makepkg --printsrcinfo`, `pacman -U` installs it, `/usr/lib/Hangar/package-managed` is there, the
  polkit action is not. namcap reports no error.

Second run, after a review, same systems and test versions. The root step ran under umask 000 with
`PKEXEC_UID` set, a loop watched its folder:

- All five systems update. Seen while it ran (not on Tumbleweed, where the image has no awk): folder
  0700, package and `output.txt` 0600. No file changed by the update is writable for the group or
  others.
- With `/usr/lib/Hangar/package-managed` present it refuses.
- `hangar`, `hangar gate-hook` and `hangar status-line` as root with `PKEXEC_UID`: "Hangar must not run
  as root", exit 1. `gate-hook` without the variable runs as before.
- zypper while another zypper holds the lock: ends at once; with `ZYPP_LOCK_TIMEOUT=120` it waits and
  goes on (Tumbleweed, Leap 16.0).
- The app itself on Ubuntu 24.04, .deb, under Xvfb, `latest.json` on 127.0.0.1 with
  `linux-x86_64-deb-pkexec` and `linux-x86_64-rpm-pkexec` only, a script in place of pkexec: it
  offers the update, downloads the .deb, installs it and restarts as 0.23.2. With exit code 127 it
  shows the message about the administrator password and stays at 0.23.1.
- The check for writable files in CI is red for a .deb with one file of mode 0664, green for the
  built packages.

Not run: the polkit dialog, apt with its user `_apt` (one user id in these containers), the app on
Fedora and openSUSE, an update from GitHub.
