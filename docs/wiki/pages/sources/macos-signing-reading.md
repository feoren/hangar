---
title: macOS signing, notarization and in-place updates
type: source
tags: [macos, tauri, updater, signing, notarization]
sources: []
raw: raw/2026-12-22-macos-signing-notes.md
url: https://github.com/tauri-apps/tauri/tree/dev/crates
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# macOS signing, notarization and in-place updates

Source reading, nothing run on a Mac ([raw](../../raw/2026-12-22-macos-signing-notes.md)).

## Key points
- Tauri signs every binary in `Contents/MacOS` and the app, notarizes and staples the app, and
  does not check whether stapling worked. The `.dmg` is signed, not notarized.
- The updater swaps the bundle with a rename: on a read-only volume (`.dmg`, App Translocation)
  the install fails after the download.
- Apple Developer Program: 99 USD per year; "Developer ID Application" certificates are created by
  the Account Holder.

## Significance for Hangar
[[0017-macos-release]], amendment of 2026-12-22.

> [!question] Unverified
> Whether the bundler and signer of the pinned Tauri CLI (2.12.4) behave like the `dev` branch
> read here; CI's notarization checks would show a difference.
