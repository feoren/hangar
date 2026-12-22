---
title: Linux update notices after the desktop tests (measurement)
type: source
tags: [linux, rpm, updater, webkitgtk, fedora, opensuse, debian]
sources: []
created: 2026-12-22
updated: 2026-12-22
raw: raw/2026-12-22-linux-update-notices-run.md
url: https://github.com/tauri-apps/tauri/tree/dev/crates/tauri-bundler
retrieved: 2026-12-22
---

# Linux update notices after the desktop tests

Causes behind three flaws of [[linux-distributions-measurement]]: a tooltip that stays, a failed
installation without its reason, folders left by the .rpm.

## Key points

- A tooltip shown by WebKitGTK stays as it is when the page changes or removes the `title`, until
  the mouse moves.
- When the disk is full, dnf names the reason in its last lines, dpkg before its last two, zypper
  before five lines about the abort.
- The .rpm owns `/usr/lib/Hangar`, but not the folders below it (`licenses/fonts/...`), so they
  stay after the removal. tauri-bundler of tauri-cli 2.12.4 adds an entry for the resource folder
  only, and `rpm.files` takes files, not folders.

Used in [[0013-linux-release]] and [[linux-distributions]].
