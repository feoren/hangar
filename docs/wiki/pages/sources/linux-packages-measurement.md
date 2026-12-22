---
title: Linux packages, their updates and the AUR package (measurement)
type: source
tags: [linux, deb, rpm, aur, updater, polkit, fedora, opensuse, arch]
sources: []
created: 2026-12-22
updated: 2026-12-22
raw: raw/2026-12-22-linux-packages-measurement.md
url: https://fedoraproject.org/wiki/Changes/Enforcing_signature_checking_by_default
retrieved: 2026-12-22
---

# Linux packages, their updates and the AUR package

Plugin, bundler and polkit read; packages built on Ubuntu 22.04 and installed and updated in the
root file systems of Debian 12, Ubuntu 24.04, Fedora 45, openSUSE Tumbleweed and Leap 16.0 and
Arch.

## Key points

- tauri-plugin-updater 2.14.1 can install a .deb and an .rpm, but with `dpkg -i` and `rpm -U` (no
  dependencies), from a folder the user can write to, and with a password field of its own feeding
  `sudo` after a dismissed polkit dialog.
- Fedora 45: `rpm -U` refuses an unsigned package, `dnf install ./file.rpm` accepts it unless
  `localpkg_gpgcheck` is on. zypper needs `--allow-unsigned-rpm`.
- One .rpm fits Fedora and openSUSE, because its dependencies are library names.
- Hangar's own root step updated all five systems and refused a wrong signature, another version,
  the same version, a cut-off package and a downgrade.
- The published 0.22.0 .deb goes to a newer one by hand; its old updater finds no entry
  (`linux-x86_64-deb-pkexec` is not a name it looks for).
- The caller's umask 000 leaves nothing of the root step writable for others, and as root through
  pkexec nothing but the update runs.
- The packaged app on Ubuntu 24.04 found its entry, installed and restarted, with a script in place
  of pkexec.
- zypper gives up at once on a held lock unless `ZYPP_LOCK_TIMEOUT` is set.
- Hangar needs glibc 2.35: `hypot` in `src-tauri/src/tray.rs` binds the version of the build
  system, and WebKitGTK and Cairo in the AppImage need it anyway. That already held for 0.22.0; the
  2.34 the README named was wrong.
- AUR: `hangar`, `hangar-bin` and `hangar-git` are taken; `hangar-desktop-bin` was free and builds.

The password dialog and the update on real desktops: [[linux-distributions-measurement]]. What
followed from it: [[linux-update-notices-measurement]].

> [!question] Unverified
> An update downloaded from GitHub.

## Significance for Hangar
- [[0013-linux-release]], "Addendum 2026-12-22": .rpm, Hangar's own package installer, AUR.
- [[release-rollout]]: three signed Linux files, the AUR steps.
