# Hangar on real Linux desktops in a virtual machine (2026-12-13)

Own measurement. QEMU 8.2.2 with KVM, Ubuntu 24.04.5, 8 cores, 10 GB, virtio-vga without 3D, so
everything is drawn in software (llvmpipe). Hangar 0.22.0-1028, the released bundles. Operated with
the machine's own mouse and keyboard.

| Desktop | Session | Bundle | Result |
| --- | --- | --- | --- |
| GNOME 46 | Wayland | .deb | starts, terminal, Ctrl+C, resize, bracketed paste with umlauts, tray, restore |
| GNOME 46 | X11 | .deb | starts, restore, secrets, dictation |
| KDE Plasma 5 | Wayland | AppImage | starts, terminal, tray, no AppImage variable in the shell |
| KDE Plasma 5 | X11 | .deb | starts, terminal, restore |

- **Secret Service** (gnome-keyring): after a login with the password a key is stored
  (`service=hangar`, schema `org.freedesktop.Secret.Generic`). After an automatic login there is no
  default keyring and Hangar says "The key could not be stored."
- **Dictation**: a synthetic voice through a PipeWire virtual microphone, right Ctrl held for 5 s
  under X11: "Please list all files in this folder." arrived word for word. Under Wayland not tried.
- **Tray**: shown by GNOME with Ubuntu's AppIndicator extension and by Plasma; a left click opens the
  menu on both, not the window. Without the extension (`org.kde.StatusNotifierWatcher` has no
  owner) closing hid the window with nothing to bring it back except starting Hangar again.
- **Fix checked** (debug build of the working tree, GNOME on Wayland): without the extension closing
  minimizes the window and the dock brings it back; with the extension it hides as before.
- **Load while nothing happens**, 100 % is one core: WebKitWebProcess 235 % and gnome-shell 238 %
  with the window in view; 2 % and 1 % when Hangar starts with GNOME's animations switched off;
  0 % while hidden. After the coffee button's glow was limited to three rounds still 158 % and
  128 % with no running session. The CPU and memory curves in the sidebar are the likely rest (not
  isolated). A machine with a working graphics driver was not measured.
- KDE on Wayland shows the generic Wayland icon in the title bar for the AppImage.

Not covered: notifications, the launcher count, a real microphone, self-update of the AppImage,
KWallet as the only secret store, a physical graphics card.
