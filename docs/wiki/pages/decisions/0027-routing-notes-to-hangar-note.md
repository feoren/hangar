---
title: "ADR 0027: Routing the capture and the daily review to Hangar Note"
type: decision
status: accepted
superseded_by:
tags: [hangar-note, notes, ipc, cli, capture, daily-review]
sources: []
created: 2026-11-29
updated: 2026-11-29
---

# ADR 0027: Routing the capture and the daily review to Hangar Note

## Context
[[0026-hangar-note-channel]] made Hangar a client of Hangar Note's local channel (contract 1) and
left the routes `capture`, `create`, `search` and `flush` unused while Hangar writes its own notes
("Not routed to Hangar Note while Hangar writes its own notes"). Both apps write the same private
notes folder ([[0025-notes-shared-with-hangar-note]]), so a note handed to Hangar Note and written by
Hangar as well would land twice. Step 2 of the phase decides which app writes what. Agreed with
Hangar Note: the terminal capture ("Add selection to note") and the daily review ("Add to notes")
go to Hangar Note when it is ready for them; search, excerpts and `flush` stay with Hangar.

Hangar Note adds three things to contract 1 for this, additive, with its next release:
1. The proven hello answers `{ version: 1, notesRoot: "hangar" | "development" }`; `install.json`
   carries `notesRoot` too, for detection only.
2. `capture` takes an optional `source` (the command line `--source S`): 1 to 200 characters after
   trimming, no control characters, no U+2028 or U+2029, the rule of a title.
3. `folder` is optional for `capture` (and `--folder` on the command line); without one the note
   lands in the General area.

Hangar Note 0.2.0, installed on the owner's machine today, has none of them. Its working tree had
them in progress on 2026-11-29, not yet committed: `--source` parsed, `validate_source` and the
hello's `notesRoot` still stubs ([UNVERIFIED] for the released behavior).

## Options
1. **Always Hangar's own way** (status quo). Safe, but Hangar Note never learns about captures and
   reviews while it is the notes app the owner works in.
2. **Always Hangar Note, Hangar as a fallback on any error.** Simple, but a fallback after an
   answer that did not confirm, or after a proven 200 Hangar could not read, writes a second note
   whenever Hangar Note did write the first.
3. **Hangar Note when it is ready, Hangar's own way only when nothing can have been written**
   (chosen). Every outcome of the channel and of the command line is classified once, in a pure
   function, and only the outcomes that prove nothing was written lead to Hangar's own way. The
   rest is shown, and the uncertain one is left to the person with one button.

## Decision

### Service (`src-tauri/src/hangar_note_routing.rs`)
- `Delivery { Saved { id }, Started, UseOwn(NotSent), MaybeDelivered, Failed(ErrorCode) }` and
  `NotSent { NotInstalled, NotRunning, NotProven, NotHangarRoot, Busy, ReadOnly, Invalid, Local, Refused }`.
  `classify(&ChannelError) -> Delivery` is the core:

| Channel answer | Delivery |
|---|---|
| `NotRunning`, `NotProven` | own way (capture: the command line first, see below) |
| `NotHangarRoot` (proven hello without `notesRoot: "hangar"`) | own way |
| `Busy`, `Refused(busy)` | asked once more after 250 ms, then own way |
| `Refused(read-only)` | own way: Hangar Note wrote nothing |
| `Refused(bad-request)`, `Refused(unsupported-version)`, `Refused(invalid)` | own way: answered before anything is written (an older Hangar Note refuses `source` or a capture without a folder this way) |
| `Invalid`, `Io` (both before anything is sent) | own way |
| `Unconfirmed`, `Unexpected` (a proven 200 not understood) | maybe delivered |
| `TooLarge` before sending, `Refused(any other code)` | failed, shown |

- The channel client sends `capture` and `create` only after a proven hello that says
  `notesRoot: "hangar"` (`HelloNeeds::HangarNotes` in `hangar_note_channel.rs`); the hello's body is
  covered by the proof. Without it, or with `development`, the token and the text never go out, and
  Hangar writes the note. `search` and `flush` take any proven hello.
- Corrected in the client: a proven 200 whose body Hangar does not understand (`ok` missing, no
  valid ID, another message version) was coded `[hangar_note_refused]`; it is now
  `[hangar_note_unconfirmed]` and counts as maybe delivered, since Hangar Note may have written the
  note. A proven error status with a body that is no JSON is `Refused(Other)`.
- **Capture with Hangar Note installed but not running** (`NotRunning` or `NotProven`): Hangar
  starts `hangar-note capture [--folder P] [--source S]` with the text on stdin only, never in argv,
  stdout and stderr to null, `CREATE_NO_WINDOW`, `child_env::scrub`, in Hangar Note's own folder
  (`desktop::run_hangar_note_capture`). The text is written on a thread of its own. Exit 0 saved,
  3 own way (read only), 1 and 2 own way (refused, the channel broke before the text, or a wrong
  call: Hangar Note wrote nothing, as its agent confirmed on 2026-11-29), 4 maybe delivered (sent,
  not confirmed: the note may be on disk), any other code or a lost process maybe delivered. `Started` (the process became the app and shows the text; never
  repeated, never written by Hangar too) counts only while the process still runs **and**
  `endpoint.json` names another run than before the start (pid, port and token compared, since an
  AppImage or a reused port may keep pid or port) **and** that run answers a proven hello
  (`new_app_proves_itself`, `hangar_note_channel::proves_itself`, every 250 ms). Until then Hangar
  keeps looking at the exit code, for at most 40 s: Hangar Note's own client waits up to 2 s to
  connect, 5 s for the hello and 30 s for the answer (its `channel/mod.rs`), so a running but slow
  Hangar Note, whose hello Hangar's 3 s gave up on, ends the command line late with its real code,
  and its unchanged `endpoint.json` is never taken for a new app. Neither an exit nor a new app
  within 40 s: maybe delivered. The wait runs on a blocking thread; the window stays usable and
  shows "Handing over to Hangar Note …" after a short moment. Only when `install.json` says
  `notesRoot: "hangar"`: older versions know neither `--source` nor a capture without a folder.
- The source is the session title by the rule of a title (`capture_source`: invisible characters
  dropped, trimmed, cut to 200 characters, `notes::validate_title`); without a valid one the
  capture goes without a source. `hangar_note::command` takes only a source already in that form.
- The daily review is a `create` in the General area, its title checked first by
  `notes::validate_title` (an invalid title: own way). There is no command line for `create`: a
  stopped Hangar Note leaves it to Hangar.

### Commands
- `hangar_note_capture(folder, text, source)` and `hangar_note_create(title, text)`: main window
  only, focused, after a click (`routing_window`), like `hangar_note_open`; the folder passes
  `notes_in_scope`, shared folders are refused. Granted in `capabilities/default.json` only; the
  panel's `panel.json` gets nothing (`tests/contract.rs`).
- Answer `{ kind: "saved", id }`, `{ kind: "started" }` or `{ kind: "own" }`; maybe delivered is the
  error `[hangar_note_unconfirmed]`, a refusal its coded error (`backendError.ts`). Errors without a
  code (wrong window, not focused, shared) come before anything is sent. A routing task that ends
  without an answer counts as maybe delivered.

### Window (`src/hangarNoteRouting.ts`)
- A strict parser: an answer that came back but is none of the three counts as not confirmed,
  never as `own`, since the backend may have handed the note over. Only a rejected call without a
  code (refused before anything was sent) takes the own way.
- Capture: is a note open in the notes (docked, or in the detached panel, which reports it with
  the panel message `noteOpen`), the capture is appended there as before. Otherwise it goes to
  Hangar Note into the private notes of the active session's folder (General without a session):
  saved shows "Saved in Hangar Note." and opens no panel; started shows "Hangar Note is starting and
  adds the selection as a note."; own takes the way it took before (a new quick note in the notes
  area); unconfirmed shows a notice with "Save in Hangar instead", which writes once (`once`), one
  notice per capture, each closed on its own (`SaveHereNotices`); a refusal shows its error. A
  "Save in Hangar instead" that fails shows that error, and its notice is gone. The main window decides also while the panel is detached.
- Daily review: the notice says "Saved in Hangar Note." or "Saved in the notes under General.";
  after an unconfirmed answer the dialog offers "Save in Hangar instead", once.
- No new setting.

### Not changed
- Search, excerpts and `flush` stay with Hangar; `SearchHit` now takes a hit without `color` or
  `onDesktop` and the `categories` added after 0.2.0, for when the search is routed later.

## Consequences
- With Hangar Note 0.2.0 nothing changes: its hello names no notes root and its `install.json`
  none either, so every capture and review goes Hangar's own way.
- With a Hangar Note on a development folder (`notesRoot: "development"`), Hangar never writes into
  that folder through it.
- A capture's target follows the session, not the scope the notes area shows: the default scope
  ("This project") gives the same folder; a person who chose General or another folder in the
  notes area finds a capture from a session in that session's notes in Hangar Note.
- The rare case of a Hangar Note that runs without a working channel: Hangar Note's own capture
  guard exits 4, which Hangar shows as not confirmed.

## Evidence
- Contract: Hangar Note's `local-channel.md` (updated 2026-11-29, "Command line" exit codes,
  "Server proof", "Routes") and its working tree of 2026-11-29: `cli.rs` (`--source`, folder
  optional for `capture`), `install.rs` (`notesRoot`), `channel/mod.rs` (`CaptureBody` with
  optional `folder` and `source`), read only.
- Unit tests in `src-tauri/src/hangar_note_routing.rs`: `classify` over every channel answer and
  every error code, `cli_exit` for every exit code and a running process, the window's answers,
  a counting sink for the own way (0 for unconfirmed, a proven 200 not understood, storage and too
  large; 1 for not installed, not running or not proven with an old install, a failed start, not
  Hangar's notes, busy after the retry, read only), the retry after a pause and none after
  unconfirmed, the command line started only on Hangar's notes with the text on stdin, the source
  rule, the title rule and no command line for a new note. Against the channel's test server on a
  real loopback socket: a capture with source and without folder, a hello without `notesRoot`, a
  proven 200 with a broken ID (one connection, maybe delivered), read only (own way once, no second
  request), a hello that stays busy (two connections, then own way).
- `src-tauri/src/hangar_note_channel.rs`: the hello's `notesRoot` read only as `"hangar"`; capture
  and create never sent to a hello without it (only the hello reaches the server), search still
  is; the capture body with `source` and without `folder`; the codes of an unreadable 200 and of an
  unreadable error; tolerant search hits.
- `src-tauri/src/desktop.rs`: the test program (the test binary itself, started again with
  `--exact desktop::tests::fake_hangar_note_capture --ignored`) receives a text of about 380 KB
  with umlauts and line breaks whole on stdin and ends with codes 0 to 4; a late exit 4 (after
  1.2 s) still counts and is maybe delivered; one that keeps running without a new app is
  unknown (maybe delivered); one that writes a new `endpoint.json` into a test data folder whose
  hello the test server proves is running; an unchanged `endpoint.json` of the app running before
  never counts. `hangar_note.rs`: `notesRoot` in `install.json`, the argv of `capture`.
- Frontend: `src/hangarNoteRouting.test.ts`, `src/SaveHereNotice.test.tsx`,
  `src/DailyReviewDialog.routing.test.tsx`, `src/NotesPanel.test.tsx` (`onNoteOpen`),
  `src/panelBridge.test.ts` (`noteOpen`).

> [!question] Unverified
> Not run against a real Hangar Note: no release with `notesRoot` exists yet, and the task forbids
> starting Hangar Note or writing real notes. The exit codes and the "becomes the app" behavior of
> `hangar-note capture` follow its `local-channel.md`; how long a real Hangar Note takes from a
> capture's start to its first proven hello is not measured (the limit of 40 s covers its client's
> own limits, not a measurement). macOS and Linux were not run.
