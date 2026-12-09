---
title: "ADR 0006: Encrypted project notes in the repository"
type: decision
status: accepted
superseded_by:
tags: [notes, e2e, git, teams, keychain, xchacha20poly1305, hkdf]
sources: ["[[note-gitattributes-measurement]]"]
created: 2026-11-10
updated: 2026-12-09
---

# ADR 0006: Encrypted project notes in the repository

## Context
Today every note is private to one computer: it lives in the app data folder, keyed by the
working folder ([[0004-notes-per-working-folder]], contract in [[notes]]). ADR 0004 rejected
storing notes in the project because they would end up in commits in plain text.

The owner now wants **project notes**: notes that live inside the project in a dedicated folder,
travel with the repository (so the team, and the owner's other computers, get them through Git),
and are **encrypted**, with the key created by the project's owner in Hangar, or on the website if
possible. The notes area must stay absolutely simple to use.

Building blocks that already exist:
- Team end-to-end crypto ([[team-crypto]]): device keys in the OS keychain, a signed membership
  log, a random 256-bit secret per key epoch wrapped to every confirmed device, a new epoch after
  every member or device removal, sealed and signed records (`EpochCipher`, XChaCha20-Poly1305),
  and a printable recovery code. A device keeps only the newest 8 epoch secrets
  (`team::KEPT_EPOCHS`).
- A shared project on the website is a team; a clone is linked to it explicitly by root commit and
  folder (`team::LinkedRepo`), so nothing is shared from a repository the person did not tick.
- The notes UI with the chips "This project", "All", "General", search, trash with undo and the
  detached window ([[notes-and-start-usability]]).

## Options

### Where the key comes from
1. **A password per project.** Everyone types it; weak passwords, sharing it over chat, no way to
   lock out a person who leaves. Rejected.
2. **Derive the notes key from the team's epoch secrets.** Nothing new to store, but a note
   written in epoch 3 needs epoch 3's secret: a new member holds only the current one (history is
   opt-in), a device keeps only 8, and every rotation would mean re-encrypting every note, which is
   churn in Git for every member. Rejected.
3. **A notes key ring of its own, distributed with the team crypto** (chosen for teams). Random
   notes keys, sealed as one signed team record under the current epoch; the device that rotates
   the epoch re-seals it. New members get every key at once, Git sees no key churn.
4. **Key ring sealed under epoch keys inside the repository.** Works without a server change, but
   every rotation needs a commit before a new member can read anything, and that commit must come
   from an admin who has the clone. Rejected for teams; the same file idea is used for solo mode,
   where nothing rotates.
5. **Key created on the website.** The website would either hold the key or serve the code that
   handles it; either way the operator could read the notes. Contradicts end-to-end encryption.
   Rejected (see "Team server and website").

### Where the files live
1. `.note/` as the owner suggested.
2. **`.hangar/notes/`** (chosen): one hidden top level folder per tool is the convention (`.github`,
   `.vscode`, `.idea`), it cannot collide with another tool's `.note`/`.notes`, and later Hangar
   project files fit under the same folder.
3. A separate Git ref (`refs/hangar/notes`): no working tree churn, but invisible to hosters, not
   pushed or fetched by default, and fragile with every Git client. Rejected.

## Decision

### 1. Storage layout
```
.hangar/
  notes/
    .gitattributes        written by Hangar: "* -text -diff -merge"
    README.md             plaintext: "Encrypted Hangar project notes", no project data
    vault.json            plaintext vault header (below)
    <note id>.note        one file per note, encrypted
```
- **One file per note**, named by a random note id (UUID v4, lower case). Titles never appear in
  file names. Separate files mean two people editing different notes never conflict, and adding a
  note never touches another file.
- **No shared index or order file.** Project notes sort by their last change (the panel already
  sorts that way); a manual order would rewrite many files on every drag. The trash is local:
  deleting removes the file from the working tree and keeps the encrypted file in the scope's local
  `.trash/` in the app data folder, so Undo and "Recently deleted" work as today; Git history keeps
  it as well.
- **`.gitattributes`** marks everything binary (`-text -diff -merge`): no CRLF conversion on
  Windows (the bytes stay stable), no useless ciphertext diffs, and on a conflict Git keeps "ours"
  in the working tree instead of writing conflict markers into ciphertext; Hangar resolves it
  (section 6). Measured on Windows with git 2.56 ([[note-gitattributes-measurement]]): the bytes
  stay unconverted under every `core.autocrlf`, and a conflict leaves `UU` (modify/delete `UD`,
  add/add `AA`) with the stages readable through `git cat-file blob :2:<path>` and `:3:<path>`.
  A rebase swaps what stages 2 and 3 mean, so Hangar decides by the note's `updated` time.
- **Committed on purpose.** Hangar never edits `.gitignore`. If `git check-ignore` says the folder
  is ignored, the notes panel says so ("Your .gitignore keeps shared notes out of Git") instead of
  silently not sharing.
- **Which checkout:** project notes are read and written in the clone's **main worktree** (the
  first entry of `git worktree list`), whichever worktree a session runs in. Otherwise every task
  worktree would fork the notes per branch and they would arrive only with the task's merge.
  Bare clones and a missing main worktree fall back to the session's worktree.
- **Hangar never commits or pushes notes in phase 1.** Notes travel with the person's normal
  commits; the panel shows "2 note changes not committed yet". A "Commit notes" action follows in
  phase 3.

### 2. File formats
**`vault.json`** (UTF-8, LF, keys in fixed order, pretty printed, rewritten only when its content
changes):
```json
{
  "format": 1,
  "vault": "<32 lower case hex digits, random>",
  "mode": "team",
  "team": "<16 hex digits: first 8 bytes of SHA-256(label, team id)>"
}
```
Solo mode has `"mode": "solo"` and `"codeSlot": "<base64url>"` instead of `"team"`. The team id
itself is not written: the repository may be public, and the hint is enough for a member's Hangar
to recognise one of its own teams. An unknown `format` makes Hangar show the notes as "made with a
newer Hangar", read only.

**`<note id>.note`** (ASCII, two lines, LF):
```
hangar-note 1 <key id, 16 hex digits>
<base64url without padding: nonce (24 bytes) || XChaCha20-Poly1305 ciphertext and tag>
```
Plaintext outside the ciphertext: the format version, the note id (file name) and which key
encrypted it. Nothing else; not the title, not the times, not the author.

**Plaintext inside** (before padding): one JSON line, a line feed, then the Markdown body.
```json
{"v":1,"title":"...","created":1762770000000,"updated":1762770000000,"by":"Display name"}
```
`by` is the display name of the last editor in team mode (empty in solo mode). The plaintext is
padded with zero bytes after a length prefix to the next multiple of 256 bytes, so the file size
reveals the length only roughly. Limits as today: Markdown at most 1 MiB UTF-8, title rules of
[[notes]].

**Associated data and key per file:**
```
file key = HKDF-SHA256(salt none, ikm = notes key,
                       info = field("hangar-notes/v1/file") || field(vault) || field(note id))
aad      = field("hangar-notes/v1/note") || field(format 1) || field(vault)
           || field(note id) || field(key id)
```
`field` is the length-prefixed framing of the crypto crate. A fresh random 192-bit nonce per
write. Binding vault and note id means a file renamed to another note's id, or copied into
another repository, does not open; binding the key id means the header cannot be changed to point
at another key.

**Churn:** encryption makes every write change the whole file, so Hangar writes a note only when
its decrypted content actually changed (not on open, not on a no-op save, debounced as today), and
never re-encrypts untouched notes, also not after a key change (section 3). A Git diff therefore
shows exactly the notes someone edited. *Amended 2026-11-25:* after a removal Hangar does
re-encrypt the notes it knew under the new key ("Old keys after a removal" below); that is the
one write without a content change.

### 3. Key model
A **notes key** is a random 256-bit key with a random 64-bit **key id**. A **key ring** is the set
of all notes keys a project ever had; new writes always use the newest, reads use whichever the
file names. Keys are only ever added, never removed, so an old note stays readable.

**Team mode (preferred, owner's "create the key" = turn on shared notes for a team project):**
- An owner or admin turns on shared notes in a clone linked to the team project. Hangar creates
  the first notes key and seals the key ring as a new team record kind, **`notes-keys`**, with
  `EpochCipher::seal` under the current epoch: team, epoch, kind, record id, sender, log head and
  counter are bound, and the record is signed by the device. Members' devices open it with
  `open_verified` and accept it only from a device whose member is owner or admin in the verified
  log at the record's head. One key ring per team serves every repository linked to it; the vault
  id keeps their files apart.
- **Members get the keys through the existing device confirmation.** A confirmed device holds the
  current epoch, fetches the `notes-keys` record and unlocks. No extra step, no code to type.
- **Rotation:** the device that rotates the epoch (always an owner or admin) re-seals the key ring
  under the new epoch in the same step, from its keychain cache. If the epoch changed because a
  member or device was **removed**, it adds a new notes key first, so notes written afterwards are
  unreadable for the removed person. Untouched notes keep their old key: the removed person had
  that key and the Git history anyway, re-encrypting would protect nothing. *Amended
  2026-11-25:* re-encrypting does protect something, the authenticity of what members read;
  see "Old keys after a removal" below. If the rotating device
  has no cached key ring, the next owner or admin device that is online re-seals it.
- **Monotonic:** a device keeps the union of all keys it has accepted; an older record replayed by
  the relay cannot take keys away, and a record with fewer keys is ignored.
- **Cache:** the key ring is cached in the OS keychain (service `hangar-team`, entry per team,
  `v1 <key id>:<hex>...`). The Windows credential store holds at most 1280 UTF-16 units per entry
  (`secrets::MAX_VALUE_UNITS`), about 16 keys; older keys are fetched from the record on demand.

**Solo mode (projects without a team):**
- Turning on shared notes creates the first notes key, stores the key ring in the keychain (entry
  per vault) and shows a **notes recovery code** once: 128 random bits, Crockford base32 in eight
  groups of four with a checksum, the format of the team recovery code with its own version byte,
  so the two can never be mixed up.
- `vault.json` carries a **code slot**: the key ring sealed with XChaCha20-Poly1305 under
  `HKDF-SHA256(ikm = code entropy, info = field("hangar-notes/v1/code-slot") || field(vault))`.
  On another computer or after the keychain is lost, typing the code once unlocks the project.
  128 bits suffice without password hashing, as for the team recovery code: the code is random,
  not chosen by a person.
- **Solo to team:** sharing the project with a team later moves the key ring into the team's
  `notes-keys` record, adds a new notes key and removes the code slot from `vault.json`. The old
  code still opens the notes written before the switch through Git history; they were the owner's
  own.

**New clone:**
| Situation | What the person sees |
| --- | --- |
| Team mode, device confirmed, clone linked | nothing: unlocked automatically |
| Team mode, member of the hinted team, clone not linked | "These notes belong to *Project*. Link this folder?" (the existing tick) |
| Team mode, device not confirmed yet | the existing "waiting for confirmation" with its safety number |
| Team mode, not a member | "Shared notes of a team you are not in", locked |
| Solo mode, key ring in the keychain | nothing: unlocked |
| Solo mode, no key | "Enter the notes recovery code" |

**Lost keys:** team mode recovers through any other device or the team recovery code; solo mode
only through the notes recovery code. Without it the notes are gone for good; setup says so in one
sentence and offers "Copy" and "Save as file" before the switch can be turned on.

### 4. Algorithms and libraries
No new dependency. Everything is in the tree through `crates/hangar-team-crypto`:
XChaCha20-Poly1305 (`chacha20poly1305` 0.11, random 192-bit nonces make nonce reuse across
devices and branches negligible without coordination), HKDF-SHA256 (`hkdf` 0.13, `sha2` 0.11),
`getrandom` 0.4 (fallible), `data-encoding` 2 (canonical base64url), `zeroize`, and the existing
recovery code encoding. The sealing of `notes-keys` reuses `EpochCipher` unchanged.
The pure part (file format, key ring, code slot) goes into a new module `notes` of the crypto
crate, with test vectors in `test_vectors.py` like the other formats; the app part
(`src-tauri/src/project_notes.rs`) does the file I/O, Git calls and keychain access.

### 5. Team server and website
- **Relay (protocol crate, team server):** one new record kind and three messages:
  `notes.keys.set` (sealed, owner or admin ticket only, current epoch only, one per team, the
  newest replaces the older), `notes.keys.get` (any member) and the event `notes.keys.updated`.
  About 2 KiB per team. The relay stores an opaque blob; it never sees a notes key or a note.
- **Website:** nothing is required. Optional: a line on the project page "Shared notes: on, keys
  are created in the Hangar app" (the relay can tell from the stored record that notes exist).
  **Keys are never created on the website:** a key made in the browser comes from code the server
  delivers, so the operator could read every note; that breaks the promise of [[team-crypto]].
- **What stays out of the server:** notes themselves (they travel through Git), titles, the vault
  id, the repository.

### 6. User experience
- **Where:** the "This project" chip shows two groups: **Shared** (lock icon, "in the
  repository") and **Only on this computer** (today's notes). "All" and search include unlocked
  shared notes with the same icon. Each group has its own "+"; a note's More menu gets "Move to
  shared notes" and "Move to this computer". Decrypted notes are never written to disk; search
  decrypts in memory. *Amended 2026-11-13:* the two groups became a **Private | Shared** switch
  above the list; see [[notes]].
- **First-time setup in one step:** in a Git repository without `.hangar/notes`, the Shared group
  shows one line: "Share notes with everyone who has this repository, encrypted." and a button
  **Turn on**. One dialog: in a team project (owner or admin) it says who will be able to read
  them and has one button; in a project without a team it shows the recovery code with Copy and
  Save and the button enables after "I saved it". Members without the right see "Ask an owner or
  admin of *Project* to turn on shared notes".
- **States** of the Shared group: *Off* (setup line), *Unlocked* (the notes), *Locked* (one line
  with the reason and the one action from the table in section 3), *Newer format* (read only),
  *Conflict* (below). Never more than one action per state.
- **Merge conflicts:** one file per note makes them rare: only when two people changed the same
  note. When `git status` shows a conflicted `.note` file, Hangar resolves it without asking,
  losing nothing: the version with the later `updated` stays, the other becomes a new note
  "*Title* (other version, *Name*)" in the same vault; Hangar writes both and stages exactly these
  files (`git add -- <path>`), never commits. A notice says what happened. An in-app three-way
  text merge follows in phase 3. A conflict in `vault.json` (two people turned on notes on two
  branches) keeps the vault whose id sorts first; notes of the other vault are re-encrypted into
  it by a device that holds both key rings, otherwise they stay locked with "made in another
  vault".
- **Agents** see only ciphertext in `.hangar/notes`; "Send to terminal" works for shared notes as
  for private ones. *Amended 2026-11-25:* a note under an old team key asks first ("Old keys
  after a removal").

### 7. Threat model
- **Protected:** title, content, times and author against everyone with read access to the
  repository (a public host, forks, CI, backups), the team server operator, and removed members
  for notes written after their removal. Each file is authenticated: a changed, truncated,
  renamed or transplanted file does not open.
- **Not protected:** the number of notes, their rough size, which notes change and when, and who
  committed (Git metadata); rolling a note back to an older version or deleting it (anyone with
  write access can, as with code); a member altering another member's note or writing a false
  `by` (any key holder can; `by` is a hint, not a signature); a compromised computer, the
  keychain read by another process of the same user, the plaintext in the WebView's memory.
- **Relay:** cannot read or inject keys (`notes-keys` is signed and checked against the verified
  log's roles); can withhold the record, which only delays unlocking on new devices.
- **Removed members** keep every note up to their removal; the UI says so in the removal dialog,
  as it does for team content.

### 8. Non-goals
Per-note sharing or access lists (it is all or nothing per project); sharing with people outside
the team; live co-editing; a history browser beyond Git; encrypting other files of the repository;
keys created on the website; giving agents decrypted shared notes automatically. (Team
decisions, which agents do get, are a separate kind written for that purpose and stored outside
`.hangar/notes`; see the amendment draft in [[0005-team-collaboration]].)

## Consequences
- ADR 0004 stays valid for private notes; this ADR adds a second, shared kind next to them.
- The team protocol gains a record kind and three messages; the external crypto review
  ([[team-crypto]], "Questions for the external review") must cover the notes formats too.
- Shared notes depend on Git for transport: people see each other's notes after commit, push and
  pull, not live. That is the price of the owner's "in the project folder".
- Phased rollout:
  1. **Phase 1 (MVP):** crypto module with test vectors; layout, formats, solo mode with the
     notes recovery code; Shared group with Off, Unlocked and Locked; main worktree rule; automatic
     "keep both" conflict resolution; measurement of `-merge` stages and of the `.gitattributes`
     behaviour on Windows, macOS and Linux.
  2. **Phase 2 (teams):** `notes-keys` record and relay messages, re-seal on rotation with a new
     key after removals, link prompt for unlinked clones, solo to team switch.
  3. **Phase 3:** in-app three-way merge, "Commit notes", moving notes between vaults, signed
     authorship if the owner wants it.

## Owner decisions (2026-11-10)
1. Folder name: `.hangar/notes/` (chosen by the owner over `.note/`).
2. Only owners and admins turn on shared notes in a team project, matching who rotates keys.
3. New members read all earlier shared notes, like the repository's history.
4. The notes recovery code is mandatory in solo mode (chosen by the owner): setup does not finish
   until the code is confirmed.
5. Hangar never commits note changes by itself; phase 3 adds a "Commit notes" button.

## Phase 1 as built (2026-11-10)
- Crypto: `crates/hangar-team-crypto/src/notes.rs` (`KeyRing`, `seal_note`/`open_note`,
  `NotesRecoveryCode` with version byte `0xA8`, so every notes code starts with `N`,
  `seal_code_slot`/`open_code_slot`), test vectors recomputed by `test_vectors.py`. The code slot
  is `base64url(0x01 || nonce || ciphertext)` with associated data
  `field("hangar-notes/v1/code-slot") || field(0x01) || field(vault)`, the key ring inside is
  `0x01 || count || (key id || key)*`. The vault id is bound as its 16 raw bytes, the note id as
  its UUID text, the key id as 8 raw bytes.
- App: `src-tauri/src/project_notes.rs`; contract in [[notes]], "Shared notes". The key ring lives
  in the keychain service `hangar-notes` (account `notes/<vault id>`), one service for release and
  debug builds: a key ring is the person's data, not a device identity, and a dev build must open
  the same notes. Team vaults show as locked until phase 2.
- Setup is two calls (`shared_notes_prepare`, then `shared_notes_enable` after "I saved the
  code"); the code exists only in memory between them, at most 15 minutes, and goes when the
  dialog closes (`shared_notes_cancel`). A failure before a file is written (for example the
  keychain refusing) keeps the setup, so a retry seals the code the person already saved.
- The code is saved only outside any Git work tree (the save dialog starts in Documents; besides
  git's answer, any `.git` entry in the folder or above refuses the place, since git reports no
  repository it does not trust); Copy
  marks it as secret for clipboard histories and clears the clipboard after a minute if it still
  holds the code.
- `.hangar` and `.hangar/notes` must be real folders inside the repository: a link or junction is
  refused before anything is read or written. The main worktree counts only if its `.git` exists
  and it shares the folder's git common directory.
- The keychain entry is never overwritten when it cannot be read or names a newer format
  (`v2` and up), and a keychain read error stops the write.
- "Move to shared notes" and "Move to this computer" (section 6) are in phase 1 as well; they
  create the note in the target and move the source to its trash.
- A `vault.json` conflict is resolved only when both sides are vaults of this format and this
  computer holds both key rings: then the vault whose id sorts first stays and the other vault's
  notes are re-encrypted into it. A side of a newer format, a damaged side, an unreadable stage or
  a missing key ring leaves the conflict to the person, so a foreign vault never wins by its id.
- Conflict stages are read as the XY code promises them (`UU`/`AA`: 2 and 3, `UD`/`AU`: 2,
  `DU`/`UA`: 3); a stage that cannot be read whole leaves the conflict. `DD` (both sides deleted
  or renamed the note away) is cleared with `git rm --cached`.
- A scan and a search read at most 256 MiB each, check each file's header before reading it, and
  the scan remembers files that did not open until the file, the vault id or the ring's key ids
  change.
- A conflicted note whose either side does not open here is left to Git (nothing would be lost,
  but nothing can be copied either).

## Phase 2 design (2026-11-22)
Approved by the owner with the board card "Notes phase 2: team mode". This section fixes what
section 3 and 5 left open; where it differs from them, this section wins.

### 1. Protocol version 2, shared with ADR 0005
- **Two numbers, not one.** The envelope's `v` stays **1** (`ENVELOPE_VERSION`): every frame of
  this generation keeps the envelope it has today, so a relay or app of version 1 never refuses a
  frame for its `v`. Checked in the code: `envelope()` refuses any `v` other than its own before
  it reads anything else, so raising `v` would cut every old peer off. The message set gets its
  own number: `PROTOCOL_VERSION` becomes **2**, `MIN_PROTOCOL_VERSION` stays 1 and
  `ProtoRange::CURRENT` is `{min: 1, max: 2}` on both sides. `hello.proto` offers the range,
  `welcome.proto` names the version the relay chose for this team on this connection (the
  highest both speak, `ProtoRange::negotiate`), and `check_welcome` already accepts any version
  the client offered.
- **Old peers.** A version 1 relay negotiates 1 with a new app (its range is `{1, 1}`); a new
  relay negotiates 1 with a version 1 app. Nothing else changes for them: the new kinds below are
  never sent to them, and no existing message gains a field.
- **Who may send what.** Each message kind names the version that introduced it
  (`ClientMessage::since`, `ServerMessage::since`). The app sends a kind of version 2 only on a
  team whose `welcome.proto` is 2. The relay answers a kind newer than the team's negotiated
  version with `err badRequest` (as an old relay does) and never sends such a kind to that
  connection. Both rules hold in both directions, so mixed versions never meet a frame they
  cannot decode.
- **No new field in an existing message.** Server bodies are `deny_unknown_fields` and logged
  events come back on replay ([[team-protocol]]), so the answer to `notes.keys.get` is a new
  server message, not a new field of `ack`.
- **ADR 0005's decisions draft** uses the same version 2 when it is built: its kinds join the
  list of version 2 kinds, or a version 3 if they ship later than this. Nothing of it is built
  here.

### 2. Messages (version 2)
| Direction | Type | Body | Answer, rules |
| --- | --- | --- | --- |
| client | `notes.keys.get` | none | `notes.keys`; any member's device |
| client | `notes.keys.set` | `base` (the version the sender built on, 0 for none), `content` sealed | a device of the verified log whose member is owner or admin (the lower of log role and ticket role, as for `key.rotate`); `content.epoch` the current epoch (`staleEpoch`); `base` equal to the stored version, else `conflict`; at most `MAX_INLINE_CIPHERTEXT_LEN`; deduplicated by op id; `ack`, then `notes.keys.updated` to every connection of the team that speaks version 2 |
| server | `notes.keys` | `record`: `{version, by {member, device}, content}` or null | the answer to `notes.keys.get`, carrying its op id; never logged |
| server | `notes.keys.updated` | `version`, `by` | a live hint, never logged, no `seq`, no replay |

- **One record per team** (all repositories linked to the team share it; the vault id keeps
  their files apart). The relay stores the newest only, with a version number it counts up per
  team (from 1). `base` makes the write a compare and set: two admins who turn on shared notes
  in two repositories at once cannot overwrite each other's key ring. The loser gets `conflict`,
  fetches, merges both rings and writes again.
- **Replay without the log.** `notes.keys.updated` is a hint like `key.wrapped`: what counts is
  `notes.keys.get`, which the app sends after every `welcome` of version 2 once the device holds
  the current epoch's secret, and again on every hint. So the event log carries no new kind and
  a version 1 app's replay never meets one.
- **Removal.** The record goes with the team (project deleted). Removing a member or a device
  touches it not: the next rotation re-seals it (section 4).
- **Size.** A key ring of `MAX_KEYS` (255) keys is 2 + 255 x 40 bytes; sealed and encoded it
  stays below 14 000 characters, within `MAX_INLINE_CIPHERTEXT_LEN` (16 KiB). About 1 KiB for a
  team with a few keys.

### 3. The record
- **Kind** `RecordKind::NotesKeys`, label `notes-keys`, record id empty: sealed with
  `EpochCipher::seal` under the current epoch, so team, epoch, kind, sender, log head and counter
  are bound and the sending device signs it. The relay cannot move it to another team or present
  it as another kind.
- **Plaintext** the key ring's binary form of the code slot, unchanged:
  `0x01 || count (u8) || count x (key id (8 bytes) || key (32 bytes))`, oldest first.
  `MAX_KEYS` rises from 64 to 255, the most a one-byte count holds; solo vaults never have more
  than one key, so no older Hangar meets a larger ring.
- **Opening** (`notes::open_notes_keys`): `EpochCipher::open_verified` against the verified log
  (sender's keys at its head, signature, epoch start, decryption, fork), then the sender's member
  must be **owner or admin in the verified log now**, and the sending device must be **listed in
  the verified log now with the keys that signed** (`NotesKeysError::SenderRemoved`). A record of
  an admin who was demoted since no longer counts; an owner's or admin's device re-seals it
  (section 4). Members never accept a ring from a member. The device check matters because a
  removed device keeps the secrets of every epoch it had: under an epoch a member's device still
  keeps, it could otherwise seal a ring with a key of its own, naming a log head from before its
  removal, and that key would become the newest one everybody writes with (security review
  2026-11-22).
- **Monotonic.** A device keeps the union of every ring it accepted (`KeyRing::merge`). A record
  with fewer keys, or an older one the relay shows again, adds nothing and takes nothing away. A
  key id with other bytes than a known one is refused as forged, and the record with it.
- **Not run through `ReplayGuard`:** the record is state the relay shows again on every fetch,
  like a reservation note after a resync; the union rule makes an old copy harmless.

### 4. Rotation and re-sealing
- **Every rotation adds a key.** Epochs change only after a member or device left (or the first
  one), so a re-seal under a newer epoch always adds one new notes key first: notes written
  afterwards are closed to whoever left. Old notes keep their keys (section 3 of the decision).
- **Who re-seals.** An owner's or admin's device, after every log fetch while connected with the
  current epoch's secret on a version 2 relay, compares the record with what it holds and writes
  a new one when:
  1. the record's epoch is older than the current epoch (a rotation happened): add a key, seal;
  2. there is no record, but this device holds a complete ring (it turned notes on, or the relay
     lost the record): seal what it holds;
  3. the record's sender is no longer owner or admin, or the ring holds keys the record lacks
     (a lost race): seal the union.
  The device that rotates does this right after its rotation lands, so the window in which a
  member could still write with a key the removed person knows is one round trip when the
  rotating device has the ring.
- **Only with a complete ring.** A device re-seals only a ring that holds every key of the newest
  record it opened, or one it created itself: the keychain caches only the newest keys (section
  6), and sealing that subset would take older keys away from every member who joins later. A
  manager without a complete ring waits for another owner's or admin's device.
- **Conflicts.** `conflict` on `notes.keys.set` means another device wrote first: fetch, merge,
  decide again. At most three refused writes per connection, then the device waits for the next
  connection, as for `key.rotate`.
- **At the cap.** A ring of 255 keys takes no new key: the re-seal under the new epoch keeps the
  newest key, and the Team view logs nothing more. 255 removals in one team are far beyond any
  team this product serves; the alternative (a second record) costs a format for a case that
  does not occur. Accepted and documented.
- **Writing while the key is old.** While the verified log names a removal whose rotation has not
  landed (`TeamState::rotation_urgent`), or the ring's newest key was put in place under an older
  epoch than the log's current one, shared notes stay readable but refuse to save ("Waiting for
  an owner or admin to renew the notes key"; `NotesKeysView::renewing`). This is taken from the
  verified log, not from the connection or the relay's answer, so a relay that answers "no
  record", shows an old one or negotiates version 1 cannot keep the old key in use. A manager's
  re-seal adds a key whenever the newest one predates the current epoch, whatever record the relay
  shows. Only a device whose own log has not seen the removal yet (offline) writes with the newest
  key it holds: it cannot know better, and refusing would make notes unusable offline.

### 5. Rights
| Who | Can |
| --- | --- |
| owner, admin | turn on shared notes for the team project (first record), switch a solo vault to the team, re-seal |
| member | read and write the notes once its device is confirmed and holds the current epoch's secret |
| new member | reads every earlier note: the record holds every key the team ever had (owner decision 3) |
| removed member or device | keeps every key it had; never gets a key added after its removal |
| relay | stores and serves one opaque blob per team; checks role, epoch and version; sees no key |
| members of other teams | see "Shared notes of a team you are not in" |

### 6. The keychain (phase 2 blocker)
The Windows credential store takes at most 1280 UTF-16 units per entry; a ring entry takes
2 + 82 per key. Decision: the team ring is **not** stored whole. The keychain (service
`hangar-notes`, account `team/<team key>`, the same per server and project key the team uses)
caches the **newest 12 keys** (986 units), enough to read and write offline everything written
since the last 11 rotations. The whole ring lives in memory after the first `notes.keys` of a
run. A note whose key is neither cached nor in memory counts as unreadable until the device is
connected. A cache entry that cannot be read or is of a newer format is never overwritten (as
for solo vaults). Solo vaults keep their one-key entry `notes/<vault id>` unchanged. The
alternative, splitting the ring over several entries, keeps every key on disk but adds a
second format and a partial write to recover from; the relay already keeps the ring.

### 7. Files
- **Team hint** in `vault.json`: `"team": hex(first 8 bytes of SHA-256(field("hangar-notes/v1/team")
  || field(team id)))` (`notes::team_hint`). The hint tells a member's Hangar which of its teams
  the vault belongs to; it does not let anyone outside find the team id behind it without
  guessing ids.
- Team vaults have no code slot. A vault switched from solo keeps its vault id and its note
  files; only `vault.json` changes (`mode`, `team`, no `codeSlot`).

### 8. States in the app
| Situation | Shared side shows | Action |
| --- | --- | --- |
| team vault, linked, keys present | the notes | |
| team vault, linked, key renewal pending (section 4) | the notes, read only, one quiet line | |
| team vault, the hint names a team of this person, clone not linked | "These notes belong to *Project*." | **Link this folder** |
| team vault, linked, device waits (confirmation, key, connection) | "Shared notes open once this computer is connected to *Project*." | |
| team vault, linked, team server of version 1 | "Shared team notes need a newer team server." | |
| team vault, no team of this person matches | "Shared notes of a team you are not in." | |
| no vault, linked team project, owner or admin, version 2 relay | the setup line | **Turn on** (one dialog, no code) |
| no vault, linked team project, member | "Ask an owner or admin of *Project* to turn on shared notes." | |
| solo vault unlocked, linked team project, owner or admin, version 2 relay | a quiet line "Share with *Project*" | **Share with team** (one confirmation) |

"Linked" means the team project links a clone of this repository (same root commit) whose main
worktree is this vault's main worktree: the vault lives in the main worktree, and the person
ticked one of its folders for the team. Linking from the notes side links the main worktree's
folder.

### 9. Solo to team
An owner or admin with the solo vault unlocked confirms "Share with *Project*": the device fetches
the team's record (if any), merges the solo ring into it, adds a new key, seals the union as the
team's record (`base` from the fetch), and only after the relay's `ack` rewrites `vault.json` to
team mode without the code slot and caches the ring under the team's keychain entry. The solo
keychain entry stays: the notes recovery code still opens the history before the switch, as
section 3 says. A refused write changes no file.

### 10. Test vectors
`crates/hangar-team-crypto/test_vectors.py` recomputes, independently with the Python standard
library, the team hint of a fixed team id and a `notes-keys` record (fixed signing seed, epoch
secret, log head, counter, nonce, two keys) byte for byte, including its signature; the Rust
test pins the same strings.

### 11. Threat model (additions)
- **Relay:** cannot read the ring (sealed under the epoch key); cannot forge it (signed, sender
  must be owner or admin in the verified log); cannot move it between teams or kinds (associated
  data); cannot take keys away (union); cannot make a member accept a member's ring. It can
  withhold the record or serve an old one: new devices then wait, nothing leaks. It can refuse
  every write: members then keep writing with the newest key they hold until a write lands
  (section 4, offline rule).
- **A removed member** keeps every key up to its removal and the Git history; it gets no key added
  afterwards, because the first re-seal after the rotation adds one under an epoch it does not
  have.
- **An owner or admin** can publish a ring with fewer keys; members keep the union, but members
  who join afterwards would miss the dropped keys. Owners and admins are trusted with the team's
  keys anyway (they rotate them).
- **Window:** between a rotation and its re-seal, devices that do not know of the rotation yet
  write with the old key. On the rotating device the re-seal follows at once; connected member
  devices stop saving until it lands.

## Phase 2 as built (2026-11-22)
- **Crates:** protocol version 2 in `crates/hangar-team-protocol` (`ENVELOPE_VERSION` 1,
  `PROTOCOL_VERSION` 2, `ProtoRange::CURRENT` `{1, 2}`, `since()`, the four `notes.keys` kinds);
  the `notes-keys` record in `crates/hangar-team-crypto` (`seal_notes_keys`, `open_notes_keys`,
  `team_hint`, `MAX_KEYS` 255, vectors `VECTOR_NOTES_KEYS` and `VECTOR_TEAM_HINT` recomputed by
  `test_vectors.py`).
- **Team server:** a filter on the negotiated version in both directions, compare and set,
  storage (migration `0012_notes_keys.sql`), and `GET /api/v1/projects/{id}/members` for the
  self-hosted server. The interop run showed that without that route an owner's device never
  learned of a removal on a self-hosted server, so no rotation and no new notes key followed.
- **Engine** (`src-tauri/src/team_engine/notes.rs`): fetch after every `welcome` of version 2,
  union, re-seal with a new key after a rotation, compare and set with merge on `conflict` (at
  most three refused writes per connection, `MAX_SET_FAILURES`), turn-on and solo-to-team as
  `Engine::notes_enable`. `NotesKeysView` also carries `fresh` (the epoch the newest key was
  confirmed under), `log_epoch` and `urgent` from the verified log, also on a relay of version 1.
- **Service** (`src-tauri/src/team_service.rs`): the view per team (`notes_keys`, `notes_teams`),
  `notes_enable` answered once the engine has an outcome (at most 20 s), `link_folder` for a
  folder without a running session. `TeamService` implements `project_notes::TeamSide`.
- **Team vaults** (`src-tauri/src/project_notes/team.rs`):
  - The team hint finds the team; "linked" means a link of that team with the repository's root
    commit whose folder resolves to the same main worktree.
  - Keychain cache `team/<team key>` as `t1 <fresh epoch> <stale 0|1> v1 <newest 12 keys>`.
  - **Save rule:** saving (create, write, rename, restore) is refused (`Renewing`) while the
    verified log reports `rotation_urgent()` or knows a newer epoch than the newest key was
    confirmed under. Without a verified log in this run (after a restart) the decision stored
    with the cache holds; on a relay of version 1 the ring cannot be renewed, so saving stays
    refused once the log moved past it. Reading always goes on.
  - States: `locked` with `team` (not a member), `link`, `waiting`, `oldServer`; `unlocked` with
    `renewing`. Commands `shared_notes_team`, `shared_notes_team_enable`,
    `shared_notes_to_team`, `shared_notes_link` (contract in [[notes]]).
  - Solo to team rewrites `vault.json` only after the relay stored the ring; a refusal changes
    no file. Team notes carry the editor's display name in `by`.
- **UI** in the notes panel and the notes window, texts in 12 languages.
- **Tests:** engine tests against an in-memory relay of version 1 and 2; team vault tests with a
  fake team side (states, link, save rule across a restart and on version 1, solo to team, cache
  size); interop `team_notes_against_a_self_hosted_relay` in `src-tauri/tests/relay_interop.rs`
  against a real relay of version 2 (turn on, member reads, removal with a new key, the removed
  member cannot read what followed, a member admitted later reads everything) and a relay
  limited to version 1 (settles on 1, `NotesUnsupported`).

## Old keys after a removal (2026-11-25)
Security finding (medium): `notes::open_note` accepts every key of the ring, and a note is only
authenticated by the shared key (AEAD), not signed. Keys are only ever added and untouched notes
kept their key, so a removed member who can still push to the repository (Git access is a
separate system and is often revoked later) could write a new note, or overwrite one still
under an old key, with a key it held, set `by` and `updated` as it liked, and every member would
open it like any other note. "Send to terminal" makes that a way to put text in front of an
agent.

### Decision
- **Which keys are old.** In a team vault, every key of the ring but the newest. Keys reach a
  team ring in three ways only: the first key when shared notes are turned on, the key on top of
  a solo ring when a solo vault joins the team, and the key a re-seal adds after a rotation
  (phase 2 design, section 4). Epochs rotate only after a member or device was removed
  (`MemberLog::rotation_due`), so every key after the first is either removal-driven or the
  solo-to-team key, and the newest key is never older than the latest removal-driven one. "Not
  the newest" therefore covers every key created before the latest removal-driven rotation, as
  required; it also covers the solo key and keys merged after a lost race, which is stricter,
  never weaker, and those notes move to the newest key at once (below). The ring records no reason
  per key and needs none, so the record format, the relay and older apps stay unchanged. A solo
  vault has one key and no removals: nothing in it is old.
- **Hangar never writes with an old key.** Every write seals with the ring's newest key. A bug
  broke that for rings longer than the keychain cache: the app merged the team's whole ring into
  the cache of its newest 12 keys, which put the team's oldest keys behind the newest one, so
  from the 13th key on new notes were sealed with the team's oldest key. The team's ring now comes
  first and the cache is merged into it.
- **Re-encryption after a removal.** When the ring has a newer key than a note, `shared_notes_status`
  re-encrypts the note under the newest key, plaintext unchanged (title, times, last editor), but
  only if this computer **knew the exact file before**: it wrote it itself, it is a file of a solo
  vault, or a scan met it under the then newest key while this run's verified log knew of no
  removal past that key (`renewing` false). The digests (SHA-256 of the whole file, no plaintext,
  no key) live in the app data folder beside the vault's local trash
  (`notes/shared/<vault id>/seen`, at most 20 000). Re-encrypting whatever lies in the folder
  would turn a note planted with an old key into one that looks like any other; the record is what
  keeps the re-encryption from laundering it.
- **Robust.** One file at a time with `write_atomic`; the digest is checked against the bytes
  read, and the file is read once more right before the write, so a checkout or pull in between
  keeps its version and the note is left for the next status. A run cut short leaves every file
  whole and the next status carries on (resumable, at most 256 MiB per status). Nothing is
  re-encrypted while saving waits for the key renewal, nor a note whose conflict is left to Git.
  Two members who re-encrypt the same note at once produce a Git conflict between equal
  plaintexts, which the existing resolution settles without a copy.
- **Conflicts.** The side Hangar keeps under the note's id keeps its exact bytes; the copy is a
  new encryption. A side under an old key is never that copy: it becomes the side kept under the
  id (and stays marked) and the other side becomes the copy; if both sides are old and differ, the
  conflict is left to Git. The copy holds the other side's text, so it counts as known only where
  a scan would (verified log, not `renewing`), not as the person's own write.
  Equal versions keep the side under the newest key. A `vault.json`
  conflict moves a team note under an old key into the winning vault only if it was known; a
  team note under the source vault's newest key moves too, but counts as known only where a scan
  of that vault would (`project_notes::move_rule`). For a team source, "newest" is the team
  ring's newest key: a vault that was solo keeps its solo ring in the keychain, and that ring's
  newest key is an old one in the team's ring.
- **Restore.** Restoring from the local trash under the note's own id puts the exact bytes back
  (the mark stays). When the id is taken again (a pull brought the same note back), restoring
  means a new id and so a new encryption; for a team note under an old key that this computer
  did not know, that is refused (`[notes_restore_old_key]`, "Not restored: this note was
  written with an old key and the same note is back in the folder. Delete that one first.").
  An allowed restore under a new id counts as known only if the trashed file was known or a scan
  would count it, as for a conflict copy.
- **Marked in the notes.** `list_notes` reports `oldKey: true` for every team note under an old
  key. The list shows a small warning sign ("Old key, origin uncertain") and the open note one
  quiet line ("Written with an old key. Its origin is uncertain."). Saving the note (an edit or a
  rename) is the person's own write under the newest key and clears the mark.
- **Send to terminal** asks first for such a note, as the paste check does: "This note was
  written with an old key, so its origin is uncertain. Check it before you send it." with Cancel
  and "Send anyway". The paste check for lines, hidden characters and keys follows as before.
- **Move to this computer** asks the same way ("... On this computer it loses the mark. Check
  it before you move it.", Cancel and "Move anyway"): a private note carries no mark, so the
  next "Send to" and an agent hand-over with note excerpts would no longer ask. Moving into the
  shared notes asks nothing (newest key, the person's own write).

### Residual risk
- **No signed authorship.** Any current member can still write any note and any `by`; the
  ring's key is shared. Signed authorship (each note signed with the writer's device key and
  checked against the verified log) stays a later phase (phase 3); until then the mark says only
  that the key was old, not who wrote the note.
- **Window before the new key.** Between a removal and the re-seal that adds the new key, the
  newest key is still the one the removed member holds; saving pauses on connected devices
  ("Waiting for an owner or admin to renew the notes key"), but a note planted in that window
  under that key looks normal until the new key lands, and is then marked unless a device had
  seen it before.
- **Window before the log.** A device that has not fetched the log since the removal treats
  files under the newest key as known. A note the removed member pushes in that time and this
  device pulls before its log fetch would be re-encrypted later. The window is the time between
  the removal on the relay and the device's next log fetch while connected.
- **Notes nobody knew.** A note no member's Hangar saw before the removal (a new device, a fresh
  clone, notes from before this version) stays marked until someone edits it. That is honest:
  its origin is not known.
- **Rollback and deletion** by anyone with write access stay possible, as section 7 says.

## Amendment 2026-12-09: a team vault does not go back to solo
`vault.json` is writable by every past member, so a removed member could set a team vault back
to `"mode": "solo"` with the same vault id. A computer that had the vault as solo would then seal
new notes with the old solo key, which that member may hold, and planted notes would lose their
"old key" mark once learned. Decision:
- **A local record.** This computer keeps `<app data>/notes/shared/<vault id>/team` once it has
  opened the vault as a team's (after `open_team` gave the ring, in `open` and `status`), and
  right after `to_team` and `enable_team` wrote the file, never before: a process that ends in
  between leaves a usable solo vault without a record, not an owner locked out of a vault that is
  still solo. If only the record fails after the file changed, the call goes on (the vault is a
  team's), logs it, and the status that follows records it again or fails loudly. In `open` and
  `status` a record that cannot be written is an error, never a silent continue. Vaults that were
  already a team's get the record the next time they open.
- **Solo with a record is locked.** `status` answers `Locked { downgraded }`, `open` (and so every
  list, read and write), the recovery-code unlock and the search refuse (`notes_downgraded`),
  `resolve_vault` leaves such a side to the person. Nothing is written and nothing is learned
  into the seen record. When the team's file is back, a note planted meanwhile is still marked.
- **Not covered.**
  - A computer that never opened the vault as a team's has no record. The owner's second computer
    that holds the solo ring in its keychain does not ask for a code: it opens the rewritten solo
    file and seals with the old solo key (read in `open`, `ring`). A computer without the ring asks
    for the code.
  - Hangar Note opens solo vaults on its own from the keychain ([[0036-team-routes-for-hangar-note]],
    "solo vaults need no Hangar"), outside this record; only team vaults go through Hangar.
  - Checking out a branch from before `to_team` shows the old solo file for a vault this computer
    knows as a team's, so it shows "locked" until the branch moves on. The record has no
    way out in the app; it is removed by hand (`notes/shared/<vault id>/team`).
  - A deliberate return to solo (team stopped, vault kept) is not offered.
  - The record hangs on the vault id. A removed member could write `solo` with the id of another
    solo vault whose ring the owner keeps in the keychain and whose key that member knows. Closing
    it needs a record per project (by root commit and folder), with ways out for a moved folder, a
    new repository and a deliberately new solo vault; that is more state and more lockouts than the
    case warrants, so it stays a residual risk. A `vault.json` conflict with two solo sides and the
    unlock by code do honour the record (`resolve_vault`, `unlock`).

## Evidence
- [[note-gitattributes-measurement]]: `.gitattributes` behaviour and conflict stages on Windows.
- Existing building blocks read in the code on 2026-11-10: `crates/hangar-team-crypto/src/record.rs`
  (`EpochCipher`, `RecordKind`), `crates/hangar-team-crypto/src/epoch.rs` (epoch secrets, history
  link framing), `crates/hangar-team-crypto/src/recovery.rs` (code format),
  `src-tauri/src/team.rs` (`KEPT_EPOCHS`, `StoredKeys`, `LinkedRepo`, keychain service),
  `src-tauri/src/secrets.rs` (`MAX_VALUE_UNITS`), `src-tauri/src/notes.rs` and `src/notesScope.ts`.

> [!note] Phase 2 blocker (resolved by design)
> The Windows credential store holds at most 1280 UTF-16 units per entry
> (`secrets::MAX_VALUE_UNITS`); a key ring entry takes 2 + 82 units per key, so about 15 keys fit.
> Phase 2 caches only the newest 12 keys of a team ring and fetches the rest from the
> `notes-keys` record ("Phase 2 design", section 6).

> [!question] Unverified
> Not yet measured: the `.gitattributes` behaviour on macOS and Linux (Windows is measured), and
> that `git commit -- <paths>` commits only those paths (phase 3). The relay message sizes are
> estimates, not measured.
