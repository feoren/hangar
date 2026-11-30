---
title: "ADR 0036: Team routes for Hangar Note and writing shared notes next to it"
type: decision
status: accepted
superseded_by:
tags: [hangar-note, channel, ipc, notes, teams, e2e, security, locking]
sources: []
created: 2026-11-30
updated: 2026-11-30
---

# ADR 0036: Team routes for Hangar Note and writing shared notes next to it

## Context
Phase 3 of the Hangar family moves shared project notes into Hangar Note (Hangar Note's ADR 0002,
"Hangar notes takeover"; its ADR 0021, solo vaults). Solo vaults need no Hangar: Hangar Note reads
the solo ring from the keychain entry `hangar-notes/notes/<vault>`. Team vaults do: their key ring
comes from the team's `notes-keys` record and lives in Hangar's process
([[0006-encrypted-project-notes]], "Phase 2 design" and "Old keys after a removal"). Hangar Note
therefore asks Hangar to transform bytes: open `.note` files it read, seal a plaintext it wants
to write.

Hangar's channel ([[0035-hangar-channel-for-hangar-note]]) reserves `/team/...` for the team
token: today such a path answers `unknown-route` with `teamToken` and `unauthorized` with
`token`. Every rule of the contract's "HTTP" and "Server proof" (Hangar Note's
`docs/wiki/pages/syntheses/local-channel.md`) applies to the routes below, with the additions
this page names (body limits per route, a slot for team calls).

Hangar Note wrote a draft of the wire contract, `docs/wiki/pages/syntheses/team-routes-contract.md`
in its repository ("the draft" below), with ten open questions for Hangar. This decision answers
that draft: where its shape is sound, Hangar takes it as it is; where Hangar's code or rules
demand otherwise, this page says so with the reason. Everything the draft states and this page
does not change holds as written there.

Conditions agreed with Hangar Note on 2026-11-26 (its ADR 0002), honoured exactly:
1. `team/open` returns ADR 0006's verdict with the plaintext: the old-key mark and the state in
   the seen ledger.
2. `team/seal` follows Hangar's write rule: always the newest key, refused while the key is
   renewed or the ring is not fresh, as `renewing` and `stale`; never a fallback.
3. Size limit = the `.note` maximum of project notes; a rate limit; `busy` means "try again
   shortly", never a lost save.
4. `team/open` and `team/seal` take a vault id plus the working folder, only for vaults of folders
   Hangar already knows; never an arbitrary path. Hangar Note reads and writes the `.note` files
   itself; Hangar only transforms bytes.
5. Team routes take only `teamToken`; hello and request share one connection.
6. The notes key ring never leaves Hangar's process.

A second proposal of Hangar Note concerns both vault kinds: contract **"shared-vault 1"** (its
ADR 0021, "Writing next to Hangar"), an OS file lock for every write in `.hangar/notes` plus a
check of the bytes a save started from. It is decided here as well (section "Writing next to
Hangar Note"), because the team routes leave the writing of `.note` files to Hangar Note and the
answer to the draft's question 6 depends on it.

**Scope:** `team/status`, `team/open`, `team/seal`, the event kind `team-changed`, and
"shared-vault 1". **Out of scope:** `team/enable`, `team/link` and `team/to-team` (turning shared
notes on, linking a clone, solo to team); they stay in Hangar's window and answer `unknown-route`
until a later decision.

## Options

### Shape of the plaintext
1. **Fields** (`title`, `created`, `updated`, `by`, `body` as JSON). Hangar would own the inner
   format alone, but a body of control characters grows sixfold as a JSON string, and the
   draft's clients already carry `encode_plain` and `decode_plain` for solo vaults.
2. **The exact plaintext bytes as base64url** (the draft, chosen): bounded at 4/3 of its size;
   Hangar checks a written plaintext strictly (meta line with exactly ADR 0006's fields, `v` 1,
   the title rule unchanged, sizes) and replaces `by`, so a sealed note can never carry a meta
   line Hangar's own reader refuses.

### Encoding of bytes
1. **JSON strings.** A damaged `.note` need not be UTF-8, and the CR the format tolerates before
   LF would not survive normalisation; the seen ledger hashes the exact bytes.
2. **base64url without padding** (the draft, chosen): the alphabet the `.note` body already uses;
   Hangar decodes with `data_encoding::BASE64URL_NOPAD`, the codec of
   `crates/hangar-team-crypto/src/notes.rs`, which refuses padding and non-zero trailing bits
   (comment in `crates/hangar-team-crypto/Cargo.toml`).

### Telling Hangar Note that the team state changed
1. **Polling `team/status`** (the draft's 30 s). Each status resolves the folder with git and
   reads the keychain; a refused save learns only at the next poll that it may go.
2. **A long poll `team/events` of its own.** A second waiting poll per client takes request
   slots that `events` bounds for good reason (at most 4 of 16) and duplicates the event log.
3. **A kind `team-changed` in the existing `events`** (chosen): one poll already runs, Hangar
   Note's client ignores unknown kinds, the event carries no data.

### Two apps writing `.hangar/notes`
1. **Atomic renames only** (Hangar today). Verified in the code (section "Writing next to Hangar
   Note"): a save in one app silently replaces the other app's version.
2. **A lock in the notes folder** (`.hangar/notes/.lock`). The folder is committed, so the file
   would show as a change and could be committed; Hangar never edits `.gitignore` (ADR 0006).
3. **A lock in Hangar's or Hangar Note's data folder.** Each app's folder is its own; the other
   app would not find it.
4. **`<git common dir>/hangar-notes.lock` plus a byte check** (Hangar Note's "shared-vault 1",
   chosen with the amendments below): outside the work tree, never tracked, one per repository
   for every worktree, as the notes are one per repository (main worktree rule of ADR 0006).

## Decision

### Common rules of the team routes
- `POST /team/status`, `/team/open`, `/team/seal` with `Authorization: Bearer <teamToken>`; the
  hello first, the request on the same connection. `token` gets 401 `unauthorized`, as today.
- Every body is a JSON object with `"version": 1` (`hangar_channel::MESSAGE_VERSION`); another
  version is `unsupported-version`, an unknown or missing field `bad-request`
  (`deny_unknown_fields`, as `send`). Every answer carries `"version": 1`; errors are
  `{ "version": 1, "error": "<code>" }`, all with the proof. Hangar Note ignores answer fields it
  does not know.
- **The proof of every team answer is keyed from `token`, never from `teamToken`:**
  `key = SHA-256("hangar-app-channel-server" || token)` (`hangar_channel::Server::key`, made once
  by `proof_key_with(KEY_LABEL, &token)`), as the contract says for both scopes; `teamToken` only
  admits the request. Known answer, computed with Python's `hashlib` and `hmac` on 2026-11-30 and
  to be pinned in both repositories: token `0123456789abcdef` x 4, nonce `fedcba9876543210` x 4
  (key `e799e911...a78cae` as in ADR 0035), path `/team/seal`, status 409, body
  `{"version":1,"error":"renewing"}` give
  `852e17548ea591a35c66ca1fbdc8c520c38d6da3d476fec6778cb56ddd91eda9`.
- Integers are JSON numbers from 0 to 2^53 - 1; times are Unix milliseconds.
- `folder` is the working folder as text; `vault` the vault id as `vault.json` writes it (32
  lowercase hex); `note` a canonical lowercase UUID (`notes::is_note_id` of the crypto crate),
  new ones made by Hangar Note as UUID v4; `file` the exact bytes of a `.note` and `plain` the
  exact plaintext (meta line, LF, Markdown), both base64url without padding (RFC 4648 section 5);
  anything else in them is `invalid`.
- Hangar never reads, lists or writes a `.note` file for these routes; it reads `vault.json`
  and asks git for the main worktree and the root commit, as its window does.
- Nothing from the request is logged (no folder, vault, note id, file or text). The log lines the
  notes code already writes (`project_notes/team.rs` `team_ring`, `project_notes/seen.rs`
  `Seen::add`) name the failure only and carry no path; a new line written on a team route's path
  does the same.
- **Wiping, as it will be built** (today's path does not wipe: `route` returns
  `(Status, String)` and `http::response` copies it into a growing `format!`):
  - the body is read as today into the `Zeroizing<Vec<u8>>` of `http::read_body`;
  - the version is checked by deserializing a struct with `version` alone (other fields skipped,
    no `serde_json::Value`, which would copy every string); the request is then deserialized into
    a struct whose `file` and `plain` fields borrow `&str` from the body buffer (base64url holds
    no escapes, so a JSON escape in either fails the borrow and is `bad-request`, step 11) and
    whose `folder` and `title` are `Zeroizing<String>`, read through
    `#[serde(deserialize_with = "zeroizing_string")]`, a helper that deserializes a `String` and
    moves it into `Zeroizing` without a copy. `zeroize` 1.9.1 in `src-tauri/Cargo.lock` is built
    without its `serde` feature, so `Zeroizing<String>` has no `Deserialize` of its own; the helper
    needs no feature and no configuration change;
  - **accepted residue:** `serde_json` decodes a string with escapes (every Windows `folder`, a
    `title` with `"` or `\`) in a scratch buffer of its deserializer that it does not wipe. It holds
    only `folder` and `title` (the two base64url fields have no escapes and are borrowed), at most
    one string's bytes at a time, and is freed with the deserializer at the end of the parse. The
    folder is no secret; a title is, so this leaves up to 200 characters of one title in freed
    memory, as the window's own command arguments do today. A wiping JSON reader of our own would
    close it at the cost of a second parser; not built;
  - decoded files and plaintexts are `Zeroizing<Vec<u8>>` (`open_note` already returns one);
  - team routes answer through new variants `route_wiped` and `http::response_wiped` that measure
    the answer first and write status line, headers, proof and body into one
    `Zeroizing<Vec<u8>>` of its final size, as `hangar_channel::endpoint_bytes` does.
  The other routes keep today's path.
- No answer carries a key, the ring, an epoch, a ledger digest or a path (condition 6). The only
  key id that crosses is the one in the header line of a `.note` file itself (`file` in a request
  and in the answer of `team/seal`), which is plaintext in the repository anyway; no field repeats
  it.
- **No error text.** Every mapping to a code drops the error's text: `ProjectNotesError::Io`,
  `Git`, `Keychain`, `Task` and any `io::Error` become `internal`, `UnsafeFolder` becomes
  `damaged`, `NotesCryptoError` becomes the entry codes below (`Entropy` from sealing becomes
  `internal`, step 25); any other variant takes the code the order of checks names, and
  `internal` where it names none. A test sends folders and files with marker names and checks
  that no answer holds the folder, a `\` or `/` outside base64url text, or the marker.
- **Write deadline.** An answer of a team route must be written within 15 s in all (`BODY_TIME`,
  the read side's bound), checked between writes on top of the per write timeout `WRITE_TIME`;
  past it the socket closes and the team slot is free again, so a client that reads slowly
  cannot hold a slot.
- `revision` in `team/status` is 1; an additive change raises it and Hangar Note sends a new
  optional field only after it saw the higher revision. Known answers for one 200 and one refusal
  of each route are pinned in both repositories before either side ships.

### Folders Hangar knows
One list for all three routes, checked before git or any file below the folder is touched:
1. **Shape:** the rule `sessions` applies (`hangar_channel::shown_folder`): on Windows an
   absolute path on a fixed local drive (`gate::local_fixed_drive`), on Unix an absolute path;
   no `..`, valid Unicode; and `ProjectNotes::folder_path` (not `is_network_or_device`). Else
   `invalid`.
2. **Known:** `git::path_key(folder)` (no resolution: `\\?\` dropped, `/` separators, no trailing
   separator, lower case on Windows and macOS) equals the `path_key` of an entry of
   - `commands::known_folders`: the working folders of Hangar's sessions, the main repository of
     each session in one of Hangar's worktrees, and the stored favorites and recent start places
     (the list agent provisioning already trusts, compared the same way as `known_of`), or
   - a team link's folder: `LinkedRepo::folder` of every `NotesTeam` of
     `TeamSide::teams()` (`TeamService::notes_teams`).

   Else `unknown-folder` (404). `path_key` lowercases on macOS (and Windows), so on a
   case-sensitive volume `/Work/app` would match a known `/work/app`, another folder. Therefore a
   `path_key` match counts only when both paths also resolve to the same folder by
   `fs::canonicalize`, on every platform. This is the comparison of `project_notes/team.rs`
   `same_dir` without its fallback: `same_dir` compares `path_key`s when a path does not
   resolve, here a path that does not resolve is no match. Resolving a local absolute path runs
   no git and contacts no host, since step 1 refused shares.
3. **Project:** `ProjectNotes::locate` (which runs `git::check_folder` first) maps the folder to
   its clone's main worktree. Its cache (`State::projects`) is keyed by `git::path_key(folder)`
   today, which lowercases on macOS, so on a case-sensitive volume `/Work/app` and `/work/app`
   would share one cached project, and step 2 protects only the known list, not this cache.
   Decision: the cache key becomes the folder's canonical path (`fs::canonicalize`) with `\\?\`
   dropped and `/` separators, lower case on Windows only. Only the key changes: `locate` and
   `folder_path` still get the path as the request spelled it, so a canonical Windows path with
   `\\?\` never reaches `folder_path`. A folder that does not resolve is not cached. On a
   case-insensitive macOS volume two spellings of one folder may get two entries of the same
   project, which costs a second git lookup and nothing else. The window profits alike. The
   other way, calling `locate` with the matched known entry, would still merge two known entries
   that differ only in case. `ProjectNotes::read_vault` then reads `vault.json` in the main
   worktree and refuses a linked or junctioned notes folder (`check_notes_dir`).

### Limits
| What | Number | Taken from |
| --- | --- | --- |
| body of `team/status` and of other `team/...` paths | 64 KiB | `hangar_channel::MAX_BODY_BYTES` |
| body of `team/open` and `team/seal`, and of their answers | 4 MiB | 2 MiB of `.note` bytes are 2 796 203 base64url characters, plus JSON framing |
| one `file`, and all `file`s of one `team/open` together | 2 MiB decoded | `MAX_FILE_LEN` (`crates/hangar-team-crypto/src/notes.rs`), the largest `.note` |
| entries of one `team/open` | 1 to 64, each id once | the draft |
| `plain` of `team/seal` | `MAX_PLAINTEXT` (1 MiB + 64 KiB), the Markdown at most 1 MiB of UTF-8 | crypto crate; `notes::MAX_NOTE_BYTES`, the check of `ProjectNotes::write_note` |
| `title` | the title rule, unchanged | `notes::validate_title`, 200 characters (`MAX_TITLE_CHARS`) |
| `team/open` and `team/seal` in progress at once | 2 | new `MAX_TEAM_CALLS`, the draft's number |
| `team/status` | 60 per 60 s | the draft |
| `team/open` | 120 per 60 s (7 680 notes) | the draft; above a full vault (`project_notes::MAX_NOTES`, 5 000) |
| `team/seal` | 120 per 60 s, of which `reseal` at most 60 | see answer 4 |

The window is `note_sends::RATE_WINDOW` (60 s). A rate counts every call that passed steps 1 to
13 of the order below, whatever its outcome; the rate check is step 14. A `busy` refusal does not
count, so waiting never grows (as `send`). A `busy` of the rate carries
`"retryMs": <integer>`, the time until the oldest counted call leaves the window (at most 60 000);
the field is optional, a `busy` for a full slot has none, and a client without it waits as the
draft says.

The 4 MiB limit applies only when the request path is byte for byte `/team/open` or
`/team/seal`; every other `/team/` path, a trailing slash, a query or another case included,
gets 64 KiB and then `unknown-route`; a path outside `/team/` with `teamToken` is `unauthorized`
(step 4) before any limit. A test covers each of these variants.

**Why 4 MiB is safe against ADR 0035's slots.** The 64 KiB bound kept 16 request slots
(`channel_slots::MAX_AUTHENTICATED`) at 1 MiB of bodies in all. A team call takes a slot of its
own (`MAX_TEAM_CALLS`, 2) **after** the request slot and **before** its body is read; a third gets
`busy` without a byte read. Copies of one call at its largest, counted on the path as it will be
built (common rules, "Wiping"): the body (4 MiB), the decoded files (2 MiB), the decrypted padded
plaintexts and their unpadded copies (`open_note` decrypts, then `unpad` copies: 2 x 2 MiB), the
base64url of the plaintexts (2.7 MiB) and the one answer buffer (2.7 MiB plus framing), with a
JSON text of the answer measured but not kept: 15.4 MiB, about 16 MiB per call, about 32 MiB
for both slots. Accepted for a desktop app; the alternative, 64 KiB with 64 calls per vault page,
would cost a git resolution per note. Every other slot keeps 64 KiB. The body time (`BODY_TIME`,
15 s) is unchanged: 4 MiB over loopback take milliseconds, and a client that sends slowly holds
one of the two team slots and with it one request slot, so at least 10 of the 12 slots
`sessions` and `send` keep beside the polls stay free.

### Order of checks
For every team route; the first that fails answers.

| # | Check | Code | HTTP |
| --- | --- | --- | --- |
| 1 | browser headers or another `Host` | `forbidden` | 403 |
| 2 | `Content-Type` not JSON | `unsupported-media-type` | 415 |
| 3 | nonce missing or malformed | `bad-request` | 400 |
| 4 | not `teamToken` (constant time) | `unauthorized` | 401 |
| 5 | `Content-Length` above the path's limit | `too-large` | 413 |
| 6 | no request slot free (16) | `busy` | 503 |
| 7 | `open`, `seal`: no team slot free (2) | `busy` | 503 |
| 8 | another `team/...` path (`team/enable`, `team/link`, `team/to-team` included) | `unknown-route` | 404 |
| 9 | not JSON, no numeric `version` | `bad-request` | 400 |
| 10 | `version` not 1 | `unsupported-version` | 400 |
| 11 | unknown, missing or mistyped field | `bad-request` | 400 |
| 12 | values: `folder` shape, `vault`, note ids (each once, 1 to 64 entries), base64url, `kind` and its fields, the meta line of `plain` | `invalid` | 400 |
| 13 | a decoded file or all files above 2 MiB, `plain` above `MAX_PLAINTEXT`, Markdown above 1 MiB | `too-large` | 413 |
| 14 | the route's rate | `busy` | 503 |
| 15 | folder not known | `unknown-folder` | 404 |
| 16 | no repository or no `vault.json` | `unknown-vault` | 404 |
| 17 | `vault.json` of a newer format | `newer-format` | 409 |
| 18 | `vault.json` damaged, notes folder a link or outside the repository | `damaged` | 409 |
| 19 | `vault.json` names another vault than `vault` | `vault-changed` | 409 |
| 20 | a solo vault | `not-team` | 409 |
| 21 | `open_team` refuses: `NotMember`, `NotLinked`, `Waiting { old_server: false }`, `Waiting { old_server: true }` | `not-member`, `not-linked`, `waiting`, `old-server` | 409 |
| 22 | `seal`: the save rule | `renewing`, `stale` | 409 |
| 23 | `seal`: `from` does not open | `unreadable`, `newer-format`, `unknown-key`, with `"from": true` | 409 |
| 24 | `seal`: the ledger rule of the kind | `old-key`, `not-seen`, `not-old`, with `"from": true` | 409 |
| 25 | no randomness, keychain failure | `internal` | 500 |

`team/status` stops after 15 and answers the state instead of 16 to 21. In `team/open` a file
that does not open is an error of its entry, not of the call. New codes, each a variant of
`hangar_channel::ErrorCode`: `unknown-folder`, `unknown-vault`, `vault-changed`, `not-team`,
`not-member`, `not-linked`, `waiting`, `old-server`, `damaged`, `newer-format`, `renewing`,
`stale`, `unreadable`, `unknown-key`, `old-key`, `not-seen`, `not-old`. A refusal of steps 23
and 24 is about the file in `from`, not about the vault, and says so with one more field under
the proof: `{ "version": 1, "error": "<code>", "from": true }`; every other error body stays
`{ version, error }` (with `retryMs` on a rate `busy`).

### `team/status`
As the draft, with these sources in Hangar's code:

```json
{ "version": 1, "folder": "C:\\work\\project" }
```
```json
{
  "version": 1,
  "revision": 1,
  "state": "unlocked",
  "vault": "00112233445566778899aabbccddeeff",
  "save": "ok",
  "verified": true,
  "manager": false,
  "linked": true
}
```
| Field | Source |
| --- | --- |
| `state` | `unavailable` (`locate` gives no project), `off` (no `vault.json`), `solo`, `newerFormat` (`VaultFile::Newer`), `damaged` (`VaultFile::Damaged`, `ProjectNotesError::UnsafeFolder`), `locked` (`open_team` refuses), `unlocked`; the names of `SharedStatus` where it has one |
| `reason` | with `locked` only: `team`, `link`, `waiting`, `oldServer`, the serde names of `LockReason` for `TeamLock::NotMember`, `NotLinked`, `Waiting { old_server: false }`, `Waiting { old_server: true }` |
| `vault` | the id for `solo`, `locked` and `unlocked`, else null |
| `save` | with `unlocked` only: `ok`, `renewing`, `stale` (the save rule) |
| `verified` | with `unlocked` only: `TeamRing::verified` |
| `manager` | `TeamNotes::manager` of the folder's team (`ProjectNotes::team_notes`); false without one |
| `linked` | `TeamNotes::linked`; false without a team |

The answer is read only: unlike `ProjectNotes::status` it resolves no Git conflict, re-encrypts
nothing and stages nothing; it is built from `locate`, `read_vault`, `team_notes` and
`open_team` alone (`open_team` may refresh the keychain cache in `team_ring`, as every read in
Hangar does).

### `team/open`
As the draft: `{ version, folder, vault, notes: [{ note, file }] }`, answered with
`{ version, results: [...] }` in the order of the request, each result either
`{ note, plain, oldKey, seen }` or `{ note, error }`.

- `plain`: what `crypto::open_note` returns, unchanged, as base64url. Hangar Note parses the meta
  line by `decode_plain`'s rules, its own title rule included (answer 10).
- `oldKey`: `Open::is_old(note_header(file).key)`; false in a solo vault, which never reaches
  this route.
- `seen`: `seen::Seen::contains(vault, seen::digest(file))` **after** this call's recording.
- **Recording**, the rule of `ProjectNotes::scan_known`: a file that opened under the newest key
  is added to the ledger when `Open::scans_are_known()` holds; a file under an old key never is.
- Entry errors: `crypto::note_header` `NewerFormat` as `newer-format`; `Malformed`, `Decrypt`,
  a wrong note id or vault (bound into the cipher) as `unreadable`; `UnknownKey` as
  `unknown-key` (it may arrive once Hangar is connected).
- Reading never waits for the save rule.

### `team/seal`
As the draft: `{ version, folder, vault, kind, ... }` with the kinds `write`, `copy`, `restore`,
`reseal`, answered with `{ version, note, file, by }`. Each kind in Hangar's code:

| `kind` | Hangar does, as its window does today |
| --- | --- |
| `write` (`note`, `plain`) | checks `plain` (exactly the fields `v`, `title`, `created`, `updated`, `by`; `v` 1; `title` passes `notes::validate_title` unchanged; times integers with `created <= updated <= now + 24 h` by Hangar's clock, else `invalid`, so no note can claim a future change and win every Git conflict by `updated`; Markdown UTF-8 at most 1 MiB), sets `by` to `TeamSide::person()` and seals as `ProjectNotes::seal_plain` does (`encode_plain`, then `seal_note`) but without its `write_atomic`: the route writes no file; learns the new file as `write_plain` does |
| `copy` (`note`, `from: { note, file }`, `title`) | opens `from`; `old-key` when `from` is under an old key (an old side is never the copy, `resolve_marked`); keeps `from`'s times, takes `title` by the title rule, sets `by`, seals under `note`; learns the new file only where `Open::scans_are_known()` holds (the conflict branch of `ProjectNotes::status`) |
| `restore` (`note`, `from: { note, file }`) | opens `from`; `old-key` when it is under an old key and not in the ledger (`ProjectNotes::restore_note`, `RestoreOldKey`); sets `by`, seals under `note`; learns the new file when `from` was in the ledger or `Open::scans_are_known()` holds |
| `reseal` (`from: { note, file }`) | opens `from`; `not-old` when it is under the newest key, `not-seen` when its bytes are not in the ledger; seals the plaintext unchanged, `by` included, under the same id; learns the new file as `reseal_known` does for one file, without its reads and writes |

**Old keys stay marked** (contract text for Hangar Note): a note with `oldKey` keeps its visible
mark until the person edits it. Hangar Note seals it with `write` only after an explicit edit or
rename by the person, never on opening, on a timer or as a side effect of another action; the only
automatic move to the newest key is `reseal`, and only for a note whose `seen` is true.

**The seen ledger fills.** It keeps at most `seen::MAX_ENTRIES` (20 000) digests per vault and
drops the oldest first. Every `write` adds one; at the full rate of 120 seals a minute that is
about 2.8 hours of saving before entries learned earlier are pushed out, and a note whose entry
was pushed out stays marked after the next key change instead of being re-encrypted (the safe
direction, but a mark nobody earned). Decision: the ledger keeps **the last digest per note id**:
format `hangar-seen 2`, one line `<note id> <digest>` each, a new digest of a note replacing its
older one, so the ledger holds at most one entry per note (`MAX_NOTES`, 5 000) whatever the number
of saves. An older version of a note brought back by a checkout then counts as unknown and stays
marked: stricter, never weaker. The note id is no secret (it is the file name). Entries of format
1 carry no id; they are kept as an id-less tail and leave by the old oldest-first rule. Hangar's
own writes use the same rule. An order by last use (LRU, an existing digest moved to the end when
seen again), as Hangar Note suggested, is not needed on top: with one entry per note the bound is
the number of notes, so autosaves can no longer push out what other notes earned, and nothing has
to leave while a vault stays within `MAX_NOTES`. Size: a line of format 2 is 36 + 1 + 64 + 1 =
102 bytes, so `seen::MAX_FILE_BYTES` becomes `MAX_ENTRIES * 102 + 64` (about 2 MB), the bound of
`MAX_ENTRIES` (20 000) staying for both kinds of entries together. **Older Hangar:** a version
that knows only format 1 reads a format 2 file as empty (`Entries::parse` requires the header
`hangar-seen 1`, `project_notes/seen.rs`) and writes format 1 over it at its next learned digest.
That is the safe direction: no note becomes known that was not; notes whose entries went stay
marked after the next key change until someone edits them.

Every kind seals with `crypto::seal_note`, which always takes `KeyRing::newest()`. `file` in the
answer is the new `.note`, `note` its id, `by` the name Hangar put into the plaintext.

**The save rule** (condition 2), before `from` is opened, for every kind:

| Code | When, in code | For Hangar Note |
| --- | --- | --- |
| `renewing` | `TeamRing { stale: true, verified: true }` (`ProjectNotes::team_ring`): this run's verified log reports `NotesKeysView::urgent` (`TeamState::rotation_urgent`) or an epoch newer than `fresh`, the epoch the newest key was confirmed under; also on a team server of version 1 once the log moved past the ring | an owner or admin has to add the key that shuts out whoever left; wait for `team-changed` |
| `stale` | `TeamRing { stale: true, verified: false }`: no verified log in this run (after a start, before the first connection) and the decision stored with the keychain cache (`t1 <fresh> 1 ...`) refuses | Hangar has not reached the team yet; wait for `team-changed` |

Both are `ProjectNotesError::Renewing` in Hangar's window today (`Open::check_writable`); the
routes tell them apart by `verified`, which `Open` already carries. A ring that is not `stale`
seals, also without a verified log in this run: ADR 0006's offline rule (answer 1). There is
never a fallback: no older key, no solo ring, no private note.

### `events`: kind `team-changed`
- `{ "kind": "team-changed" }`, no data, a new variant of `note_sends::Event`.
- Raised when a fingerprint of `TeamSide::teams()` changes: per team its project, its links
  (root, folder) and `team_service::notes_signature` of its view (key ids, `renewing`,
  `manager`, `speaks`, `exists`, `fresh`, `log_epoch`, `urgent`). Taken at every look of the
  channel (each `sessions` and `send`, every 250 ms of a waiting poll), as `sessions-changed`
  (`NoteSends::observe`); the hash never leaves the process. Whether this run verified a team's
  log is part of it: `TeamRing::verified` is `log_epoch.is_some()` (`project_notes/team.rs`,
  `team_ring`), and `log_epoch` is in `NotesSignature`, so the step from `stale` to `ok` changes
  the fingerprint. The fingerprint names `verified` explicitly anyway, so a later change of how
  `verified` is derived cannot drop it; a test checks that `stale` to `ok` raises the event.
- Only team state raises it. A change in the work tree (a pull that brings a new `vault.json`,
  new or changed `.note` files) does not; Hangar Note watches its files itself.
- The kind sits in the `token` scope's route. It names no folder, team or vault; a program with
  only `token` learns that some team state changed, nothing more.

### Writing next to Hangar Note (contract "shared-vault 1")
**Hangar Note's claim, verified in the code on 2026-11-30:** Hangar locks shared project notes
only inside its process. Every write of `src-tauri/src/project_notes.rs` (`write_note`,
`create_with`, `rename_note`, `delete_note`, `restore_note`, the conflict branch of `status`,
`reseal_known`, `project_notes/team.rs` `write_vault_files`) runs under `lock(&self.state)`, a
`Mutex` of this process, and writes with `persist::write_atomic`; no OS lock is taken (`grep`
finds no `ScopeLock` or `try_lock` there). Worse than a lost race: `write_note` gets only the new
text, reads the file again and replaces its body, so a version Hangar Note saved after Hangar's
editor opened the note is overwritten without notice. The private notes do not have this gap:
`notes_lock.rs` (contract "notes-shared 1", [[0025-notes-shared-with-hangar-note]]) gives every
note a version and holds a scope lock for each read-modify-write. Not yet reproduced by a test.

**Decision: adopt "shared-vault 1"**, with these amendments, so both apps behave the same:
1. **Lock file** `<git common dir>/hangar-notes.lock`, the common dir as `ProjectNotes::locate`
   already resolves it (`git rev-parse --path-format=absolute --git-common-dir`, canonicalised)
   and only when it passes `git::gitdir_allowed` for the folder (never a share) and looks like a
   git dir (`HEAD` a regular file and `objects` a folder, both without following a link).
   **Fail closed:** when the common dir cannot be verified (git missing, the git call times out,
   `gitdir_allowed` refuses, `--git-common-dir` gives nothing, `HEAD` or `objects` missing), both
   apps refuse every write below `.hangar/notes` and never write without the lock. The refusal is
   named `lock-unavailable` in the contract (Hangar: a new
   `ProjectNotesError::LockUnavailable`, "[notes_lock_unavailable] Not saved: the repository's
   lock cannot be used", shown as a failed save that keeps the text; Hangar Note: its own code of
   that name). Reading goes on. `locate`'s fallback to the folder's own work tree (a bare clone, a
   main worktree that does not count) is not refused by itself: the lock belongs to the
   repository, not to the worktree, and the fallback lies in the same repository, so it locks
   whenever its common dir passes the checks above. Both repositories get a test: no git on the
   path, a common dir on a refused place and one without `HEAD` each refuse a save with
   `lock-unavailable` and leave the file as it was.
2. **Lock rules of `ScopeLock`** (`notes_lock.rs`), unchanged: opened without following a link
   (`O_NOFOLLOW`, `FILE_FLAG_OPEN_REPARSE_POINT`), only a regular file with one name (a link, a
   folder or a hard link is refused), created 0600 and never truncated, read or written, shared
   for read and write but not delete on Windows, `File::try_lock` (`LockFileEx`, `flock`), the
   name checked again after locking. Hangar Note's `fsio::take_lock` has the same rules.
   `ScopeLock::acquire` takes a folder today; it gains a form that takes the lock file's path.
3. **Wait** `LOCK_TIMEOUT` (2 s) in steps of 10 ms (`LOCK_PAUSE`); then `LockError::Busy`, shown
   by the window as a failed save that keeps the text ("the notes folder is busy in another
   program"), never a write without the lock.
4. **What runs under it, and for how long:** every write below `.hangar/notes` (create, save,
   rename, delete into the trash, restore, move in either direction, conflict resolution,
   re-encryption, turning on with `vault.json`, `.gitattributes` and `README.md`, solo to team).
   **One hold covers one note:** reading its file again, the version check and the write; delete and
   rename check the version too, so a changed file is neither deleted nor renamed. Re-encryption
   takes the lock per note, never for a batch. Never held across a channel call, a dialog, a relay
   round trip or a whole status; sealing happens outside the lock (Hangar seals in its process
   before taking it, Hangar Note calls `team/seal` before taking it). A move between private and
   shared notes takes the private scope lock first, then `hangar-notes.lock`; both apps keep that
   order, so they cannot wait for each other.
   **Conflict resolution decides and acts under one hold per note:** after taking the lock the app
   asks git again whether the note's path is still unmerged (`git ls-files -u -- <path>`) and
   reads its stages again; a path no longer unmerged is left as it is, without a copy. Otherwise
   it checks that the stages still have the bytes it decided on and sealed from (sealing came
   first, outside the lock); if not, it releases the lock, writes nothing and decides again at
   the next status. Writing the kept file, writing the sealed copy and `git add` of both paths
   happen within that same hold. Hangar's conflict branch of `ProjectNotes::status` today decides
   from one `git status` for the whole folder (`parse_status`) and writes afterwards; it moves to
   this order.
5. **Version** = SHA-256 of the whole `.note` file as 64 lowercase hex (`notes_lock::version_of`;
   the same hash as `seen::digest`). Hangar's shared `read_note` returns it with the text, as the
   private notes' `NoteText` does, and `write_note` and `rename_note` take it back.
6. **A changed file** (its bytes are no longer the version the editor opened): the editor's text
   is saved as a new note under a new id, never over the other version, and the window says so.
   The version check fails under the hold, so the hold is released without a write; the copy is
   sealed outside the lock and written as a new file under a new hold, as point 7 describes for
   Hangar Note. Its title is `project_notes::copy_title(title, label, by)`, Hangar's existing
   conflict naming: `<title> (<label>, <name>)` when `by` has a name, else `<title> (<label>)`,
   cut to 200 characters. As in `resolve_marked`, `by` is the copy's own last editor, here the
   person (`TeamSide::person()`), so empty in a solo vault and for a person without a display
   name; `label` is the app's word for "other version" (Hangar: `sharedNotes.otherVersion`
   in 12 languages). Hangar Note's proposed `<title> (<otherVersion>)` is the solo form of the
   same rule; taking the whole rule makes both apps name a copy alike in both vault kinds.
7. **Team vaults through the routes:** Hangar Note calls `team/seal` first, then takes the lock,
   checks the version and writes the answered `file`. When the file changed meanwhile, the
   answered `file` is discarded unwritten and the lock released; Hangar Note asks for a second
   `write` seal of the editor's text under a new note id, titled by point 6 with the `by` of the
   first answer, and writes it as a new file under a new hold. Not `copy`: a `copy` keeps the
   other side's times and learns only where a scan would, but this text is the person's own edit. Hangar's routes take no lock, so a
   seal can never wait for the lock Hangar Note holds.

### Code map (to build)
| Part | Where |
| --- | --- |
| routes, per path body limit, team slot, new error codes, rates | `src-tauri/src/hangar_channel.rs` (`route`, `serve_one`, `ErrorCode`) |
| what the channel asks of shared notes and known folders, faked in tests like `Host` | a trait in `hangar_channel.rs`, implemented over `ProjectNotes`, `TeamService` and `commands::known_folders` |
| `channel_status`, `channel_open`, `channel_seal` | a new `src-tauri/src/project_notes/channel.rs` from `locate`, `read_vault`, `team_notes`, `open_team`, `team_ring`, `Open::is_old`, `Open::scans_are_known`, `seen`, `crypto::open_note`, `crypto::seal_note` |
| `renewing` or `stale` | `Open` already carries `stale` and `verified` from `TeamRing`; the routes tell the two apart from them, the window keeps `ProjectNotesError::Renewing` (`check_writable`) for both |
| `team-changed` | `note_sends.rs` (`Event::TeamChanged`, a second fingerprint), `team_service.rs` (`NotesSignature` hashable) |
| "shared-vault 1" | `notes_lock.rs` (lock by path), `project_notes.rs` and `project_notes/team.rs` (every write under it, version on read and save, copy on a changed file), the notes window (version handed back) |
| wiping of requests and answers | `hangar_channel.rs`: `zeroizing_string` (`deserialize_with`, no `serde` feature of `zeroize`), borrowed `&str` for `file` and `plain`, `route_wiped`; `channel_http.rs`: `response_wiped` |
| `locate` cache key | `project_notes.rs` `locate`: canonical path, lower case on Windows only |
| seen ledger format 2 | `project_notes/seen.rs` (`<note id> <digest>`, one per note, `MAX_FILE_BYTES` for 102 byte lines, format 1 read as an id-less tail) |
| new dependency | `data-encoding` 2 in `src-tauri` (already in the tree through the crypto crate, MIT, no dependencies) |
| tests | `hangar_channel/tests.rs` over real loopback sockets (every code in order with its proof, limits before the body, both save rule codes with a fake team side, verdict and recording, all four kinds, rates, `team-changed`); `project_notes/tests.rs` (a second process or handle holding `hangar-notes.lock` makes a save wait and then fail with `Busy`; a file changed under the editor becomes a copy; the lost update above reproduced first) |

## Answers to Hangar Note's questions
On the draft's numbering.

1. **`renewing` and `stale`: agreed as the draft splits them**, by `TeamRing::verified`
   (`project_notes/team.rs`, `team_ring`). "The ring is not fresh" means `stale` exactly: no
   verified log in this run and the stored decision refuses. Hangar does **not** refuse a write
   without a verified log while the stored decision allows it: that is ADR 0006's offline rule
   (phase 2 design, section 4: a device that has not seen a removal writes with the newest key it
   holds), Hangar's window follows it, and condition 2 asks for Hangar's rule, not a stricter one.
2. **Batches: agreed**, 1 to 64 entries, all files together at most `MAX_FILE_LEN` (2 MiB). It
   reads condition 3 rightly (the `.note` maximum per call) and resolves the folder once per 64
   notes: `open_team` runs git (`root_commit`) and `locate` for every linked folder on each call
   (`project_notes/team.rs`, `links`), which one call per note would repeat 5 000 times.
3. **4 MiB for `team/open` and `team/seal`: agreed**, justified against ADR 0035's slots under
   "Limits": a team slot of its own (2) taken before the body is read bounds the memory at about
   32 MiB (about 16 MiB per call, counted under "Limits") and leaves the 64 KiB bound of every
   other route as it is.
4. **Rates: 2 at once, 60 `team/status` and 120 `team/open` a minute as proposed; `team/seal`
   120 instead of 60**, of which `reseal` may use 60. Hangar's own panel saves up to twice a
   second (`SAVE_DELAY_MS` 500 in `src/NotesPanel.tsx`), and two notes edited at once with
   Hangar Note's one save a second per note already need 120. After a key rotation many known
   notes wait for `reseal`; capping it at half keeps 60 seals a minute for the person's own
   writes. The rate counts every call that passed steps 1 to 13 and is checked as step 14, not
   after every check as the draft has it; a rate `busy` carries `retryMs`. Counting this early
   protects the git and crypto work of steps 15 to 24; a client looping on `renewing` would
   otherwise run git on every call without limit.
5. **The kinds `copy`, `restore`, `reseal`: agreed, with today's rules exactly**, as the draft
   keeps them: a copy is known only where a scan would count it (the conflict branch of
   `ProjectNotes::status`), a restore also when its trashed bytes were known
   (`ProjectNotes::restore_note`). The copy holds another side's text that this computer never
   wrote; a restore's bytes lay in this computer's own trash, so knowing them earlier counts.
6. **Two writers: both apps may write, under "shared-vault 1"** (section above). Conflict
   resolution and re-encryption are deterministic rules on file bytes (`resolve_marked`: the later
   `updated` stays, the same copy naming; `reseal_known`: only known files, plaintext unchanged),
   so either app may run them; each takes the lock per note, asks git again whether the path is
   still unmerged, checks that the bytes are still the ones it decided on (`reseal_known` already
   reads the file twice for that) and leaves the file otherwise (section above, point 4). Two
   apps resolving one conflict therefore never make two copies. Two re-encryptions of one note
   can no longer both land, because the second sees changed bytes. Hangar keeps its notes panel
   and its own writes until Hangar Note's phase 4; no switch that stops Hangar writing a vault is
   needed.
7. **`team-changed`: yes**, in the existing `events` long poll (section above), raised from the
   fingerprint of `TeamSide::teams()` and `team_service::notes_signature`. Hangar Note reads
   `team/status` again for its shown folders on it and on focus, and can drop the 30 s poll.
8. **Known folders: one list for all three routes**, `commands::known_folders` (sessions,
   worktree roots, favorites, recent) plus the team links' folders (`LinkedRepo::folder`);
   everything else is `unknown-folder` (404). `team/status` answers any folder of the list, linked
   or not, so "Link this folder" stays possible where the person works. It does not answer an
   arbitrary folder, because even a status runs git there (`ProjectNotes::locate`), and condition
   4 keeps Hangar from following paths it did not already hold.
9. **`by` in the answer of `team/seal`: yes.** It is the name inside the plaintext every member
   reads anyway (`TeamSide::person()`, `TeamService::person`), no key material. `by` in a sent
   `plain` must be a JSON string (Hangar Note sends `""`) and is always replaced. When the person
   has no display name, `TeamService::person` gives `""` and Hangar seals with `by` empty, as its
   own window does today (`seal_plain` takes `open.by` as it is); refusing with `internal` would
   make team notes unsavable in Hangar Note for a person Hangar lets save, against condition 2's
   "Hangar's rule exactly". As built, Hangar cuts every `by` it writes or answers to 256 Unicode
   scalar values (`project_notes::MAX_BY_CHARS`), as an account's name may have 300; a `reseal`
   moves the plaintext unchanged and cuts only its answer's `by`.
10. **Titles Hangar would refuse: agreed.** `team/open` sends the plaintext unchanged; Hangar
    Note shows its own word for a title that breaks the rule, as `decode_plain` does with the
    window's `untitled`. A write (`write`, `copy`) is held to `notes::validate_title` unchanged and
    refused as `invalid`, never replaced.

## Consequences
- Hangar Note reads and writes team notes without holding a notes key; ring, save rule and seen
  ledger stay in one place, so the two apps cannot disagree on them.
- Any program of the same user that reads `endpoint.json` can open team notes of known folders
  and seal text under the newest key, at the rates above. That is more than the keychain cache
  gives it: the cache holds only the newest `CACHED_TEAM_KEYS` (12) keys, but `team_ring` puts the
  cache into the team's whole live ring (`project_notes/team.rs`, `team_ring`, the merge of the
  live ring and the cache), so `team/open` opens notes of every epoch. Accepted, because such a
  program reaches the whole ring without the channel: the device's identity keys lie in the same
  keychain, and with them it can fetch the team's `notes-keys` record from the relay
  (`notes.keys.get`, any member's device) and open it as Hangar does. The rates and
  `MAX_TEAM_CALLS` bound how fast it reads, not whether.
- A `write` seal counts as the person's own write in the ledger; a program with the team token
  can make a text count as known. It could write the ledger file itself.
- With "shared-vault 1" Hangar's shared notes gain what the private notes have had since ADR
  0025: no silent loss when both apps save one note, at the cost of a lock file in the Git common
  dir and a version that the notes window has to hand back.
- `team-changed` and the known folder list make the channel read `TeamService` and the main
  store on its own threads; both are already read from background threads by commands.

## Evidence
Read in the code on 2026-11-30, nothing built or run yet:
- `src-tauri/src/hangar_channel.rs`: `MAX_BODY_BYTES`, `TEAM_PREFIX`, `admit`, `route`,
  `shown_folder`, `parse`, `ErrorCode`, `BODY_TIME`; `src-tauri/src/channel_slots.rs`:
  `MAX_AUTHENTICATED`; `src-tauri/src/channel_http.rs`: `Status` (no 422, so every new code is
  409, 404, 400 or 413, one status per code as `ErrorCode::status` requires);
  `src-tauri/src/note_sends.rs`: `RATE_WINDOW`, `Event`, `observe`.
- `crates/hangar-team-crypto/src/notes.rs`: `MAX_FILE_LEN`, `MAX_PLAINTEXT`, `seal_note`,
  `open_note`, `note_header`, `is_note_id`, `NotesCryptoError`.
- `src-tauri/src/project_notes.rs`: `MAX_NOTES`, `locate`, `folder_path`, `read_vault`, `open`,
  `Open::is_old`, `Open::scans_are_known`, `scan_known`, `reseal_known`, `seal_plain`,
  `write_plain`, `write_note`, `restore_note`, `copy_title`, `resolve_marked`, the conflict branch
  of `status`; `project_notes/team.rs`: `team_ring`, `open_team`, `links`, `TeamLock`, `TeamRing`,
  `check_writable`, `team_notes`, `write_vault_files`; `project_notes/seen.rs`.
- `src-tauri/src/notes_lock.rs`: `ScopeLock`, `LOCK_TIMEOUT`, `LOCK_PAUSE`, `version_of`;
  `src-tauri/src/notes.rs`: `MAX_NOTE_BYTES`, `MAX_TITLE_CHARS`, `validate_title`;
  `src-tauri/src/git.rs`: `path_key`, `check_folder`; `src-tauri/src/commands.rs`:
  `known_folders`, `known_of`; `src-tauri/src/team_service.rs`: `notes_teams`, `person`,
  `NotesSignature`; `src-tauri/src/team_engine/notes.rs`: `NotesKeysView`;
  `src/NotesPanel.tsx`: `SAVE_DELAY_MS`; `src/i18n.ts`: `sharedNotes.otherVersion`.
- Hangar Note: ADR 0002 ("Conditions agreed with Hangar (2026-11-26)"), ADR 0021 ("Writing next
  to Hangar"), `local-channel.md`, `team-routes-contract.md`, `fsio::take_lock`.

> [!question] Unverified
> - That `data_encoding::BASE64URL_NOPAD` refuses every non-canonical input the draft names
>   (padding, other alphabet, white space, non-zero trailing bits); the crate's comment says so
>   for padding and trailing bits; a test pins all four when built.
> - That `TeamService::notes_teams` is cheap enough to fingerprint every 250 ms of a waiting poll.
> - The time of one `team/open` of 64 notes or 2 MiB (git, keychain, XChaCha20-Poly1305), and
>   that `team/status` answers within Hangar Note's 15 s in a large repository.
> - That a file lock in the Git common dir never disturbs git itself (git ignores files it does
>   not know there) and works where the common dir lies on another local drive than the work tree.
> - The lost update in `write_note` is read from the code, not yet reproduced.
> - The memory estimate per team call (about 16 MiB) is counted from the code path as designed,
>   not measured.
> - Windows folders with per-directory case sensitivity (`fsutil file setCaseSensitiveInfo`) are
>   covered by the canonical comparison of "Folders Hangar knows" only as far as
>   `fs::canonicalize` reports their case; not tried.

### Still open
1. **The team's name.** Hangar's window says "These notes belong to *Project*"; `team/status`
   carries no name, since `NotesTeam` holds only the project id. Whether Hangar Note needs one,
   and from where, is open.
2. **`team/enable`, `team/link`, `team/to-team`.** Until a decision, Hangar Note sends the person
   to Hangar for them.
