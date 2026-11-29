---
title: "ADR 0034: Search across closed sessions"
type: decision
status: accepted
superseded_by:
tags: [search, scrollback, persistence, secret-guard, privacy, sessions]
sources: []
created: 2026-11-29
updated: 2026-11-29
---

# ADR 0034: Search across closed sessions

## Context
The search across sessions (`src/sessionSearch.ts`, `src/SessionSearchDialog.tsx`) reads the xterm
buffers of the open terminals only. Once a session is closed its output is gone: the restore
scrollback (`scrollback/<uuid>.txt`, [[session-restore]]) is deleted on close (`delete_scrollback`),
and it is written only while "Remember sessions" is on. The question "where did the agent print
that path yesterday?" has no answer after the session was closed.

What Hangar already has:
- `persist.rs`: atomic writes (`write_atomic`), reads that refuse links and oversized files
  (`read_limited`), UUID keys (`normalize_key`), private folder and file permissions, and the secret
  guard's `secret_scan::mask` before a scrollback is written ([[0015-secret-guard]]).
- The restore scrollback itself is the xterm serialize addon's output: escape sequences, colors and
  cursor moves, made for writing back into a terminal, not for reading or searching.
- Recently opened sessions (`recentlyOpened.ts`, `main_store.rs` `ClosedSession`): what a reopen
  needs (program, folder, title, marker, conversation id, model), already validated by the backend
  (`validate_recently_closed`), and `reopenRecent` in the window, which starts it.
- The file viewer ([[file-viewer]]) is bound to one file below a session's folder and refuses
  everything else by design; the session report (`report/`) renders the agent CLI's own transcript,
  not the terminal's text.

## Options

| Question | Options | Choice |
| --- | --- | --- |
| Where the text comes from | strip escapes from the restore scrollback; plain text from the xterm buffer | xterm buffer |
| Reuse the restore files | keep `scrollback/<uuid>.txt` after close; own folder and format | own folder, same helpers |
| Where the search runs | window over loaded files; backend on a blocking thread | backend |
| Where a hit opens | file viewer window; session report; read-only dialog in the main window | dialog |
| Where the switch lives | `localStorage` settings; main store prefs; the store's own folder | the store's own folder |
| Default | off; on | on |

The restore scrollback cannot simply be kept: it exists only with "Remember sessions" on, it holds
escape sequences (cursor moves and redraws of progress bars and TUIs make stripped text wrong),
and its lifetime is "until the session closes", the opposite of this one. The xterm buffer already
is the rendered result, one string per row (`translateToString`), so the plain text is what the
person saw. The persistence code is reused instead of duplicated: the new store calls the same
helpers (`write_atomic`, `read_limited`, `normalize_key`, `remove_if_exists`) and the same mask.

The file viewer would have to accept a path in the app data folder, which breaks its one rule
("a viewer reads only its file below the session's folder"). The session report is about the
agent's conversation file. A dialog in the main window reads through one main-window command and
can offer "Reopen session" directly through `reopenRecent`.

## Decision
1. **Store** (`src-tauri/src/closed_scrollback.rs`, `ClosedScrollback`): one file per session,
   `closed-scrollback/<uuid>.json` in the app's local data folder (`app_local_data_dir`, the same
   place as the restore scrollback, never the project), schema `version: 1` with the session's
   `meta` (key, title, folder, program, `closedAt` set by the backend's clock, and the
   `ClosedSession` for a reopen, checked by `validate_recently_closed`) and its `text`. Written
   atomically with the private permissions of `persist.rs`; contents are never logged.
2. **What is kept**: when a session closes or its program ends, the window joins the soft wrapped
   rows of its buffer into lines (newest first, until the cap) and hands them to
   `closed_scrollback_save`. Update sessions are not kept (they are internal). A session that ends
   and is then closed is written once at the end and again at the close (same key, the newer
   replaces the older). Team sessions are kept like private ones, on this device only; nothing of
   it reaches a team server. They are not offered for a reopen, because their worktree is removed
   on close (as for the recently opened sessions).
3. **Cleaning before saving**: the backend accepts at most twice the cap, then (a) turns `\r\n` and
   a lone `\r` into `\n`, drops escape sequences and every control character except `\n` and `\t`
   (the window sends plain text; this is the defense against a caller that does not), (b) masks
   every key shape the secret guard knows (`secret_scan::mask`), on the whole text, and only then
   (c) cuts to the cap. Masking before cutting means a key is never split into a part the guard no
   longer recognizes.
4. **Limits** (constants in `closed_scrollback.rs`):
   - `MAX_ENTRY_BYTES` = 2 MiB of text per session, the newest part, cut at a line start: the
     same bound as the restore scrollback, which is roughly 25 000 lines of 80 columns, more than
     the default scrollback of 10 000 lines.
   - `MAX_TOTAL_BYTES` = 100 MiB for all files, `MAX_ENTRIES` = 500: a search reads every file,
     and 100 MiB from the disk cache take well under a second on one thread; the newest stay.
   - `RETENTION_DAYS` = 30: a month covers "last week's session" and keeps old secrets the guard
     missed from piling up.
   - Age and order come from the file's modification time, which is its save time; the cleanup
     needs no file to be parsed. It runs on a thread of its own at start and after every save;
     `prune(now)` takes the time as an argument, so tests move the clock instead of the files.
5. **Search** (`closed_scrollback_search`): on a blocking thread, entries newest first, each from
   its newest line up, one hit per line, at most 200 hits and 50 per entry like the open search.
   Case is folded per character only where that keeps the UTF-16 length, as `foldCase` does, so
   offsets match the window's. Every search takes a new generation number; a running search
   checks it between files and every 2 000 lines and stops when a newer query started. Open
   sessions are skipped by key, so a session that ended but is still in the sidebar is not listed
   twice. A hit carries its line number, the hit's offset in the line and an excerpt of at most
   about 800 characters.
6. **Dialog**: the search dialog lists the closed hits after the open ones as a group "Closed",
   one heading per session with its name, folder and date. Enter or a click opens a read-only view
   (`ClosedScrollbackView.tsx`) of the whole text with the hit marked and scrolled into view, and
   "Reopen session" for an entry with a `ClosedSession` (same program, same folder, its
   conversation resumed where the program has one).
7. **Switch and deletion**: "Keep the history of closed sessions" in Settings > General > Privacy,
   kept by the backend in `closed-scrollback/settings.json` and read by the save command itself,
   so no other window can turn it on through `localStorage`. Switching it off deletes every kept
   history; "Delete histories" next to it deletes them while keeping the switch.
8. **Default on**: a history that was never kept cannot be found later, so off by default would
   make the feature empty exactly when it is needed. The data stays on this device, is masked by
   the guard, expires after 30 days, and the switch and the button are next to each other; the
   restore scrollback keeps the same kind of text by default as well ("Remember sessions" is on
   by default).
   Because it is on without being asked, the first kept history brings one notice
   (`ClosedScrollbackNotice.tsx`): the text stays unencrypted on this computer for 30 days,
   recognized secrets are masked, other passwords can remain; "Keep" (`set_enabled(true)`) or
   "Turn off and delete" (`set_enabled(false)`). The backend stores that it was answered
   (`noticeSeen` in `settings.json`, `#[serde(default)]`, so a file without it reads as not
   answered) and reports it with every kept history until then (`notice_pending`), also to people
   who update. Reported is not answered: a window that reloads or quits before the click would
   otherwise lose the notice for good. Several saves at once show one notice, since the window
   only sets a flag; an answer in this run is not undone by a save already on its way. Switching
   by hand counts as answered as well.
9. **Main window only**: all six commands check the caller's window label, like the workspace.

## Consequences
- A key shape the guard does not know is kept as printed (as in the restore scrollback). The
  settings text says that recognized secrets are masked, not all of them.
- The plain text loses colors; the view is for finding and reading, not for replaying.
- The text of a session that is still open when Hangar quits is not kept here; it comes back with
  "Remember sessions" and is kept once that session is closed.
- Searching reads up to 100 MiB per query; the 120 ms typing pause and the generation number keep
  it to one search per pause.

## Evidence
- `src-tauri/src/closed_scrollback.rs` tests: masking before storing, cut at the cap after
  masking, retention and caps with a moved clock under `tests/.tmp/`, search limits, cancellation
  by a newer generation, UTF-16 offsets.
- `src/closedScrollback.test.ts`: plain text from rows (soft wraps, cap, trailing blank lines),
  parsing the backend's answers.
- `src/SessionSearchDialog.test.tsx`: the "Closed" group with name, folder and date, and choosing
  a closed hit.
- `src/ClosedScrollbackView.test.tsx`: the hit marked in the whole text, "Reopen session" only with
  a reopen, a history that is gone.
- `src/GeneralSettings.test.tsx`: the switch (on by default, waiting while unknown) and its delete
  button with the question in place.
- `src-tauri/tests/contract.rs`: every command checks the main window and reaches no other window.
