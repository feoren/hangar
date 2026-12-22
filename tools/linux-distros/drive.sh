#!/bin/bash
# Runs in the desktop container (tools/linux-distros.sh): brings the desktop up, prepares Hangar's
# files, and operates the window with a mouse and a keyboard. Prints `<check>\t<state>\t<detail>`.
set -u
home=/shared/home
config="$home/.config/com.feoren.hangar"
data="$home/.local/share/com.feoren.hangar"
answer=/shared/probe.txt

say() { printf '%s\t%s\t%s\n' "$1" "$2" "${3:-}"; }
value() { sed -n "s/^$1=//p" "$answer" 2>/dev/null; }
# until <seconds> <command...>
until_true() {
  local left=$(($1 * 4))
  shift
  while [ "$left" -gt 0 ]; do
    "$@" >/dev/null 2>&1 && return 0
    sleep 0.25
    left=$((left - 1))
  done
  return 1
}
window() { xdotool search --onlyvisible --name '^Hangar' | head -1 | grep .; }
shown() { window && colors_enough; }
# A blank or crashed page is a handful of colors; Hangar's has hundreds.
colors() { import -window "$(window)" png:- 2>/dev/null | identify -format '%k' - 2>/dev/null; }
colors_enough() { [ "$(colors)" -gt 150 ]; }
close_window() { wmctrl -i -c "$(window)"; }
picture() { import -window root "/shared/$1.png"; }
type_line() {
  # Into the terminal's own area, right of the sidebar.
  xdotool mousemove 800 450 click 1
  sleep 0.5
  xdotool type --delay 40 "$1"
  xdotool key Return
}

check_window() {
  if until_true 60 shown; then
    sleep 2
    say window ok "$(colors) colors"
  else
    picture "$1"
    say window fail "$(tail -1 "/shared/$1.log" 2>/dev/null)"
    return 1
  fi
}

check_session() {
  rm -f "$answer"
  if ! until_true 30 test -f /shared/probe.ready; then
    say session fail "the program did not start"
    return 1
  fi
  sleep 2
  type_line 'hello linux'
  if ! until_true 10 test -f "$answer"; then
    say session fail "typed text did not arrive"
    return 1
  fi
  # The output needs a moment to show before anything takes the picture.
  if [ "$(value typed)" = 'hello linux' ] && [ -z "$(value leaked)" ]; then
    say session ok "$(value size)"
  else
    say session fail "typed '$(value typed)', leaked '$(value leaked)'"
  fi
  # 0: members listed, 4: Hangar answered that this session is in no link group. Both need the
  # endpoint and the session's token.
  if [[ "$(value send_exit)" =~ ^[04]$ ]]; then say send ok "$(value send)"; else say send fail "$(value send) exit $(value send_exit)"; fi
}

seed() {
  rm -f /shared/probe.ready "$answer" "$home/shell.txt"
  mkdir -p "$home/project"
  if ! grep -q '"probe"' "$config/profiles.toml"; then
    cat >>"$config/profiles.toml" <<'TOML'

[[profile]]
id = "probe"
name = "Probe"
command = "/shared/home/probe"
icon = "P"
secret_env = ["HANGAR_PROBE_SECRET"]
TOML
  fi
  cat >"$data/workspace.json" <<JSON
{"version":1,"activeKey":"00000000-0000-4000-8000-000000000001","sessions":[
{"key":"00000000-0000-4000-8000-000000000001","profileId":"probe","cwd":"$home/project","title":"Probe","order":0},
{"key":"00000000-0000-4000-8000-000000000002","profileId":"shell","cwd":"$home/project","title":"Shell","order":1}]}
JSON
}

case "$1" in
  desktop)
    rm -f /tmp/.X11-unix/X7 /bus/*
    Xvfb :7 -screen 0 1280x800x24 -ac -noreset &
    export DISPLAY=:7
    until_true 10 xdotool getmouselocation
    openbox &
    # One bus without any desktop service and one with all of them. Neither starts services by
    # itself: a container's own service files must not answer for the desktop.
    for bus in bare full; do
      sed '/standard_session_servicedirs/d' /usr/share/dbus-1/session.conf >"/tmp/$bus.conf"
      dbus-daemon --config-file="/tmp/$bus.conf" --address="unix:path=/bus/$bus" --nofork --nopidfile &
    done
    until_true 10 test -S /bus/full
    export DBUS_SESSION_BUS_ADDRESS=unix:path=/bus/full HOME=/tmp
    python3 /tools/services.py /tmp/services.log &
    # An unlocked login keyring; the password is this throwaway container's only.
    printf 'test' | gnome-keyring-daemon --unlock --components=secrets --foreground &
    wait
    ;;
  seed-first | seed-nofuse) true ;;
  nofuse)
    # Where nothing can mount an image, it unpacks itself when asked to.
    check_window nofuse | sed 's/^window/nofuse/'
    ;;
  seed-bare) seed ;;
  seed-full)
    seed
    export DBUS_SESSION_BUS_ADDRESS=unix:path=/bus/full HOME=/tmp
    printf 'from-the-keyring' | secret-tool store --label=probe service hangar username probe/HANGAR_PROBE_SECRET
    python3 - "$data/localstorage/tauri_localhost_0.localstorage" <<'PY'
import json, sqlite3, sys
# WebKit's own localStorage file: values are UTF-16 text in a BLOB.
db = sqlite3.connect(sys.argv[1])
row = db.execute("SELECT value FROM ItemTable WHERE key='hangar.settings'").fetchone()
settings = json.loads(row[0].decode("utf-16-le")) if row else {}
settings["keepInTray"] = True
db.execute("REPLACE INTO ItemTable (key, value) VALUES ('hangar.settings', ?)", (json.dumps(settings).encode("utf-16-le"),))
db.commit()
PY
    ;;
  first)
    check_window first || exit 0
    picture first
    close_window
    ;;
  bare)
    check_window bare || exit 0
    check_session || { picture bare; exit 0; }
    # No Secret Service: the session starts all the same, only without the value.
    if [ "$(value secret)" = none ]; then say nosecret ok; else say nosecret fail "$(value secret)"; fi
    picture bare
    xdotool key ctrl+Tab
    sleep 2
    type_line 'echo shell-$((40+2)) | tee ~/shell.txt'
    if until_true 10 grep -q shell-42 "$home/shell.txt"; then say shell ok; else say shell fail "no output of the login shell"; fi
    sleep 1
    picture shell
    mv -f /shared/shell.png /shared/bare.shell.png
    ;;
  full)
    : >/tmp/services.log
    check_window full || exit 0
    check_session || { picture full; exit 0; }
    if [ "$(value secret)" = from-the-keyring ]; then say secret ok; else say secret fail "$(value secret)"; fi
    # The program ends while another window has the focus: that is what the desktop is told of.
    xterm -T elsewhere -geometry 40x5-0-0 &
    until_true 5 xdotool search --onlyvisible --name elsewhere
    xdotool windowactivate --sync "$(xdotool search --onlyvisible --name elsewhere | head -1)"
    if until_true 20 grep -q ^notify /tmp/services.log; then
      say notify ok "$(sed -n 's/^notify //p' /tmp/services.log | head -1)"
    else
      say notify fail "nothing arrived"
    fi
    kill %1
    picture full
    # With the tray icon, closing hides the window and the app stays.
    if ! grep -q ^tray /tmp/services.log; then
      say tray fail "no icon registered"
      exit 0
    fi
    close_window
    hidden() { ! window; }
    if until_true 10 hidden && sleep 2 && dbus-send --bus=unix:path=/bus/full --print-reply \
      --dest="$(sed -n 's/^tray \([^ ]*\) .*/\1/p' /tmp/services.log | tail -1)" / \
      org.freedesktop.DBus.Peer.Ping >/dev/null 2>&1; then
      say tray ok
    else
      say tray fail "the app did not stay behind its icon"
    fi
    ;;
esac
