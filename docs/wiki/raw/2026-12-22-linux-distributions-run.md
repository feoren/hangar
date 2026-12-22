# Hangar on Linux distributions (2026-12-22)

Own measurement on x64. Bundles: 0.23.0 (.deb, .rpm, .pkg.tar.zst, AppImage), before that 0.22.0
(.deb, AppImage) with the same outcome. Everything is drawn in software.

## Containers

`tools/linux-distros.sh <folder>`, podman, Xvfb 1600x1000, one clean container per distribution and
format, about 50 minutes for all. Checks: `install` (the package manager resolves everything),
`nofuse` (AppImage with `fusermount3` only, without libfuse2), `window` (number of colors in the
window's picture), `session` (a program starts, reads a typed line, sees its size), `shell` (login
shell), `send` (`hangar-send` found), `nosecret` / `secret` (without and with a Secret Service),
`notify`, `tray`, `remove` (nothing left).

| Distribution | Package | AppImage | WebKitGTK |
| --- | --- | --- | --- |
| Ubuntu 22.04 | .deb ok | ok | 2.50.4 |
| Ubuntu 24.04 | .deb ok | ok | 2.52.6 |
| Ubuntu 26.04 | .deb ok | ok | 2.52.6 |
| Ubuntu 26.10 | .deb ok | ok | 2.52.6 |
| Debian 12 | .deb ok | ok | 2.50.6 |
| Debian 13 | .deb ok | ok | 2.54.5 |
| Linux Mint 21.3 | .deb ok | ok | 2.50.4 |
| Linux Mint 22.3 | .deb ok | ok | 2.52.6 |
| Linux Mint 27 | .deb ok | ok | 2.52.6 |
| Pop!_OS 22.04 | .deb ok | ok | 2.50.4 |
| Fedora 44 | .rpm ok, `remove` leaves `/usr/lib/Hangar` | ok | 2.54.3 |
| Fedora 45 | .rpm ok, `remove` leaves `/usr/lib/Hangar` | ok | 2.54.5 |
| openSUSE Leap 16.1 | .rpm ok with `--allow-unsigned-rpm` | ok | 2.54.3 |
| openSUSE Tumbleweed | .rpm ok with `--allow-unsigned-rpm` | ok | 2.54.5 |
| Arch | .pkg.tar.zst ok | ok | 2.54.5 |
| Manjaro | .pkg.tar.zst ok | ok | 2.54.5 |

All 31 pictures of windows were looked at: each shows Hangar's content, none is blank. Pop!_OS has no
container image; it is Ubuntu 22.04 with Pop's own package sources on top. Its first run failed on
the preparation (keyring name, downgrades), not on Hangar; the second run is the one above.

Without any `fusermount` the AppImage says "No suitable fusermount binary found on the $PATH" and
starts with `--appimage-extract-and-run`.

## Desktops in virtual machines

QEMU with KVM, 4 GB, virtio-vga without 3D. Operated with the machine's own mouse and keyboard.

| System | Desktop | Bundle | Seen |
| --- | --- | --- | --- |
| Fedora 45 Workstation (live) | GNOME 51, Wayland | .rpm, AppImage | window, session, typing, notification, secret, removal, update |
| Linux Mint 22.3 (live) | Cinnamon, X11 | .deb, AppImage | window, session, typing, tray, notification, secret, removal |
| Arch (cloud image) | Plasma 6.8, Wayland | AppImage, .pkg.tar.zst | window, session, tray, notification, removal |
| Ubuntu 24.04 | GNOME 46, Wayland | .deb | update |
| Ubuntu 24.04 | Plasma 5.27, Wayland | .deb | update |
| Ubuntu 22.04 | GNOME 42, Wayland | .deb | window, session, update, removal |

- **Arch, KWallet**: the wallet's password dialog opened minimized in the taskbar. Until it was
  answered Hangar showed "No sessions started yet"; then the session came back.
- **Notification icon**: without `app_icon` Cinnamon showed a light bulb for the AppImage. With the
  icon's `file://` URI (debug build, started from a folder without a desktop file) it shows Hangar's.

## Update through pkexec

Two test builds, the second offered by a server in the machine. The call:
`/usr/bin/pkexec --disable-internal-agent /usr/bin/hangar install-update <version> <signature>`,
the package on stdin.

| | GNOME (Ubuntu 22.04, 24.04, Fedora 45) | Plasma 5.27 (Ubuntu 24.04) |
| --- | --- | --- |
| Dialog | "The administrator password is needed to install the Hangar update" | the same, with Hangar's icon |
| Cancel | exit 126, "Update" stays | **exit 127**, notice "was not installed. The administrator password was wrong ...", "Update" goes away |
| Wrong password | asks again without end | ends after three tries, exit 127, the same notice |
| No agent for the session (Hangar started over SSH) | not tried | exit 127 at once, no dialog |
| Right password | restart into the new version, session back | the same |

- polkitd under Plasma logs "FAILED to authenticate" for a cancel; pkexec prints "Not authorized",
  word for word the same for cancel, wrong password and no agent.
- **apt and `_apt`**: the package lay in `/var/tmp/hangar-update-<hex>/` (0700 root, file 0600);
  `apt-get install` succeeded all the same. The folder was gone afterwards.
- **apt busy** (`/var/lib/dpkg/lock-frontend` held for 80 s): after a minute Hangar says that it
  keeps waiting; the update then went through.
- **umask 000** in Hangar (Plasma, Fedora): no file of the package writable for group or others.
- **`pkexec /usr/bin/hangar`** without arguments: "Hangar must not run as root", exit 1, no window, no
  files in root's home (Ubuntu 22.04, 24.04, Fedora 45). polkit 0.105 (Ubuntu 22.04) shows the
  update's text for this call too; the later ones show their general text.
- **Fedora live, disk nearly full**: dnf refused ("needs 51MB more space on the / filesystem"), the
  installed version stayed as it was. Hangar's notice shows "Update failed: Size Upgrading: hangar
  x86..." and cuts off before the reason.

`umask 000` and `umask 077` in the caller, then `pkexec /usr/bin/sh -c umask`:

| System | pkexec | From 000 | From 077 |
| --- | --- | --- | --- |
| Ubuntu 22.04 | 0.105 | 0022 | 0022 |
| Ubuntu 24.04 | 124 | 0022 | 0022 |
| Debian 13 | 126 | 0000 | 0077 |
| Fedora 45 | 127 | 0000 | 0077 |
| openSUSE Leap 16.1 | 127 | 0022 | 0022 |
| openSUSE Tumbleweed | 128 | 0022 | 0022 |
| Arch | 128 | 0000 | 0077 |

Containers, except Ubuntu 24.04 and Arch, which were confirmed in the virtual machines.

## The window grows on GNOME with Wayland

`main-window.json` after each start and Alt+F4, first start without the file (Fedora 45, .rpm):

| Start | Before | After the fix |
| --- | --- | --- |
| 1 | 1332 x 889 | 1280 x 800 |
| 2 | 1384 x 978 | 1280 x 800 |
| 3 | maximized by GNOME | 1280 x 800 |
| 4 | | 1280 x 800 |

Ubuntu 22.04 (GNOME 42) grew the same way: 1332 x 889 after the first start. With `GDK_BACKEND=x11` 1280 x 800 at every start, before and after. tao 0.37.2
(`src/platform_impl/linux/window.rs`) takes `inner_size` from the configure event, which on Wayland
covers the title bar and shadow GTK draws (+52 x +89); `set_inner_size` is `gtk_window_resize`,
which means the content. The fix stores the size of the webview. Plasma on Wayland kept its size.

Not covered: a real graphics driver, Pop!_OS, openSUSE and Manjaro on their own desktops, updates on
openSUSE, a mixed-DPI setup.
