#!/bin/bash
# Runs inside the distribution under test (tools/linux-distros.sh). PACKAGE is the file to install.
set -uo pipefail
export DEBIAN_FRONTEND=noninteractive
package="/packages/${PACKAGE:-}"
appimage=/shared/home/Hangar.AppImage

family() {
  if command -v apt-get; then echo apt
  elif command -v dnf; then echo dnf
  elif command -v zypper; then echo zypper
  else echo pacman; fi | tail -1
}

# The libraries an AppImage takes from the system (the exclude list of the AppImage project):
# every desktop has them, a container does not. libGLESv2 is on no list: WebKitGTK opens it at run
# time and draws nothing without it. No libfuse2 here.
desktop_libs() {
  case "$(family)" in
    apt)
      local sound=libasound2
      apt-cache show libasound2t64 >/dev/null 2>&1 && sound=libasound2t64
      apt-get install -y --no-install-recommends libegl1 libgles2 libgl1 libgl1-mesa-dri libgbm1 "$sound" \
        libfontconfig1 libfreetype6 libharfbuzz0b libfribidi0 libwayland-client0 libx11-6 \
        libx11-xcb1 libexpat1 libdrm2 libgmp10 libcom-err2 libgpg-error0 zlib1g fonts-dejavu-core
      ;;
    dnf)
      dnf install -y --setopt=install_weak_deps=False mesa-libEGL libglvnd-gles mesa-libGL mesa-libgbm \
        mesa-dri-drivers alsa-lib fontconfig freetype harfbuzz fribidi libwayland-client libX11 \
        libX11-xcb libxcb expat libdrm gmp libcom_err libgpg-error zlib dejavu-sans-fonts
      ;;
    zypper)
      zypper -n install --no-recommends Mesa-libEGL1 Mesa-libGLESv2-2 Mesa-libGL1 Mesa-dri libgbm1 libasound2 \
        libfontconfig1 libfreetype6 libharfbuzz0 libfribidi0 libwayland-client0 libX11-6 \
        libX11-xcb1 libexpat1 libdrm2 libgmp10 libcom_err2 libgpg-error0 libz1 dejavu-fonts
      ;;
    pacman)
      pacman -S --noconfirm --needed mesa libglvnd alsa-lib fontconfig freetype2 harfbuzz fribidi \
        wayland libx11 libxcb expat libdrm gmp e2fsprogs libgpg-error zlib ttf-dejavu
      ;;
  esac
}

# Libraries `$1` and its own copies in the image need and the system lacks.
missing_libs() {
  if command -v ldd >/dev/null; then
    LD_LIBRARY_PATH="${2:-}" ldd "$1" 2>/dev/null | awk '/not found/ { print $1 }' | sort -u | paste -sd' '
  fi
}

webkit() {
  case "$(family)" in
    apt) dpkg-query -W -f '${Version}' libwebkit2gtk-4.1-0 ;;
    dnf) rpm -q --qf '%{VERSION}' webkit2gtk4.1 ;;
    zypper) rpm -q --qf '%{VERSION}' libwebkit2gtk-4_1-0 ;;
    pacman) pacman -Q webkit2gtk-4.1 | cut -d' ' -f2 ;;
  esac 2>/dev/null
}

# After a package install: what came with it, and whether the program finds its libraries.
report() {
  local missing
  missing="$(missing_libs /usr/bin/hangar)"
  [ -n "$missing" ] && echo "detail: missing $missing"
  echo "detail: WebKitGTK $(webkit)"
  [ -z "$missing" ]
}

leftovers() {
  find / -xdev \( -path /proc -o -path /sys -o -path /shared -o -path /packages -o -path /tools \
    -o -path /var/lib/dpkg -o -path /var/cache -o -path /var/log -o -path /tmp \) -prune \
    -o -iname '*hangar*' -print 2>/dev/null | sed 's/^/leftover: /'
}

case "$1" in
  prepare)
    grep -q ':1000:' /etc/passwd || echo 'tester:x:1000:1000::/shared/home:/bin/bash' >>/etc/passwd
    grep -q ':1000:' /etc/group || echo 'tester:x:1000:' >>/etc/group
    mkdir -p /run/tester && chown 1000:1000 /run/tester && chmod 700 /run/tester
    if [ "$2" = pop-22.04 ]; then
      # Pop!_OS has no container image: Ubuntu's, upgraded from System76's own repositories. The
      # key is taken by its full fingerprint, so apt checks the signature against the right one.
      key=63C46DF0140D738961429F4E204DD8AEC33A7AFF
      apt-get update -qq && apt-get install -y -qq ca-certificates curl gnupg
      curl -fsSL "https://keyserver.ubuntu.com/pks/lookup?op=get&options=mr&search=0x$key" |
        gpg --dearmor -o /usr/share/keyrings/pop.gpg
      gpg --show-keys --with-colons /usr/share/keyrings/pop.gpg | grep -q "^fpr:.*:$key:" || exit 1
      for part in release ubuntu; do
        [ "$part" = ubuntu ] && suites="jammy jammy-updates jammy-security" || suites=jammy
        for suite in $suites; do
          # The mirror of Ubuntu keeps Ubuntu's own signature; its key is already in the image.
          main=main ring=pop.gpg
          [ "$part" = ubuntu ] && main="main universe" ring=ubuntu-archive-keyring.gpg
          echo "deb [signed-by=/usr/share/keyrings/$ring] https://apt.pop-os.org/$part $suite $main"
        done
      done >/etc/apt/sources.list
      printf 'Package: *\nPin: release o=pop-os-release\nPin-Priority: 1001\n' >/etc/apt/preferences.d/pop
      # System76's systemd is older than the one in Ubuntu's image; a real Pop!_OS starts with it.
      apt-get update && apt-get dist-upgrade -y --allow-downgrades
    fi
    case "$(family)" in
      apt) apt-get update ;;
      dnf) dnf makecache ;;
      zypper) zypper -n refresh ;;
      pacman) pacman -Syu --noconfirm ;;
    esac
    ;;
  install-deb) apt-get install -y "$package" && report ;;
  install-rpm)
    if [ "$(family)" = dnf ]; then
      dnf install -y "$package" && report
    elif zypper -n install "$package"; then
      report
    else
      echo "detail: needs --allow-unsigned-rpm"
      zypper -n install --allow-unsigned-rpm "$package" && report
    fi
    ;;
  install-pkg.tar.zst) pacman -U --noconfirm "$package" && report ;;
  install-AppImage)
    cp "$package" "$appimage" && chmod +x "$appimage" && chown 1000:1000 "$appimage" || exit 1
    desktop_libs || exit 1
    cd /tmp && rm -rf squashfs-root && "$appimage" --appimage-extract >/dev/null || exit 1
    missing="$(missing_libs squashfs-root/usr/bin/hangar /tmp/squashfs-root/usr/lib)"
    rm -rf squashfs-root
    [ -n "$missing" ] && echo "detail: missing $missing"
    [ -z "$missing" ]
    ;;
  nofuse)
    # Nothing on the system can mount an image: what the person reads, and the way around it.
    if command -v fusermount fusermount3 >&2; then echo "a fusermount is already there"; exit; fi
    said="$(timeout 10 "$appimage" --version 2>&1 </dev/null | grep -v '^$' | head -1)"
    echo "without: ${said:0:90}"
    ;;
  fuse)
    # The package that brings fusermount3, on every desktop through xdg-document-portal or gvfs.
    case "$(family)" in
      apt) apt-get install -y --no-install-recommends fuse3 ;;
      dnf) dnf install -y fuse3 ;;
      zypper) zypper -n install fuse3 ;;
      pacman) pacman -S --noconfirm --needed fuse3 ;;
    esac
    ;;
  remove-deb) apt-get remove -y hangar && leftovers ;;
  remove-rpm)
    if [ "$(family)" = dnf ]; then dnf remove -y hangar; else zypper -n remove hangar; fi && leftovers
    ;;
  remove-pkg.tar.zst) pacman -Rs --noconfirm "$(pacman -Qq | grep '^hangar')" && leftovers ;;
  remove-AppImage) rm -f "$appimage" && leftovers ;;
  stop)
    # Everything the user runs, not one process: an image that unpacked itself waits in a parent of
    # its own, and an app left over would take the next start as a second one of itself.
    signal=TERM
    for try in 1 2 3 4 5 6 7 8 9 10 11 12; do
      running=0
      for folder in /proc/[0-9]*; do
        pid="${folder#/proc/}"
        [ "$(stat -c %u "$folder" 2>/dev/null)" = 1000 ] && [ -n "$(tr -d '\0' <"$folder/cmdline" 2>/dev/null)" ] || continue
        running=1
        kill "-$signal" "$pid" 2>/dev/null
      done
      [ "$running" -eq 0 ] && exit 0
      sleep 0.5
      [ "$try" -ge 8 ] && signal=KILL
    done
    ;;
esac
