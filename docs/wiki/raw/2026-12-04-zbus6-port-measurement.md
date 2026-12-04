# zbus 6 port of the Linux notifications and launcher count: measurement

- Date: 2026-12-04
- Platform: WSL2 Ubuntu 26.04.1 LTS, kernel 6.18.58.1-microsoft-standard-WSL2,
  D-Bus Message Bus Daemon 1.16.2, cargo 1.100.0
- Crate: zbus 6.6.0 (default features, runtime `default-rt` = zruntime 0.2.4, no `tokio` feature)
- Code under test: a trial zbus 6 port of `src-tauri/src/notify/dbus.rs` (not merged; the code
  stays on zbus 5), included unchanged (`#[path]`) into a probe
  program with stand-ins for the notify module's types; a fake `org.freedesktop.Notifications`
  server built with zbus 6's `#[interface]` in the same process on its own connection. The
  launcher count's call pattern (connect on one blocking thread, `emit_signal` on another) is
  repeated in the probe and watched by a third connection.
- Calls: `connect` on the main thread; `GetCapabilities` and `Notify` from Tokio's blocking pool
  (`Runtime::spawn_blocking`); `CloseNotification` from a plain thread; a second `Notify` from the
  main thread; finally the server connection dropped.

Command:

```
dbus-run-session -- ./target/debug/zbus6-probe
```

Output:

```
server owns org.freedesktop.Notifications as :1.0
ok: initial owner: OwnerChanged(Some(":1.0"))
ok: click: ActionInvoked { sender: Some(":1.0"), id: 7, action: "default" }
ok: closed: NotificationClosed { sender: Some(":1.0"), id: 7 }
ok: second click: ActionInvoked { sender: Some(":1.0"), id: 8, action: "default" }
ok: launcher update application://Hangar.desktop {"count-visible": OwnedVariant(Bool(true)), "count": OwnedVariant(I64(3))}
ok: server gone: OwnerChanged(None)
probe passed
```

Repeated 10 times in a row: 10 x `probe passed`.
