---
title: "Linux desktop notifications over D-Bus"
type: source
tags: [notifications, linux, dbus, zbus]
sources: []
raw: raw/2026-11-18-freedesktop-notifications-measurement.md, raw/2026-12-04-zbus6-port-measurement.md
url: https://specifications.freedesktop.org/notification/latest/
retrieved: 2026-11-18
created: 2026-11-18
updated: 2026-12-22
---

# Linux desktop notifications over D-Bus

Read in the Desktop Notifications Specification 1.3 (18 August 2024), the crate sources of
zbus 5.19.0 and tauri-plugin-notification 2.8.0 (cargo registry) and the crates.io metadata of
notify-rust 4.19.0. Built against a private session bus in WSL Ubuntu with a fake server.

## Key points
- `Notify(app_name, replaces_id, app_icon, summary, body, actions, hints, expire_timeout) -> id`.
  A `replaces_id` of a shown notification replaces it atomically, the counterpart of the toast tag
  on Windows. `CloseNotification(id)` withdraws one.
- `actions` is a flat list of key and label; the key `default` is the click on the notification
  itself, its label may not be shown. `ActionInvoked(id, action_key)` reports the click. Servers
  without the capability `actions` may ignore actions; some never report clicks.
- Spec 1.2 added `ActivationToken(id, token)` before `ActionInvoked`, for raising a window on
  Wayland. Hangar does not pass it on (see open questions).
- Capability `body-markup`: the body is a small HTML subset. Text sent to such a server must be
  escaped (`&`, `<`, `>`), otherwise a terminal title could carry `<a href>` or `<img>`. The
  summary is always plain text.
- zbus 5.19 (MIT, z-galaxy, pure Rust, no libdbus) is already in the Linux tree with its default
  features through keyring and tauri-plugin-single-instance. `blocking::connection::Builder::
  method_timeout` makes a call fail with `TimedOut` instead of waiting for D-Bus activation.
  `blocking::MessageIterator::for_match_rule` adds the match rule on the bus.
- notify-rust 4.19 (MIT/Apache-2.0, maintained, default feature `z` = zbus) depends on zbus 6:
  a second D-Bus stack next to zbus 5 in the Linux build.
- **zbus 6 measured, deliberately deferred (2026-12-04).** keyring's
  `zbus-secret-service-keyring-store` 1.0.1 and tauri-plugin-single-instance 2.5.5 (also
  3.0.0-alpha.3) still require zbus 5, so moving Hangar's own code to zbus 6 would put two D-Bus
  stacks into the Linux build (the same reason that kept notify-rust out), and the port was not
  tried on a real desktop. Hangar stays on the newest zbus 5.x; Dependabot ignores zbus majors for
  `/src-tauri` (`.github/dependabot.yml`) until both dependencies have moved.
  What a port needs, from a trial port: zbus 6.0.0 removed the blocking API (`zbus::blocking`),
  renamed `zvariant::Value` to `Variant` (re-exported at the crate root), defers match rule and
  builder errors to `build()` and takes queue sizes as `NonZeroUsize` (zbus `CHANGELOG.md`,
  6.0.0). Every call then runs in `zbus::block_on`, which drives zbus's own runtime (zruntime) on
  the calling thread; after it returns, a helper thread keeps the connection served, so a
  connection built on one thread works from any other. It panics when called from inside another
  `block_on` future or a task zbus runs (zbus `utils.rs`, zruntime `runtime.rs`). Measured in WSL
  against a fake server with the trial port of `dbus.rs` on zbus 6.6.0: owner, click, close, a
  second notify, the launcher count's signal and the owner's loss all arrived, called from
  Tokio's blocking pool, a plain thread and the connecting thread
  (raw/2026-12-04-zbus6-port-measurement.md). The trial port is not in the code.
- tauri-plugin-notification 2.8 shows notifications through notify-rust; it has no per-session
  replace or withdraw and its own JavaScript API, a second path next to the WinRT one.

## Decision
`src-tauri/src/notify/dbus.rs` talks to `org.freedesktop.Notifications` with zbus directly:
no new crate, one connection and one signal thread for all clicks, on zbus 5 (zbus 6 deferred,
see above). The bookkeeping sits behind
the `Bus` trait in `src-tauri/src/notify/freedesktop.rs` and is unit tested on every platform.

## Behavior as built
- Title and body cleaned as on Windows (`clean_text`), body escaped only for `body-markup`,
  empty title becomes "Hangar". Capabilities are asked before every notification.
- One notification per session through `replaces_id`; closing a session closes it.
- Signals are believed only from the current owner of `org.freedesktop.Notifications`
  (`GetNameOwner` at connect, then `NameOwnerChanged`, itself believed only from
  `org.freedesktop.DBus`). A sender in the match rule would not do: zbus 5.19 does not check a
  well-known sender (`match_rule/mod.rs`, `matches`; not re-read for 6.6, the notifier's own
  check stays either way), and a signal sent straight to Hangar bypasses the bus's matching.
- `NotificationClosed` drops the session's id; a new server owner drops all ids, so no
  `replaces_id` of an old server reaches a new one.
- Two reader threads only parse and forward into a channel; one dispatch thread runs the click
  handlers, so a full signal queue cannot hold back method replies.
- A click (`default` action) brings the window to the front and switches to the session, only
  where the server has `actions`. Otherwise the notification only informs.
- No session bus or no server: `notify_session` returns `false`, the reason goes to stderr. Each
  call waits at most 1 s (`method_timeout`); measured in WSL with no server, the bus answered
  `ServiceUnknown` after 32 ms.

- `app_icon` is the `file://` URI of the icon the bundle carries next to the program
  (`icon_uri`), empty in a development build. Until 2026-12-22 it was always empty: Cinnamon 6
  (Linux Mint 22.3) then shows a light bulb and Plasma 6.8 no icon. An icon name works only where
  the icon is installed; for an AppImage it gives a broken picture, the URI of its mount the logo
  (tried by hand under both, [[linux-distributions-measurement]]).

## Open questions
> [!question] Unverified
> Which common servers report the `default` action (GNOME Shell, KDE Plasma, dunst, mako,
> xfce4-notifyd are expected to); not tried on a real desktop.

> [!question] Unverified
> Whether a click raises the window on Wayland: compositors usually refuse focus without an
> activation token, so the window may only be marked as wanting attention.

## Used in
- [[0013-linux-release]], [[agent-workflow-features]].
