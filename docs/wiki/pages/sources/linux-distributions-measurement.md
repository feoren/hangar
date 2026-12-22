---
title: "Measurement: Hangar on sixteen Linux distributions"
type: source
tags: [linux, platform, polkit, wayland, test]
sources: []
raw: raw/2026-12-22-linux-distributions-run.md
url: own measurement
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: Hangar on sixteen Linux distributions

The 0.23.0 bundles in clean containers of sixteen distributions, and on desktops in virtual
machines with the update dialog.

- Package and AppImage install, start, run a session and are removed again on all sixteen. openSUSE
  needs `--allow-unsigned-rpm`; removing the .rpm on Fedora leaves the empty `/usr/lib/Hangar`.
- The AppImage runs with fuse3 alone. No window stayed blank.
- **pkexec does not tell a cancel from a failure on Plasma**: exit 127 for a cancelled dialog, a
  wrong password and a missing agent alike. GNOME gives 126 for a cancel and asks again without end
  after a wrong password.
- pkexec hands on the caller's umask on Debian 13, Fedora 45 and Arch, not on Ubuntu and openSUSE.
- apt installs from a folder its user `_apt` cannot open.
- tao 0.37.2 `inner_size` on GNOME with Wayland includes title bar and shadow, `set_inner_size` does
  not: a window restored from it grows by 52 x 89 at every start.
- Cinnamon shows a light bulb for a notification without `app_icon`.

## Significance for Hangar
[[linux-distributions]] says which bundle fits where. The window size is measured at the webview on
Linux ([[0007-detachable-side-panel]]), notifications carry the icon
([[freedesktop-notifications]]), and the update sets its own umask.
