#!/usr/bin/env bash
# Installs Hangar's Linux bundles on every supported distribution and checks that the app works:
# one container per distribution and format, an X display in a container of its own.
#
# Usage, on a Linux with podman (WSL works):
#   tools/linux-distros.sh <folder with .deb, .rpm, .pkg.tar.zst, .AppImage> [name or format ...]
#   tools/linux-distros.sh ~/packages                 everything
#   tools/linux-distros.sh ~/packages fedora-45 rpm   one distribution, or one format on all
#   tools/linux-distros.sh --list                     the names
#
# Per distribution: install with the package manager, first start without any configuration, a
# session that takes typed input and finds hangar-send, the login shell, all of it without and with
# a Secret Service, a notification, the tray icon, removal without leftovers. The AppImage gets only
# the libraries every desktop has (inside.sh, `desktop_libs`), never libfuse2, and is also started
# where nothing can mount it.
#
# Pictures, logs and results.tsv go to $HANGAR_DISTROS_OUT (default ~/hangar-distros); the table is
# printed at the end. The exit code is 1 when any check failed. Look at the pictures too: a check
# counts the colors of the window and catches a blank one, not a wrong one.
#
# What this does not show: Wayland, a real graphics driver, a real desktop's notification area,
# self-update. Those need the virtual machines of
# docs/wiki/pages/syntheses/linux-distributions.md.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/linux-distros"
# name | image | native package format ("-": none, only the AppImage)
systems="
ubuntu-22.04|docker.io/library/ubuntu:22.04|deb
ubuntu-24.04|docker.io/library/ubuntu:24.04|deb
ubuntu-26.04|docker.io/library/ubuntu:26.04|deb
ubuntu-26.10|docker.io/library/ubuntu:26.10|deb
debian-12|docker.io/library/debian:12|deb
debian-13|docker.io/library/debian:13|deb
mint-21.3|docker.io/linuxmintd/mint21.3-amd64|deb
mint-22.3|docker.io/linuxmintd/mint22.3-amd64|deb
mint-27|docker.io/linuxmintd/mint27-amd64|deb
pop-22.04|docker.io/library/ubuntu:22.04|deb
fedora-44|docker.io/library/fedora:44|rpm
fedora-45|docker.io/library/fedora:45|rpm
leap-16.1|registry.opensuse.org/opensuse/leap:16.1|rpm
tumbleweed|registry.opensuse.org/opensuse/tumbleweed:latest|rpm
arch|docker.io/library/archlinux:latest|pkg.tar.zst
manjaro|docker.io/manjarolinux/base:latest|pkg.tar.zst
"
systems="$(printf '%s' "$systems" | sed '/^$/d')"

if [ "${1:-}" = --list ]; then
  cut -d'|' -f1 <<<"$systems"
  exit 0
fi
packages="${1:-}"
if [ ! -d "$packages" ]; then
  echo "Usage: $0 <folder with the packages> [name or format ...], or --list" >&2
  exit 2
fi
packages="$(cd "$packages" && pwd)"
shift
command -v podman >/dev/null || { echo "podman is missing." >&2; exit 2; }

out="${HANGAR_DISTROS_OUT:-$HOME/hangar-distros}"
work="$out/.work"
desktop=hangar-distro-desktop
target=hangar-distro-target
mkdir -p "$out" "$work"/{x11,bus,shared}
chmod 1777 "$work/x11" "$work/bus"
results="$out/results.tsv"
: >"$results"

# The target first: it shares the desktop's shared memory, which podman counts as a dependency.
cleanup() {
  podman rm -f -t 0 "$target" >/dev/null 2>&1
  podman rm -f -t 0 "$desktop" >/dev/null 2>&1
}
trap cleanup EXIT
cleanup

podman build -q -t hangar-distro-desktop "$here" >/dev/null || exit 2

system="" format="" dir=""
# note <check> <ok|fail|info> [detail]
note() {
  printf '%s\t%s\t%s\t%s\t%s\n' "$system" "$format" "$1" "$2" "${3:-}" >>"$results"
  printf '  %-12s %-4s %s\n' "$1" "$2" "${3:-}"
}
in_desktop() { podman exec -u 1000 -e DISPLAY=:7 "$desktop" bash /tools/drive.sh "$@"; }
as_root() { podman exec -e PACKAGE="$file" "$target" bash /tools/inside.sh "$@"; }

# phase <nofuse|first|bare|full> <program>: starts Hangar as the user, drives it, takes its results.
phase() {
  local name="$1" bus=bare check state detail
  shift
  [ "$name" = full ] && bus=full
  in_desktop "seed-$name" || true
  podman exec -d -u 1000 -w /shared/home \
    -e HOME=/shared/home -e USER=tester -e SHELL=/bin/bash -e LANG=C.UTF-8 -e DISPLAY=:7 \
    -e XDG_RUNTIME_DIR=/run/tester -e XDG_SESSION_TYPE=x11 \
    -e DBUS_SESSION_BUS_ADDRESS="unix:path=/bus/$bus" \
    "$target" bash -c 'exec "$@" >"/shared/'"$name"'.log" 2>&1' run "$@" >/dev/null
  while IFS=$'\t' read -r check state detail; do
    [ -n "$check" ] && note "$check" "$state" "$detail"
  done < <(in_desktop "$name")
  as_root stop
  cp "$work/shared/$name".* "$dir/" 2>/dev/null
}

run() {
  local image="$1" program state detail
  dir="$out/$system-$format"
  rm -rf "$dir" "$work/shared"
  mkdir -p "$dir" "$work/shared/home"
  # A checkout from Windows has no executable bit, and Hangar starts the program itself.
  cp "$here/probe" "$work/shared/home/probe" && chmod 755 "$work/shared/home/probe"
  chown -R 1000:1000 "$work/shared" 2>/dev/null || chmod -R 777 "$work/shared"
  echo "== $system, $format"
  if ! podman pull -q "$image" >/dev/null 2>"$dir/pull.log"; then
    note image fail "$image cannot be pulled"
    return
  fi
  podman run -d --name "$desktop" --ipc shareable -u 1000:1000 \
    -v "$work/x11:/tmp/.X11-unix" -v "$work/bus:/bus" -v "$work/shared:/shared" -v "$here:/tools:ro" \
    hangar-distro-desktop bash /tools/drive.sh desktop >/dev/null
  # SYS_ADMIN and /dev/fuse only so that an AppImage can mount itself, as on a real machine.
  podman run -d --name "$target" --ipc "container:$desktop" --device /dev/fuse --cap-add SYS_ADMIN \
    -v "$work/x11:/tmp/.X11-unix" -v "$work/bus:/bus" -v "$work/shared:/shared" \
    -v "$here:/tools:ro" -v "$packages:/packages:ro" \
    "$image" sleep infinity >/dev/null
  as_root prepare "$system" >"$dir/prepare.log" 2>&1 || note prepare fail "see prepare.log"
  as_root "install-$format" >"$dir/install.log" 2>&1
  state=$?
  detail="$(sed -n 's/^detail: //p' "$dir/install.log" | paste -sd';')"
  if [ "$state" -ne 0 ]; then
    note install fail "$detail"
    cleanup
    return
  fi
  note install ok "$detail"
  program=hangar
  if [ "$format" = AppImage ]; then
    program=/shared/home/Hangar.AppImage
    note bare_start info "$(as_root nofuse 2>"$dir/nofuse.log")"
    phase nofuse "$program" --appimage-extract-and-run
    rm -rf "$work/shared/home/"{.config,.local,.cache}
    as_root fuse >"$dir/fuse.log" 2>&1 || note prepare fail "see fuse.log"
  fi
  phase first "$program"
  phase bare "$program"
  phase full "$program"
  detail="$(as_root "remove-$format" 2>&1 | tee "$dir/remove.log" | sed -n 's/^leftover: //p' | paste -sd' ')"
  if [ -z "$detail" ]; then note remove ok; else note remove fail "$detail"; fi
  cleanup
}

wanted() {
  local word
  [ "$#" -eq 2 ] && return 0
  local name="$1" kind="$2" named=0 kinded=0 name_hit=1 kind_hit=1
  shift 2
  for word in "$@"; do
    case "$word" in
      deb | rpm | pkg.tar.zst | AppImage)
        kinded=1
        [ "$word" = "$kind" ] && kind_hit=0
        ;;
      *)
        named=1
        [ "$word" = "$name" ] && name_hit=0
        ;;
    esac
  done
  { [ "$named" -eq 0 ] || [ "$name_hit" -eq 0 ]; } && { [ "$kinded" -eq 0 ] || [ "$kind_hit" -eq 0 ]; }
}

while IFS='|' read -r system image native; do
  for format in "$native" AppImage; do
    file="$(find "$packages" -maxdepth 1 -name "*.$format" -printf '%f\n' | sort | tail -1)"
    if [ -n "$file" ] && wanted "$system" "$format" "$@"; then run "$image" </dev/null; fi
  done
done <<<"$systems"

echo
awk -F'\t' '
  BEGIN {
    n = split("install nofuse window session shell send nosecret secret notify tray remove", column, " ")
    printf "| System | Format |"; for (i = 1; i <= n; i++) printf " %s |", column[i]
    printf "\n| --- | --- |"; for (i = 1; i <= n; i++) printf " --- |"; print ""
  }
  {
    key = $1 "\t" $2
    if (!(key in seen)) { seen[key] = 1; order[++rows] = key }
    # A check that ran twice counts as failed when either run failed.
    if (cell[key, $3] != "fail") cell[key, $3] = $4
  }
  END {
    for (r = 1; r <= rows; r++) {
      split(order[r], id, "\t"); printf "| %s | %s |", id[1], id[2]
      for (i = 1; i <= n; i++) { v = cell[order[r], column[i]]; printf " %s |", v == "" ? "" : v }
      print ""
    }
  }' "$results" | tee "$out/table.md"
! grep -q $'\tfail\t' "$results"
