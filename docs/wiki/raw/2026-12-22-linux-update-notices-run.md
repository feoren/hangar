# Linux update notices: measurements after the desktop tests

Own measurements, 2026-12-22, continuing 2026-12-22-linux-packages-measurement.md.

- **Tooltip.** WebKitGTK 4.1 (2.52.6) in a GTK window under Xvfb, a button with a `title`, the mouse
  resting on it. The title changed, or was removed, by script: 3.5 s later the old tooltip still
  stands. After a mouse move of a few pixels it shows the new title, or goes. Without a title at
  the time of hovering none appears.
- **Failed installation.** A package installed with an 8 KiB file system on a folder it writes to,
  end of the output:
  - Fedora 45, dnf: `Running transaction` / `Transaction failed: Rpm transaction failed.` /
    `- installing package ... needs 12KB more space on the ... filesystem`.
  - Tumbleweed, zypper: `installing package ... needs 12KB more space on the ... filesystem` /
    `error]` / `Installation of ... failed:` / `Error: Subprocess failed. ...` /
    `Abort, retry, ignore? [a/r/i] (a): a` / `Problem occurred during or after ...` /
    `Installation has been aborted as directed.` / `Please see the above error message for a hint.`
  - Debian 12, apt: `dpkg: error processing archive ... (--unpack):` / `cannot copy extracted data
    ...: failed to write (No space left on device)` / `Errors were encountered while processing:` /
    the file / `E: Sub-process /usr/bin/dpkg returned an error code (1)`.
- **File list of `Hangar-0.23.0-1.x86_64.rpm`** (header): `/usr/lib/Hangar` is an entry of type
  folder, `/usr/lib/Hangar/licenses`, `licenses/fonts` and the folders of the fonts are not.
