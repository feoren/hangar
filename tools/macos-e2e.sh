#!/usr/bin/env bash
# Start test of a built Hangar.app on a macOS CI runner (.github/workflows/ci.yml, ADR 0017).
#
# Usage: macos-e2e.sh <Hangar.app> <report folder>
#
# No test code is in the app: the script writes a saved session into Hangar's own files, and
# Hangar restores it at start like any other. The session runs a probe script that reports what
# it sees:
#   - its terminal query is answered, so output reached the window and input came back;
#   - PATH holds a folder only the login shell's dotfiles add, and the locale is UTF-8;
#   - hangar-send is on PATH and the running app accepts its message;
#   - the output ends up in the saved scrollback;
#   - the program and its child process end when Hangar is told to quit.
#
# It writes into the home folder (dotfiles, Hangar's data), so it runs on CI only.
set -euo pipefail

app=${1:?path of Hangar.app}
report=${2:?report folder}
if [ "${CI:-}" != true ]; then
  echo "This changes dotfiles and Hangar's data; it runs on CI only." >&2
  exit 2
fi
data="$HOME/Library/Application Support/com.feoren.hangar"
if [ -e "$data" ]; then
  echo "$data exists already; not touching it." >&2
  exit 2
fi

work="$HOME/hangar-ci"
out="$work/out"
key=00000000-0000-4000-8000-000000000001
mkdir -p "$data" "$report" "$out" "$work/probe" "$work/web" "$work/login-bin"
for file in .zprofile .zshrc .bash_profile .profile; do
  printf '\nexport PATH="%s:$PATH"\n' "$work/login-bin" >>"$HOME/$file"
done

cat >"$work/probe.sh" <<'END_PROBE'
#!/bin/bash
out="$HOME/hangar-ci/out"
# The window attaches its input handler just after the start.
sleep 3
stty raw -echo
printf '\033[6n'
reply=
IFS= read -r -s -t 30 -d R reply
stty sane
printf '%s' "$reply" >"$out/reply"
printf '%s\n' "$PATH" >"$out/path"
printf '%s\n' "${LC_CTYPE:-}" >"$out/ctype"
status=0
hangar-send web "hello from the probe" >"$out/send" 2>&1 || status=$?
echo "exit=$status" >>"$out/send"
printf 'HANGAR_PROBE_%s\n' OUTPUT
sleep 600 &
echo "$$ $!" >"$out/pids"
wait
END_PROBE
chmod +x "$work/probe.sh"

cat >"$data/profiles.toml" <<END_PROFILES
[[profile]]
id = "ci-probe"
name = "CI probe"
command = "$work/probe.sh"
version_args = []
END_PROFILES
cat >"$data/workspace.json" <<END_WORKSPACE
{"version":1,"activeKey":"$key","sessions":[
  {"key":"$key","profileId":"ci-probe","cwd":"$work/probe","title":"CI probe","order":0}]}
END_WORKSPACE
cat >"$data/partner-projects.json" <<END_PARTNERS
{"projects":[{"name":"probe","folder":"$work/probe"},{"name":"web","folder":"$work/web"}],
 "pairs":[["probe","web"]]}
END_PARTNERS

# The environment of a start from the Dock: a short PATH, no SHELL and no locale.
env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" TMPDIR="${TMPDIR:-/tmp}" \
  PATH=/usr/bin:/bin:/usr/sbin:/sbin "$app/Contents/MacOS/hangar" >"$report/hangar.log" 2>&1 &
pid=$!

finish() {
  kill -KILL "$pid" 2>/dev/null || true
  cp "$out"/* "$report/" 2>/dev/null || true
  cat "$report/hangar.log"
}
trap finish EXIT

fail() {
  screencapture -x "$report/failed.png" || true
  echo "::error::$1"
  exit 1
}

# wait_for <seconds> <command...>
wait_for() {
  local limit=$1
  shift
  for _ in $(seq "$limit"); do
    if "$@" 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}

gone() { ! kill -0 "$1" 2>/dev/null; }

wait_for 120 test -s "$out/pids" || fail "the restored session did not run its program"
grep -q '\[[0-9]*;[0-9]*$' "$out/reply" || fail "the terminal query got no answer"
grep -qF "$work/login-bin" "$out/path" || fail "the session lacks the login shell's PATH"
grep -qx 'UTF-8' "$out/ctype" || fail "the session has no UTF-8 locale"
grep -qx 'exit=0' "$out/send" || fail "hangar-send failed: $(cat "$out/send")"
wait_for 90 grep -rq HANGAR_PROBE_OUTPUT "$data/scrollback" ||
  fail "the output did not reach the saved scrollback"
kill -0 "$pid" 2>/dev/null || fail "Hangar ended on its own"
# Before quitting, so it shows the window.
screencapture -x "$report/session.png" || echo "::warning::no screenshot"

read -r program child <"$out/pids"
kill -TERM "$pid"
wait_for 30 gone "$pid" || fail "Hangar did not quit on SIGTERM"
wait_for 10 gone "$program" || fail "the session's program outlived Hangar"
wait_for 10 gone "$child" || fail "the program's child process outlived Hangar"
echo "Start test passed: session, input and output, PATH, locale, hangar-send, shutdown."
