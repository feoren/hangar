---
title: "ADR 0017: macOS release"
type: decision
status: accepted
superseded_by:
tags: [macos, release, dmg, updater, signing, gatekeeper, environment, platform]
sources: ["[[macos-release-reading]]", "[[linux-bundling-reading]]", "[[tauri-updater-and-nsis]]", "[[platform-parity-reading]]", "[[launcher-entry-and-macos-usage-reading]]", "[[macos-signing-reading]]"]
created: 2026-11-20
updated: 2026-12-22
---

# ADR 0017: macOS release

## Context
Hangar ships for Windows, and Linux is prepared ([[0013-linux-release]]). The `check` job already
builds and tests on `macos-latest`, but nothing is bundled. The owner has no Apple Developer
account yet, so there is neither a Developer ID certificate nor notarization. Things that would
hurt a first macOS user:

- **Not starting at all.** Apple silicon runs no native executable without a signature
  ([[macos-release-reading]]).
- **No agent found.** An app started from the Dock or Finder does not get the shell's `PATH`; the
  login shell answer of [[0013-linux-release]] runs on macOS too, but fell back to `/bin/sh` when
  `$SHELL` was missing, whose `PATH` lacks what `~/.zshrc` adds.
- **Cmd+Q bypasses the quit flow.** Tauri's default menu sends `terminate:`, which ends the
  process without the window's close handler: no workspace save, no question before ending running
  sessions ([[macos-release-reading]]).
- **Features without effect**, listed under "Platform check" below.

## Options
1. **Architectures:** one universal binary (`universal-apple-darwin`), or one build per
   architecture.
2. **Intel build:** natively on an Intel runner, or cross-compiled with `--target
   x86_64-apple-darwin` on Apple silicon.
3. **Formats:** `.app` archive (the update format) plus `.dmg`, or `.dmg` only.
4. **Signing without an account:** unsigned, ad hoc (`-`), or wait for a Developer ID.
5. **Updater key:** a CI secret, or signing on the owner's machine as for Windows and Linux.

## Decision
- **One build per architecture**, arm64 and x64. A universal binary doubles the download for every
  user and needs both whisper.cpp builds in one job; separate builds keep each job like the
  Linux one. Platform keys `darwin-aarch64` and `darwin-x86_64`.
- **Native builds:** arm64 on `macos-latest` (macOS 26, arm64), x64 on `macos-26-intel`, a standard
  runner for public repositories ([[macos-release-reading]]). `macos-13` no longer exists. When
  GitHub drops the Intel images, the x64 entry moves to `macos-latest` with the target it already
  names (`--target x86_64-apple-darwin`); whisper.cpp's cross build is then untested.
- **The test job on Intel (amended 2026-12-04):** CI's `check` job runs its macOS leg on
  `macos-26-intel`. On 2026-12-03 its `macos-latest` leg got no arm64 runner ("The job was not
  acquired by Runner of type hosted even after multiple attempts", with GitHub's note that arm64
  runners "may experience longer queue times") and was cancelled after 15 minutes without a step,
  while both bundle jobs ran. Earlier that day the arm64 bundle job of another run was cancelled
  with the same annotation, so the shortage hits whichever arm64 job waits. Now only the arm64
  bundle job waits for an arm64 runner, one instead of two per run. It builds, checks and starts
  the arm64 app; the unit and integration tests run on Intel only, so a fault that shows only on
  arm64 surfaces in the start test or not at all. When the Intel images go, the leg moves back.
- **`.app.tar.gz` plus `.dmg`.** The updater replaces the `.app` from a gzip tar with `Hangar.app`
  as its only top folder; the `.dmg` is for the first download. Both hold the same app.
- **One target list** (`bundle.targets` `["nsis", "appimage", "deb", "app", "dmg"]`): the bundler
  keeps only the targets of the platform it runs on (`Settings::package_types`,
  [[linux-bundling-reading]]), so the Windows release (`tauri build` without `--bundles`) still
  builds NSIS alone, and the Linux job names `--bundles appimage,deb` anyway.
- **macOS 13 minimum** (`minimumSystemVersion: "13.0"`, default 10.13); CI sets the same
  `MACOSX_DEPLOYMENT_TARGET` for rustc and whisper.cpp's CMake and checks `minos 13.0` in both
  binaries and `LSMinimumSystemVersion` in `Info.plist`.
- **Ad hoc signature until there is an account** (`signingIdentity: "-"`), the hardened runtime at
  its default (on) and the existing `Entitlements.plist` (microphone). With an account only CI
  secrets change, nothing in the repository: `APPLE_SIGNING_IDENTITY` wins over the `-` in the
  config (Tauri CLI 2.12.4), `APPLE_CERTIFICATE` and `APPLE_CERTIFICATE_PASSWORD` import the
  certificate, and `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` (or `APPLE_API_ISSUER`,
  `APPLE_API_KEY` and the key's content as `APPLE_API_PRIVATE_KEY`, written to a file for
  `APPLE_API_KEY_PATH`) notarize. The CI step passes only variables that have a value, and only
  when `APPLE_SIGNING_IDENTITY` is set: an empty one would replace `-`.
- **Signed locally, no key in CI**, as for Linux: updater artifacts off in CI, the job packs the
  archive itself (`COPYFILE_DISABLE=1 tar --no-mac-metadata`, no AppleDouble entries), the job
  `macos-bundles` merges both architectures into the artifact `macos-bundles`, and
  `tools/release.py --macos X.Y.Z` signs both archives with one password prompt and adds them to
  `latest.json` ([[release-rollout]], "Adding macOS"). The plain `darwin-<arch>` key is enough:
  the bundle type on macOS is always `app`, so no other installation type can pick it up.
- **Login shell on macOS** (`src-tauri/src/login_path.rs`): `$SHELL` when absolute, otherwise the
  account's shell from the user database (`getpwuid_r`), otherwise `/bin/zsh` (the default since
  macOS 10.15; `/bin/sh` stays the Linux fallback).
- **Own Quit item** (`src-tauri/src/app_menu.rs`): Tauri's default menu with only Quit replaced by
  an item with the same shortcut (Cmd+Q) that shows the main window and sends it `tray-quit`, so
  it quits the usual way. A click on the Dock icon while the window is hidden shows it
  (`RunEvent::Reopen`).

## Amendment 2026-12-22: ready for the first release
**Found in the code and fixed**
- A start from the Dock or Finder has no locale variable, so sessions ran in the C locale.
  Without `LC_ALL`, `LC_CTYPE` and `LANG` a session now gets `LC_CTYPE=UTF-8`
  (`child_env::needs_utf8_ctype`), as terminal apps do.
- An update of an app started from the `.dmg` or translocated by Gatekeeper would download and
  then fail on the read-only volume. The window now asks `app_update_blocked`
  (`src-tauri/src/app_location.rs`) first and says to move the app to Applications.

**CI takes over part of the hand test** (no test code in the release app):
- `tools/macos-e2e.sh`, per architecture, on the app copied out of the mounted `.dmg`, started
  with the Dock's short environment: a session restored from a seeded workspace runs a probe
  program. Checked: terminal query answered (output and input through the window), login shell
  `PATH`, UTF-8 locale, `hangar-send` accepted, output in the saved scrollback, the program and
  its child gone after SIGTERM.
- Job `check` on macOS: the keychain round trip (`secrets.rs`, otherwise ignored) and
  `tests/macos_update.rs`, where the updater plugin replaces a stand-in bundle with an archive
  signed by a throwaway key. The relaunch of the real app is not covered.

**Signing** ([[macos-signing-reading]]): with a Developer ID, the bundle job also notarizes and
staples the `.dmg`, and checks hardened runtime, both tickets and Gatekeeper's verdict.

**Recommendation for the first release: notarized, not ad hoc.** Each ad hoc build has another
identity, so after every update macOS may ask again for keychain items (secrets, account and team
keys), microphone and notifications, and every new download is blocked first. An ad hoc beta is
possible with the same release steps if no account is wanted.

**Open**
- Automating other apps (`osascript` in a session) would need the
  `com.apple.security.automation.apple-events` entitlement and a usage text under the hardened
  runtime. Not added: it widens what the app may do; decide after the first Mac test.

> [!question] Unverified
> Every addition above until its first CI run: the macOS code, tests included, was only
> type-checked for arm64 on Windows (clippy, C parts stubbed), never linked or run on a Mac, and the signing branch runs only with the secrets set.

## Platform check (macOS)
| Area | State on macOS | What Hangar does |
| --- | --- | --- |
| Desktop notifications | `UNUserNotificationCenter` (`notify/macos.rs`), see "Desktop notifications" below | offered (new); outside an app bundle (`tauri dev`) "not shown" |
| GPU readings | machine from `ioreg` IOAccelerator statistics; no per-session figures without root ([[gpu-readings]]) | system bar shows GPU (new); rows have no GPU column (`hasSessionGpu`) |
| Battery or AC | `pmset -g batt` and Low Power Mode as saver ([[power-detection]]) | power saving setting offered on Macs with a battery (new) |
| CPU and memory | machine: `host_statistics` ticks, `hw.memsize`, `host_statistics64` pages; per session: libproc's process list, parent and `proc_pid_rusage` ([[launcher-entry-and-macos-usage-reading]], [[session-resources-and-phone-push]]) | system bar and rows show CPU and memory (new) |
| Notification area icon | Tauri `tray-icon` draws a menu bar icon | offered; closing hides the window, the Dock icon or the menu bar icon brings it back (new: `Reopen`) |
| Dictation audio | CoreAudio through cpal; `NSMicrophoneUsageDescription` in `Info.plist`, audio-input entitlement | offered; CI checks both |
| Shortcuts | every Hangar shortcut tests `ctrlKey`, not `metaKey` (`src/shortcuts.ts`) | the text "Ctrl" is right on macOS; the link dialog says ⌘ for multi-select because Ctrl+click is a right click there; Cmd+C, Cmd+V and Cmd+A come from the default Edit menu |
| Cmd+Q | ended the process without the quit flow | own Quit item (new) |
| Keychain | `keyring` 4.2 with `apple-native-keyring-store` | offered |
| Session locale | none from the Dock or Finder | `LC_CTYPE=UTF-8` when nothing else sets one |
| Updates | fail on a read-only or translocated app | refused before the download, with what to do |
| Dictation key | MacBooks have no right Ctrl | default Ctrl+Shift+Space on macOS (`defaultDictationKey`) |
| Start at login | Hangar offers none on any platform | nothing |
| Dock badge | `setBadgeCount` (`src/taskbarBadge.ts`, kind `count`) | offered, unchanged |
| "Show in Finder" | `notes.revealFinder` (`src/platform.ts`) | unchanged |

> [!question] Unverified
> - Every row above on a real Mac: nothing has run outside CI. CI checks the bundle (signature,
>   architecture, minimum version, `hangar-send` starts, archive unpacks to a valid app) and
>   starts the app from the unpacked archive on the runner's desktop: it must still run after
>   30 s, and the artifact `macos-start-<arch>` holds a screenshot and the log. Nobody clicks
>   through the window there.
> - The ad hoc signature changes with every build. macOS ties privacy grants (microphone) and
>   keychain item access to the code's designated requirement, so after each update macOS may ask
>   again for the microphone and for the keychain items.
> - Whether macOS takes Ctrl+Shift+Space (dictation) for itself; Ctrl+Space switches input sources
>   by default.
> - Whether the menu bar icon should be a template image (it uses the colored app icon now).

## Desktop notifications
- **`UNUserNotificationCenter` through `objc2-user-notifications`** (already in the lock file;
  only the named features compile), one request per session with the identifier `session-<id>`:
  a new one replaces the delivered one, `forget` removes delivered and pending ones. A delegate
  (kept alive by the notifier, the center holds it weakly) shows banners while Hangar is active
  and turns a click on the notification into the session's click handler, run on a thread of its
  own, which shows the window and selects the session. Permission is asked on the first
  notification, not at start ([[platform-parity-reading]]).
- **Rejected:** mac-notification-sys (the `NSUserNotification` API, deprecated since macOS 11);
  `osascript` `display notification` (a click opens Script Editor, not Hangar);
  tauri-plugin-notification (no replacement per session, a second Windows path).
- **Outside an app bundle** (`tauri dev`, `cargo run`) there is no bundle identifier and the
  framework would raise an exception, so the notifier reports "not shown" there. The first access to the center runs inside `objc2::exception::catch` (objc2 feature `exception`); the object is not kept, because objc2 does not mark it `Send` or `Sync`, and later calls get the same shared center. `post` and `remove` run on worker threads inside an autorelease pool.

> [!question] Unverified
> Whether an ad hoc signed bundle gets the permission at all: no source settles it, and the ad hoc
> identity changes with every build, so macOS may ask again after each update or refuse with
> `UNErrorDomain` 1 ("Notifications are not allowed"). A refusal is logged and the window keeps
> its own signals. A Developer ID removes the doubt.

## What users get without an Apple Developer account
- **Apple silicon:** the ad hoc signature lets the app run at all ([[macos-release-reading]]).
- **Gatekeeper:** a downloaded app that is not Developer ID signed and notarized is blocked on its
  first start. Since macOS 15 Sequoia, Control-click > Open no longer overrides that; users open
  System Settings > Privacy & Security and click "Open Anyway", then "Open" in the dialog that
  follows (Apple developer news of 2024-08-06, Apple support 102445). On macOS 13 and 14 the
  Control-click > Open path still exists.
- **Terminal alternative:** `xattr -dr com.apple.quarantine /Applications/Hangar.app` removes the
  quarantine attribute the browser set (`-d` deletes, `-r` recursive; `man xattr`), so Gatekeeper
  does not check the app on its first start.
- **Updates:** the in-app update replaces the bundle with an archive Hangar downloaded itself.

> [!question] Unverified
> - The exact first-start dialog for an ad hoc signed arm64 app on macOS 15 and 26, and that the
>   `xattr` line skips it. CI's start test writes `spctl`'s verdict on a quarantined copy into
>   the run summary (information only, it does not fail the job).
> - Whether an update that Hangar downloads gets a quarantine attribute (and so a Gatekeeper check
>   again); the updater writes the bytes with its own HTTP client, not through the browser.

## Consequences
- README "Requirements" and the website's download list stay as they are until macOS ships; the
  first release with macOS adds them, plus a short Gatekeeper note on the download page.
- Each release has two more CI jobs on macOS runners (and one merge job); the Intel runner can be
  slow to start under load. Since 2026-12-04 the `check` job's macOS leg runs on Intel as well.
- With an Apple Developer ID the bundles are signed and notarized in CI; the Gatekeeper section
  above then no longer applies. Nothing in the repository changes for that.

## Evidence
- [[macos-release-reading]]: runner labels, ad hoc signing, Gatekeeper, identity precedence,
  updater archive layout, Cmd+Q path, zsh default.
- [[linux-bundling-reading]]: the bundler's target filter per platform.
- [[platform-parity-reading]]: notification center bindings, `pmset`, IOAccelerator statistics;
  code in `src-tauri/src/notify/macos.rs`, `src-tauri/src/power.rs`, `src-tauri/src/gpu/ioreg.rs`.
- Code: `src-tauri/tauri.conf.json`, `src-tauri/src/login_path.rs`, `src-tauri/src/app_menu.rs`,
  `src-tauri/src/lib.rs`, `src-tauri/tests/contract.rs`, `.github/workflows/ci.yml`
  (`macos-bundle`, `macos-bundles`), `tools/release.py` (`--macos`).
- CI runs on `feoren/hangar` (`gh run view`, `gh api .../check-runs/<id>/annotations`, read
  2026-12-04): run 47207897785 (2026-12-03 21:33 UTC), job `check (macos-latest)` cancelled after
  15 minutes with "The job was not acquired by Runner of type hosted even after multiple
  attempts"; run 47164691706 (2026-12-03 17:38 UTC), job `macos-bundle` for `aarch64` cancelled
  after 28 minutes with the same annotation, while its `check (macos-latest)` passed.
