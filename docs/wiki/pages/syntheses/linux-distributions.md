---
title: Hangar on Linux distributions
type: synthesis
tags: [linux, platform, deb, rpm, arch, appimage, test]
sources: ["[[linux-distributions-measurement]]", "[[freedesktop-notifications]]"]
created: 2026-12-22
updated: 2026-12-22
---

# Hangar on Linux distributions

Which distribution takes which bundle, and how to check it again. State: the 0.23.0 bundles of
2026-12-22, x64 ([[linux-distributions-measurement]]).

## Which bundle where
| Distribution | Package | AppImage | Seen on a desktop |
| --- | --- | --- | --- |
| Ubuntu 22.04, 24.04, 26.04, 26.10 | .deb | yes | 22.04 (GNOME), 24.04 (GNOME, Plasma) |
| Debian 12, 13 | .deb | yes | container only |
| Linux Mint 21.3, 22.3, 27 | .deb | yes | 22.3 (Cinnamon) |
| Pop!_OS 22.04 | .deb | yes | container only |
| Fedora 44, 45 | .rpm | yes | 45 (GNOME) |
| openSUSE Leap 16.1, Tumbleweed | .rpm, one more option | yes | container only |
| Arch | .pkg.tar.zst | yes | Plasma |
| Manjaro | .pkg.tar.zst | yes | container only |

- **The AppImage needs no libfuse2.** Its runtime is static and calls `fusermount3` or
  `fusermount`, which every desktop tried or simulated has. Without either,
  `--appimage-extract-and-run` starts it.
- **openSUSE** refuses an unsigned .rpm: `zypper install --allow-unsigned-rpm ./Hangar-*.rpm`.
  Fedora installs it with a warning.
- **No Secret Service** (a bare window manager, or a login without a password) is no obstacle to the
  start. Only stored keys are missing.

## Checking again
`tools/linux-distros.sh <folder with the bundles>` on a Linux with podman (WSL works) runs every
distribution and format and prints the table; about an hour for all. One distribution:
`tools/linux-distros.sh <folder> fedora-45`. The parts lie in `tools/linux-distros/`:

| File | Runs | Does |
| --- | --- | --- |
| `Containerfile`, `drive.sh`, `services.py` | desktop container | Xvfb, two session buses (one with gnome-keyring, a notification server and a tray host), clicks, typing, pictures |
| `inside.sh` | clean container of the distribution | repositories, install, removal, leftovers |
| `probe` | as a session in Hangar | writes down what a session sees: typed line, size, `hangar-send`, the secret |

A new release of a distribution is one line in the `systems` list. Pictures land next to
`results.tsv`: look at them, the script only tells a blank window from a filled one.

## What containers do not show
Wayland, the desktop's own tray and notifications, the menu entry, the polkit dialog and updates.
For those boot a live image or a cloud image in QEMU. Seen so far: GNOME 42 on Ubuntu 22.04, GNOME
46 and Plasma 5 on Ubuntu 24.04, GNOME 51 on Fedora 45, Cinnamon on Linux Mint 22.3, Plasma 6.8 on
Arch, all drawn in software.

> [!question] Unverified
> A real graphics driver (NVIDIA above all), Manjaro, openSUSE and Pop!_OS on their own desktops.

## Known flaws
- Plasma on Wayland shows the generic Wayland icon in the title bar.
- Removing the .rpm leaves the empty folder `/usr/lib/Hangar`, which the package does not own.
- `pkexec` hands on the caller's umask on Debian 13, Fedora and Arch, so a program it starts must
  set its own ([[linux-distributions-measurement]]); the update does.
- **Plasma: a cancelled update looks like a wrong password.** pkexec ends with 127 for both, so
  Hangar shows its notice and takes the "Update" button away until the next check.
- When an installation fails, the notice shows the start of the package manager's output and cuts
  off the reason at its end.
- With a locked KWallet Hangar shows "No sessions started yet" until the wallet's dialog is
  answered, which can lie minimized in the taskbar.
