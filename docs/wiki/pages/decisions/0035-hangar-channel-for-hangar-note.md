---
title: "ADR 0035: Hangar's own local channel for Hangar Note"
type: decision
status: accepted
superseded_by:
tags: [hangar-note, channel, ipc, security, sessions]
sources: []
created: 2026-11-29
updated: 2026-11-30
---

# ADR 0035: Hangar's own local channel for Hangar Note

## Context
Until now Hangar was only a client of Hangar Note's local channel ([[0026-hangar-note-channel]],
[[0027-routing-notes-to-hangar-note]]). Phase 2 of the Hangar family turns the direction around:
Hangar Note shows Hangar's running sessions next to a note and sends a note's text into one of
them. Hangar proposed its own server in contract 1 on 2026-11-29; Hangar Note confirmed it with
three changes (its own proof label, no silent shortening past 8000 characters, the event
`send-settled`). The contract lives in Hangar Note's repository,
`docs/wiki/pages/syntheses/local-channel.md`, section "Hangar's side (phase 2)"; every rule of its
"HTTP" and "Server proof" applies with the roles swapped. This decision records how Hangar builds
it.

The risk that shapes it: any process of the same user can read `endpoint.json` (owner only keeps
other users and lower integrity levels out, not the user's own programs). A route that pasted
text into a terminal would hand every such program a way to type into an agent session, around
Hangar's rule of no input without the person's click.

## Options
1. **Paste a `send` directly**, with Enter or without. Refused: it would bypass the click rule
   (see Context), and an agent session takes a pasted line with Enter as an instruction.
2. **Extend the gate's endpoint** (`gate_service.rs`). Its tokens live in the agents'
   environment, its slots and limits are sized for bursts of hooks, and it carries no server
   proof; mixing a second client and a second trust model into it would weaken both.
3. **A server of its own, built from the pieces the contract was written from** (chosen): Hangar
   Note's `channel/http.rs`, `channel/slots.rs` and `winsec.rs` (MIT, same owner), which took
   their slot rules from Hangar's gate, and Hangar's own proof code, with a `send` that can only
   leave a waiting card.

## Decision
- **Modules.** `src-tauri/src/hangar_channel.rs` (endpoint, server, checks, routes; tests in
  `src-tauri/src/hangar_channel/tests.rs`), `src-tauri/src/channel_http.rs` (the HTTP subset with
  the wiping reader), `src-tauri/src/channel_slots.rs` (head and request slots),
  `src-tauri/src/winsec.rs` (Windows descriptor and `SO_EXCLUSIVEADDRUSE`),
  `src-tauri/src/note_sends.rs` (waiting cards, rate, event log). The proof is Hangar's existing
  `hangar_note_channel::proof_key_with(label, token)`: `proof_key` now calls it with
  `hangar-channel-server`, the server with `hangar-app-channel-server`; the client's behavior is
  unchanged.
- **When it serves.** Release builds only (`hangar_channel::serves`). A debug build serves only
  with `HANGAR_DEBUG_CHANNEL=1`, and then should run with the preview configuration's own
  identifier, else it replaces the installed Hangar's `endpoint.json`. Nothing is served or
  written while Hangar's program lies in a sync root of Hangar Drive (`sync_root::inside`, as for
  `install.json` in [[0028-hangar-install-file]]).
- **`endpoint.json`** `{ version: 1, port, pid, token, teamToken }` in Tauri's
  `app_local_data_dir` (`com.feoren.hangar` from the configuration), written through
  `persist::write_atomic_owner_only`: 0600 on Unix, on Windows a temporary file created by
  `CreateFileW` with `D:P(A;;FA;;;SY)(A;;FA;;;<user SID>)S:(ML;;NWNRNX;;;ME)` and renamed over the
  target, which keeps the descriptor; the rename is tried again for up to 500 ms while a reader
  holds the old file open. Two different tokens of 32 random bytes as 64 lowercase hex,
  new each start, in `Zeroizing`, never in `Debug` or a log. On quit the file goes only if it
  still holds this run's token. When it cannot be written, the channel stops again: its accept
  thread ends and the listener closes (also on quit), so no port stays open that nobody can find.
- **HTTP.** 127.0.0.1 only, `SO_EXCLUSIVEADDRUSE` on Windows; checks in the contract's order
  (browser headers or another `Host` 403, media type 415, nonce 400, token of the route's scope in
  constant time 401); body limit 0 for the hello and 64 KiB for every route, checked before the
  body is read; 16 head slots with 2 s for a head, grace 1 s (250 ms after a hello), 32 head
  threads with a wait of up to 2 s, 16 request slots (beyond: 503 `busy`); one hello and one
  request per connection; `team/...` answers `unknown-route` with `teamToken`, `unauthorized` with
  `token`. Every answer to a well-formed nonce carries the proof, refusals included. Requests are
  not logged at all, so neither a text nor a token can reach a log.
- **`sessions`.** Running sessions only (starting ones as `starting`), program updates left out,
  oldest first, at most 200; `instance` 16 random lowercase hex digits per run; `program` the
  profile's name, `kind` `shell` for the profiles `manager.shell_profiles` names; `state` from the
  window's attention logic (`channel_session_states`, sent with the team's states once a second
  at most) and `active` the session in front. `folder` only as an absolute path on a fixed local
  drive (`gate::local_fixed_drive`) or an absolute Unix path, without `..`, valid Unicode; a
  session with any other folder (share, device or verbatim path, WSL, mapped network drive) is
  **left out**, since the contract promises Hangar Note no such path. Never screen content.
  Platform limit: on macOS and Linux only the form of the path is checked, so a folder on a
  mounted network share or removable medium (`/mnt/...`, `/Volumes/...`, `/media/...`) is
  listed; telling those apart would need the mount table and file system type of every folder.
  Hangar Note checks the folder again before it uses it as a project folder.
- **`send`.** Refused in this order: another `instance` or an unknown session 404
  `unknown-session`, an ended one 409 `ended`, a shell 400 `invalid` (no target, as for
  partner messages: a pasted text runs there as commands once Enter is pressed), a `source` against the title rule
  (`notes::validate_title`, never cut) 400 `invalid`, a text that after `partners::clean_message`
  is empty or poses as a message header 400 `invalid`, more than 8000 characters 413 `too-large`
  (never cut), more than 10 sends within 60 s that passed every check before 503 `busy` (a `busy`
  refusal does not count, so the wait never grows; a `queue-full` one does, so a client that
  keeps trying a full queue is slowed down too), 5 cards at the session or 20 in all 429
  `queue-full`. Unknown fields are
  `bad-request`, as on Hangar Note's side. Accepted, the text becomes a **waiting card** below the
  session's row and nothing else: the channel's `Host` reads sessions only and has no way to reach
  a terminal. The card looks and works like a partner message's (`WaitingMessages.tsx`), its head
  "From Hangar Note" or "From Hangar Note: <source>", and its one button "Paste": the paste waits
  while the session works, needs bracketed paste, and is never followed by Enter. Cards live in
  memory only; session ids start anew with every run, and Hangar Note learns that from `instance`
  and `reset`.
- **`events`.** A long poll: `cursor` `null` the first time (it starts now), then
  `<instance>-<n>`; a cursor of another run, one older than the 256 kept events or not of this
  form gets `{ version, reset: true }`. Kinds `sessions-changed` (a change of what `sessions`
  answers, found by a fingerprint at every look) and `send-settled` with `id` and `outcome`
  (`pasted`, `discarded`; also `discarded` for the cards of a session that ended). `waitMs` above
  25000 is `invalid`. **Bound:** a waiting poll holds one of the 16 request slots for at most its
  `waitMs`; at most 4 polls wait at once (one more is 503 `busy`, after which Hangar Note waits
  5 s), so 12 slots always stay for `sessions` and `send`. A poll looks every 250 ms whether its
  client left (then it ends without an answer and frees its slot), and ends at once when Hangar
  quits. As built (fixed 2026-11-30): a poll with `cursor` `null` takes the log's head as its
  cursor when it is accepted and then waits like a poll with that cursor, so an event during its
  wait ends it and is never skipped (`NoteSends::wait`).
- **Window.** Commands `note_sends`, `note_send_text`, `close_note_send`,
  `channel_session_states`, all main window only (`main_store::check_main`); the signal
  `note-sends-changed` carries no payload.

## Consequences
- Hangar Note can list sessions and offer texts without ever typing into one; the person decides
  every paste, and Enter stays theirs.
- A program of the same user can still fill cards (bounded by the queue and the rate) and read
  session titles, folders and states. Accepted: such a program can read the scrollback and the
  workspace files of the same user anyway.
- `socket2` moves from a Windows dev dependency to a Windows dependency (already in the tree
  through tokio), and `windows-sys` gets `Win32_Networking_WinSock` and
  `Win32_Security_Authorization` (bindings only).
- The slot code exists twice in Hangar (gate and channel): the gate's limits are larger and it
  never waits for a head thread; the channel's are the contract's.
- Shells are listed with `kind: shell` (the contract names them) but take no `send`; Hangar
  Note can show them and has to offer sending only to `agent` sessions.

## Evidence
- Known answers, computed with Python's `hashlib` and `hmac` on 2026-11-29 and pinned in
  `src-tauri/src/hangar_channel/tests.rs`: token `0123456789abcdef` × 4, nonce
  `fedcba9876543210` × 4, key
  `e799e91182a183d8c1542de9dc05244a596fb002ba6b11d7c83cba31a2a78cae`; path `/v1/hello`, status
  200, body `{"version":1}` give
  `9ded56bfba2eda171cd71bc8e8c7fedb2f2bb40ab0431bed85a194352f5aa8b7`; path `/send`, status 404,
  body `{"version":1,"error":"unknown-session"}` give
  `1d72b98f7276083622c2f17febba0774536987b84ce24969a3d026a64016b53a`. Hangar Note's key
  (`hangar-channel-server`) never verifies them.
- Tests over real loopback sockets (Windows 11, 2026-11-29): hello proof without a token, hello
  and request on one connection with nothing after; every check in order with its code and proof;
  team scope; body limit before the body; `sessions` with states, active, shells, starting,
  excluded folders and the cap of 200; `send` as a card only with every error code, a shell
  refused as `invalid`; queue and
  rate limits; `events` with timeout, settle, session change, view change, reset, invalid wait,
  four polls at once, a client that leaves, a stopping channel; all request slots busy; silent
  connections; a stopped channel closes its port; `endpoint.json` content, removal only when ours, nothing in a sync root; on Windows
  the DACL (protected, SYSTEM and the user only) and the label, and a second socket with
  `SO_REUSEADDR` that cannot bind the address.

> [!question] Unverified
> - That a process of low integrity is refused reading `endpoint.json` was not observed; it
>   follows from the label, as on Hangar Note's side.
> - The Unix mode test runs in CI only; macOS and Linux were not run by hand.
> - `GetDriveTypeW` is called for each listed session on every `sessions` call; that it answers
>   quickly for a disconnected mapped drive was not measured.
> - The JSON type of `id` and `session` (a number, Hangar's session id) is not named in the
>   contract; Hangar Note's client has to accept a number.
