---
title: "ADR 0026: Finding, starting and asking Hangar Note (contract 1, Hangar as a client)"
type: decision
status: accepted
superseded_by:
tags: [hangar-note, notes, ipc, cli, security, loopback, hmac]
sources: []
created: 2026-11-28
updated: 2026-12-18
---

# ADR 0026: Finding, starting and asking Hangar Note (contract 1, Hangar as a client)

## Context
Hangar Note is the separate notes app of the same owner. Since [[0025-notes-shared-with-hangar-note]]
both apps read and write Hangar's private notes at the same time. Hangar Note's own decision
(its ADR 0002, "Detection and start", "Local channel", "Phases") plans a second phase in which
Hangar finds Hangar Note, starts it, offers "Open in Hangar Note" and talks to it over a local
channel. The contract is Hangar Note's: `docs/wiki/pages/syntheses/local-channel.md` in its
repository, contract version 1, with its server and client in
`crates/hangar-note-core/src/channel/` and `install.rs`, `cli.rs` beside it. This decision covers
step 1 of that phase: Hangar as a **client** only. Hangar serves no route yet (`sessions`, `send`,
the event stream and the `team/*` routes come later; `team/*` is phase 3).

What the contract gives Hangar:
- `install.json` `{ version: 1, contract: 1, exe, appVersion }` in Hangar Note's local data
  folder, written on every start.
- The command line `hangar-note open [--folder P] [--shared] [--note ID]`,
  `hangar-note quick [--folder P]`, `hangar-note capture --folder P` (text on stdin). A second
  start hands its arguments to the running app through the single-instance plugin.
- `endpoint.json` `{ version: 1, port, pid, token, teamToken }` (owner only) and loopback HTTP on
  127.0.0.1 with the routes `v1/hello`, `open`, `quick`, `capture`, `create`, `search`,
  `excerpts`, `flush`; the server proves itself with an HMAC over the client's nonce before the
  client sends its token or any content.

## Options
1. **Everything over the channel.** One way in, answers for every action. But the channel works
   only while Hangar Note runs; opening a note in a stopped Hangar Note would need the command
   line anyway.
2. **Everything over the command line.** Starts Hangar Note when needed, no token handling. But
   the command line has no answers (`capture` answers only with an exit code, and only after a
   1 MiB stdin pipe); `create`, `search` and `flush` do not exist there.
3. **Command line to open, channel for requests with an answer** (chosen). `open` and `quick` go
   through the command line, which also starts a stopped Hangar Note and needs nothing from
   `endpoint.json`. `capture`, `create`, `search` and `flush` go through the channel.

For detection the alternatives were a registry entry or a link scheme as for Hangar Drive
([[0024-hangar-drive-integration]]); `install.json` works the same on every platform, which is why
Hangar Note writes it.

## Decision

### Detection (`src-tauri/src/hangar_note.rs`)
- Path: `dirs::data_local_dir()/com.feoren.hangar-note/install.json`. Tauri 2.12 builds
  `app_local_data_dir` exactly so (`PathResolver::app_local_data_dir`:
  `dirs::data_local_dir().join(identifier)`, unless `appDirectoriesOverride` is set), and Hangar
  Note's `tauri.conf.json` has identifier `com.feoren.hangar-note` and no override.
- Read within 16 KiB as a regular file only: on Unix opened with `O_NOFOLLOW | O_NONBLOCK` and
  checked on the open handle, so a link or a FIFO in its place is not followed and never blocks
  (the pattern of `notes_lock.rs`); `endpoint.json` is read the same way. `version` and
  `contract` must be 1, `exe` absolute, not on a share or in the device namespace (UNC,
  `\\?\UNC\`, `\\.\`, as Hangar Note's `access.rs` refuses them) and, on Windows, an `.exe`
  (`CreateProcess` would run a `.cmd` or `.bat` through `cmd.exe`). These checks look at the text
  only, before the file system is asked about the program, so no look at a share ever opens an SMB
  connection on a focus. Then the program must exist: on Windows as a file; on Unix as a regular
  file (not a link), owned by the user or by root (a system package installs it as root),
  writable by neither group nor others, with an execute bit. Unknown fields and a missing
  `appVersion` are fine. A missing, broken, too large or foreign file means "not installed",
  silently.
- Threat model: `install.json` is information, never a permission. Any program of the same user
  can write it, as it can write the registry entry Hangar Drive is found by; Hangar starts only
  that program with checked arguments, never a shell.

### Start
- `open` with `--note <id>` and `--folder <path>`, or `quick` with `--folder <path>`, as an argv
  array (`desktop::start_hangar_note`, which only takes a `LaunchCommand` that
  `hangar_note::command` built). The folder must be absolute, so it can never read as an option;
  the note ID must be a canonical lowercase UUID, the only form Hangar's and Hangar Note's IDs
  take. The General area opens without `--folder`. On Windows with `CREATE_NO_WINDOW`, so a debug
  build of Hangar Note opens no console; streams go to null and the agent session's variables are
  scrubbed (`child_env::scrub`), as for every program Hangar opens. It starts in its own folder
  (`current_dir` is the program's parent), not in Hangar's working folder.
- Only private notes: shared notes stay in Hangar until Hangar Note opens them (phase 3; it
  answers `--shared` with a notice today).

### Channel client (`src-tauri/src/hangar_note_channel.rs`)
- `endpoint.json` read within 4 KiB into a wiped buffer; `version` 1, a port other than 0,
  `token` and `teamToken` 64 lowercase hex digits each and different, else "not running". Tokens
  in `Zeroizing`, never in `Debug`, logs or errors.
- One connection to 127.0.0.1 (the address is fixed, only the port comes from the file):
  `POST /v1/hello` with a fresh `X-Channel-Nonce` (32 bytes from `getrandom`), `Content-Length: 0`,
  `Connection: keep-alive`, no token, no body. Only a 200 with a valid `X-Channel-Proof`
  (`hex(HMAC-SHA256(SHA-256("hangar-channel-server" || token), nonce || path || status || body))`,
  constant time) and `Connection: keep-alive` lets the client go on, and only while the connection
  is still open after a 2 ms look; then the real request with a new nonce, the bearer token and
  `Connection: close`. Its answer counts only with a valid proof over its own nonce and path,
  errors included.
- A wrong or missing proof, a closed connection after the hello or a timeout: `NotProven`, which
  counts as not running; a proven hello with `Connection: close`: `Busy`; a request without a
  proven answer: `Unconfirmed`. Proven error answers carry the contract's codes as a typed
  `ErrorCode`; a person sees one sentence per group (busy, read only, too large, storage, refused)
  through the coded errors of `backendError.ts`.
- Limits: connect 2 s, hello 3 s, request 10 s (one deadline for all reads of an answer), answer
  head 16 KiB, body 1 KiB for the hello and 4 MiB for a request, `Content-Length` required and
  ASCII digits only, header names without white space before the colon, `Transfer-Encoding`
  refused; requests are
  checked before anything is sent (absolute folder, text at most 1 MiB, a query of at most 200
  characters without control characters, a title that is not empty).
- Routes: `capture` (`{ ok: true, id }` required), `create` (`{ id }`), `search` (`{ hits }`),
  `flush` (`{ saved }`); every answer must carry `version: 1`. HMAC is written out on `sha2`
  as on Hangar Note's side. The key and the pads are wiped; since 2026-12-04 (`sha2` 0.11 with its
  `zeroize` feature) the hashers' state and block buffer are wiped on drop too (`sha2`
  `src/block_api.rs`, `digest` 0.11 feature `zeroize` = `block-buffer?/zeroize`). Copies the
  compiler leaves on the stack while moving values are not. Accepted, since only a process of the
  same user could read them, and that process can read the owner-only `endpoint.json` directly.
  Before, on `sha2` 0.10, the block buffer was not wiped.

### Interface
- The notes area asks `hangar_note_status` when it mounts and whenever the window gets the focus.
  While Hangar Note is installed, the note's menu ("More") of a private note offers "Open in
  Hangar Note" (the text is saved first, so Hangar Note reads it from disk; a text that could not
  be saved shows "still saving" and nothing opens, as for the export), and the list's menu
  of the private side offers it for the shown folder. Without Hangar Note nothing new shows
  (rule: only offer what works). Hangar's own notes work unchanged ([[0025-notes-shared-with-hangar-note]]).
- Commands `hangar_note_status` and `hangar_note_open`, allowed for the main window and the
  detached panel; `hangar_note_open` checks the folder like every note command
  (`notes_in_scope`), refuses shared folders and runs only from the focused window.

### Not routed to Hangar Note while Hangar writes its own notes
> [!note] Replaced for the capture and the daily review
> Since [[0027-routing-notes-to-hangar-note]] (2026-11-29) the capture and the daily review go to
> Hangar Note when its proven hello names Hangar's notes, and Hangar writes them itself only when
> nothing can have been written. The search and `flush` stay as below.

The daily review (`create`), the capture (`capture`) and the launcher search (`search`) are
**not** routed to Hangar Note, and Hangar sends no `flush` before it quits, as long as Hangar
writes its notes itself ([[0025-notes-shared-with-hangar-note]]). The client functions exist and
are tested. Reasons: both apps write the same folder, so a daily review or a capture sent to
Hangar Note as well would land twice; Hangar's own search already reads the same notes; and
`flush` protects nothing of Hangar's, since Hangar Note's editors save Hangar Note's own text.
Which app writes these is a product decision for step 2.

Rules for a later connection of these routes:
- A search hit is data, shown as plain text only (title, excerpt, path), never as Markdown or
  HTML, and never trusted as a target.
- A path from an answer (a hit's `path`, a folder) is checked again with `notes_in_scope` for the
  calling window before Hangar opens or reads anything there.
- `Unconfirmed` is never retried on its own: the request may have arrived, and a second `capture`
  or `create` would write a second note. The person decides.
- Only from the focused window and after a click, like `hangar_note_open`.
- `excerpts` and `open`/`quick` over the channel: the command line covers `open` and `quick`;
  nothing in Hangar needs `excerpts` yet.
- Hangar's own endpoint (`sessions`, `send`, the event stream) and the `team/*` routes.

## Addendum 2026-11-29: a new note beside a session, and the Hangar family
- **Sidebar logo.** While Hangar Note is installed (`hangar_note_status`, asked once and on every
  window focus, `useHangarNote.ts`), a session whose working folder is local and absolute
  (`noteFolder`: a drive letter on Windows, `/` elsewhere; no WSL or share path, no update
  session) shows Hangar Note's logo as a button. A click starts `hangar-note quick --folder <cwd>`:
  `quick_launch` in `hangar_note.rs` refuses a relative path, a share or device path and anything
  that is not an existing folder, then the same starter as `open` (`desktop::start_hangar_note`,
  argv, no shell, the program from `install.json`). Hangar Note's `cli.rs` and `requests.rs` (read
  only) make `quick --folder P` set "This project" to `P` and start a quick note there
  (`HubRequest::Quick`), with the notes area in front. The command `hangar_note_quick` takes the
  folder from the main window only and only while it is focused, since it follows a click.
- **Places.** The setting `notePlace` (localStorage, like `drivePlace`) offers the same five places
  as Hangar Drive's logo (ADR 0024), default "In the session row". "Only in the session menu"
  shows no logo; the session menu's "New note in Hangar Note" is there in every case while the
  session can take a note. Where both logos show in one place, Hangar Drive's comes first. Outside
  the row (left edge, beside the row) both share one holder: stacked beside a row of several
  lines, side by side beside a row of one, which has no height for two (`logoColumns`). The
  setting itself shows only while Hangar Note is installed.
- **Hangar family.** Settings > Updates lists Hangar Note and Hangar Drive with one button each:
  "Open" (Hangar Note on its General area, `hangar_note_open` without a folder) while installed,
  otherwise "Learn more", which opens the fixed product page (`family_open_page`, `family.rs`: the
  window names an app, never an address). Hangar Drive's side is in ADR 0024's addendum.

## Addendum 2026-11-29: no Hangar Note from a sync root, a fresh environment
- `read_install` also leaves out a program that lies in a sync root (a folder above it holds a
  `.hangar-drive` directory, or the check fails): such a Hangar Note counts as not installed, so
  Open, the quick note, the capture and the sidebar logo are not offered and the family line
  shows "Learn more". `start_hangar_note` and `run_hangar_note_capture` look again right before
  the start; a refusal is the existing `[hangar_note_start]`.
- Hangar Note starts with the user's own environment instead of Hangar's (Windows:
  `CreateEnvironmentBlock`; elsewhere a short list), never with the inherited one.
- Reasons, the detection contract and the environment: [[0028-hangar-install-file]], "Addendum:
  sync roots and the sibling environment".

## Addendum 2026-11-30: folders handed to Hangar Note are an allowlist
- Every folder Hangar passes on Hangar Note's command line (`open`, `open --shared`, `new`,
  `quick`, `capture`) goes through `folder_arg` in `src-tauri/src/hangar_note.rs`, which now
  accepts an allowlist instead of refusing a list of known bad forms: absolute, and on Windows
  only a path on a local drive letter (`C:\…` or `\\?\C:\…`, `Prefix::Disk` or
  `Prefix::VerbatimDisk`) whose drive is no network drive (`GetDriveTypeW` is not
  `DRIVE_REMOTE`, `path_links::remote_drive`). Every other prefix is refused, so a share in any
  spelling (`\\server\share`, `\\?\UNC\…`, `\\?\GLOBALROOT\Device\Mup\…`), a WSL path
  (`\\wsl.localhost\…`) and a device path (`\\.\…`) never reach it; a mapped network drive is
  refused by what the drive is, not by its spelling. Off Windows any absolute path passes.
- The place is judged before the file system is asked, so no check opens a network connection.
  Where Hangar itself checks that the folder exists (`local_folder`: `new`, `quick`,
  `open --shared`), it walks the path from the root down with `no_links::metadata`
  (`Links::FollowLocal`) instead of `Path::is_dir`: a symlink or junction to a local fixed drive
  is followed, one to a share refuses the folder before anything follows it.
  A launch with a refused folder answers `[hangar_note_invalid]`; the capture then writes into
  Hangar's own notes (ADR 0027), the notes panel opens the note in Hangar's editor
  ([[0037-notes-panel-companion]]).
- This narrows the start rules above ("The folder must be absolute"): a mapped network drive
  that `open` accepted before is refused now. Tests: `hangar_note_works_only_on_local_drive_letters`
  and `hangar_note_works_in_any_absolute_unix_folder` in `hangar_note.rs`.

## Addendum 2026-12-18: Hangar Backup in the Hangar family
- Settings > Updates lists Hangar Backup as a third line (logo `src/assets/hangar-backup/`, MIT).
  Hangar Backup has no desktop program Hangar could start (a background agent on each computer, a
  web interface on the person's own server), so its line only ever shows "Learn more"; Hangar asks
  nothing about it and needs no backend command for it.
- "Learn more" opens a fixed https address from `HangarFamily.tsx` through `open_web_url` (the
  plain web link opener of terminal links), not through `family_open_page`, whose `FamilyApp` list
  stays the desktop apps. The address is the GitHub repository until the product site serves
  `/products/backup` (404 on 2026-12-18); moving it to the product page is a frontend change, or a
  `FamilyApp::Backup` entry in `family.rs` if the fixed backend list should hold it too.

## Consequences
- The other direction, Hangar's own `install.json` for Hangar Note and Hangar Drive, is
  [[0028-hangar-install-file]].
- Hangar shows Hangar Note only while its `install.json` names an existing program; after an
  uninstall that leaves the file behind, the entry disappears once the program is gone.
- When Hangar Note changes its contract number, Hangar offers nothing of it until it learns the
  new one.
- A program on a stale port learns one nonce and nothing else; Hangar never sends it the token or
  any text.
- The channel's routes are ready for step 2 without new transport code.

## Evidence
- Contract: Hangar Note's `local-channel.md` (updated 2026-11-28) and its code in
  `crates/hangar-note-core/src/channel/mod.rs` (client `exchange`, `read_reply`, `write_request`,
  `still_open`, `read_endpoint`), `proof.rs`, `install.rs`, `cli.rs` (read only).
- Tauri 2.12.7 source, `src/path/desktop.rs`: `app_local_data_dir` is
  `dirs::data_local_dir().join(identifier)` behind `appDirectoriesOverride`; Hangar Note's
  `tauri.conf.json` sets none.
- Unit tests in `src-tauri/src/hangar_note_channel.rs`: RFC 4231 cases 1, 2 and 6, the contract's
  known answers (key `501e571e…4eabe0c`, `/v1/hello` 200 and `/capture` 409 and 200), proofs that
  fail for any other status, body, nonce, path, spelling or key, nonce shape, `endpoint.json`
  checks and size limit, `Debug` without tokens, the hello head without token or body, broken
  answers (missing or doubled `Content-Length`, chunked, short body, oversized head or body),
  requests refused before sending. Integration tests there with a test server on a real loopback
  socket: hello and request on one connection, the token only in the second request; a wrong proof
  sees only the hello (no token, no text, no route); a connection closed after the hello and a
  hello with `Connection: close` see nothing more; an unproven answer and one proven for another
  path are not confirmed; a silent program times out; nobody listening; results and the
  `read-only` code; `ok` missing; another message version.
- Unit tests in `src-tauri/src/hangar_note.rs`: `install.json` shape and refusals, the program must
  exist, size limit, the data folder, the argv of `open` and `quick`, refused folders and IDs,
  shared notes refused, every error code mapped in `backendError.ts`, shares and device paths
  refused by their text (Windows), the program's type, owner and mode and a FIFO or link in place
  of `install.json` or `endpoint.json` (Unix, run in CI only), strict header lines and the hello's
  1 KiB limit in `hangar_note_channel.rs`, the start folder in `desktop.rs`. Frontend:
  `src/NotesPanel.test.tsx` (the entry opens the note after its text is saved, not while it is
  unsaved; no entry without Hangar Note), `src/backendError.test.ts`.
- Seen on the owner's Windows 11 machine on 2026-11-28 (read only): `install.json` of Hangar Note
  0.2.0+53 has the documented shape and names an existing `hangar-note.exe` under the local app
  data folder. The ignored test `live_hangar_note_answers_a_proven_search` ran once against the
  running Hangar Note: the hello and a `search` for a marker that matches nothing were both
  proven and answered with no hits.

> [!question] Unverified
> Not run live: starting Hangar Note through `open` from Hangar's window (the argv follows
> `cli.rs`, and the single instance takes it over per Hangar Note's own manual run), the routes
> `capture`, `create` and `flush` against the real app, and macOS and Linux (the paths follow
> `dirs`, the start is the same `std::process::Command`). Also not run live: `quick --folder`
> from the sidebar and "Open" in the Hangar family (unit tests in `hangar_note.rs`,
> `src/hangarNote.test.ts`, `src/NoteMark.test.tsx`, `src/sessionMenu.test.ts`,
> `src/HangarFamily.test.tsx`).
