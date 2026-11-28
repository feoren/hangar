---
title: "ADR 0025: Private notes shared with Hangar Note (contract notes-shared 1)"
type: decision
status: accepted
superseded_by:
tags: [notes, persistence, concurrency, locking, security, watcher, compatibility]
sources: []
created: 2026-11-26
updated: 2026-11-28
---

# ADR 0025: Private notes shared with Hangar Note (contract notes-shared 1)

## Context
Hangar Note is a separate notes app by the same owner. It reads and writes Hangar's private notes
in place: the folders and formats of [[0004-notes-per-working-folder]] (`notes/<scope>/`,
`folder.json`, `<title>.md`, `.trash/trash.json`) in Hangar's local data folder. Its first plan
had a single writer: Hangar would stop writing notes and leave a handover marker, and until then
Hangar Note would only read. The owner decided on 2026-11-26 that both apps read, change and
delete the same notes **at the same time** instead. Nothing hands over, nothing is migrated.

Two writers on one folder break three things that a single writer never had to care about:
- **Lost index updates.** Each app reads `folder.json`, changes its copy and writes it back. Two
  such cycles at once drop whatever the slower one did not read (a new note, a rename, an order).
- **Lost text.** An editor that saves its text over a file the other app changed meanwhile wipes
  that change without anyone seeing it.
- **Strangers' data.** Index entries, IDs and file names may come from the other app (or a
  damaged file). Hangar must neither follow them out of the folder nor drop fields it does not
  know when it writes an index back, nor rebuild an index it cannot read as an empty one.

## Options
1. **One writer with a handover** (Hangar Note's earlier plan). Simple, but the owner wants both
   apps to stay fully usable. Rejected by the owner.
2. **A local service in one app that the other calls for every change.** One writer again, but
   the other app is useless while the first is not running. Rejected.
3. **Shared folder with a small contract both apps follow** (chosen): an OS lock per scope around
   every index read-modify-write, atomic file replacement, a content version per note, tolerant
   parsing, and a folder watcher for changes made elsewhere.

## Decision: contract "notes-shared 1"

### Shared rules (duties of both apps)
These are the rules each app must follow; neither app can enforce them on the other. Agreed with
Hangar Note's session on 2026-11-26 (its report, not read in its code).

- **Scope lock:** an exclusive `File::try_lock` on `notes/<scope>/.lock`, at most 2 s, held from
  reading `folder.json` or `.trash/trash.json` until writing it back, and around **every note
  write** (re-read the file, compare its version, write atomically). Never a write from a copy
  kept in memory. The lock file is opened without delete sharing on Windows and never trusted:
  not read, not written, refused when it is a link, a folder, not a regular file or has a second
  name.
- **Compare and write:** a save carries the version read; the app re-reads under the scope lock
  and writes only while the file is still at it. This is race-free only while **both** apps hold
  the scope lock for every note write: an app writing a note without it can still change the file
  between the other's compare and rename. Hangar does so; Hangar Note reported it does as well
  since 2026-11-26.
  > [!question] Unverified
  > Hangar Note's side is taken from its report, not checked in its code.
- **Version:** lowercase hex SHA-256 of the file's bytes; an empty file has the hash of the empty
  input (`e3b0c442...b855`). Opaque to the editor.
- **Atomic files:** a temporary file `.<name>.<pid>.<n>.tmp` in the same folder, synced, then a
  rename over the target; on Windows the rename is tried again for at most 1 s while the other app
  holds the target open (Hangar every 25 ms, Hangar Note every 15 ms). Moves (rename, into and out
  of the trash, setting a broken index aside) never replace a file (`MoveFileExW` without
  `MOVEFILE_REPLACE_EXISTING` on Windows, `hard_link` plus `remove_file` on Unix).
- **Listing and watching:** both skip every dotfile and every `*.tmp`; only `.md` files are notes.
- **Entries:** `id` a canonical lowercase UUID; `file` one name, no path, no `..`, no separator,
  no character Windows refuses, no control character, no leading dot, no device name (`CON`,
  `COM1`, ...), at most 255 bytes of UTF-8. An app drops an entry that breaks one rule, so each
  writes only entries that pass all of them. Hangar's titles become stems of at most 80
  characters and 200 bytes; the trash name `<millis>-<file>` shortens the stem to stay within the
  limit.
- **Sizes:** a note at most 1 MiB, an index at most 4 MiB (the same in both apps).
- **Reading the shared folder** (Hangar Note's ADR 0005, security review of 2026-11-27; both apps
  read alike, so they show the same list for the same folder):
  - **Limits:** a scope holds at most 5000 notes and its trash at most 5000 records
    (`MAX_SCOPE_NOTES`), and no index larger than the 4 MiB both apps read back is ever written
    (`index_json`, error `[notes_index_full] `). Files beyond the limit stay on disk untouched
    and are not adopted: a sync looks at the first 20000 entries of the folder listing
    (`MAX_DIR_ENTRIES`), adopts the first by name while there is room, and keeps a byte budget
    (each adopted entry's size estimated, 32 bytes of slack), so a scope with very long names can
    still be made smaller by deleting. Creating a note, renaming one, restoring one and deleting
    into a full trash are refused before anything moves; a new note whose index cannot be written
    takes its empty file away again.
  - **Duplicate entries** (the same ID, or the same file name compared without case) are dropped;
    the first wins. The file of a dropped duplicate ID comes back as a note of its own under its
    `stable_id`.
  - **Titles are cleaned when read**, in `folder.json` and `trash.json`, by the rule for typed
    titles (`validate_title`): invisible characters (`text::without_invisible`: Unicode
    `Default_Ignorable_Code_Point` and category Cf, the direction marks among them; joiners and
    variation selectors stay only inside emoji sequences and Persian or Indic spelling) and outer
    whitespace go; a title then empty, longer than 200 characters or with a control character is
    replaced by the one its file name gives (for the trash without the `<millis>-` prefix), else
    "Note". The entry keeps its ID, so the note keeps its color and sticky place in Hangar Note.
    Only in memory: reading alone never rewrites an index, the next change writes the cleaned
    titles. Each finding is logged once per index file and process, by number, never a title.
- **Broken index:** an index an app cannot use is never rewritten as empty. Hangar Note lists from
  disk and refuses changes; Hangar does the same for JSON it does not understand, and sets a file
  that is not JSON at all aside as `<name>.broken-<millis>` before rebuilding (fine for Hangar Note).
- **Unknown fields** in `folder.json`, its entries, `trash.json` and its items are kept on writing.
- **Adopted files** (no entry yet) get `stable_id`: SHA-256 of `<scope>\n<file name in lowercase>`
  (for the trash `<scope>/.trash`), the first 16 bytes with the UUID version 4 and RFC 4122 variant
  bits set. Test vector, checked by both apps:

  | scope | file | id |
  |---|---|---|
  | `general` | `Idea.md` | `ac27f523-b8fe-4881-8d5d-7d91b6d8f214` |
  | `0123456789abcdef0123456789abcdef` | `Plan (2).md` | `4d02da19-af23-46b3-ae54-9be992402315` |
  | `general/.trash` | `1700000000000-Old idea.md` | `f73a68fe-c535-43ce-871c-cdb806e41527` |

### Hangar's side
Code: `src-tauri/src/notes.rs`, `notes_lock.rs`, `notes_watch.rs`, `persist.rs`
(`write_atomic_retrying`, `rename_no_replace`); frontend `src/noteSaves.ts` (the save
coordinator), `src/NotesPanel.tsx`, `src/notes.ts`.

1. **Scope lock.** Every operation that may write a scope holds an exclusive OS lock on
   `notes/<scope>/.lock` from reading `folder.json` (and `.trash/trash.json`) until it wrote
   them: `std::fs::File::try_lock` (`LockFileEx` over the whole file on Windows, `flock` on Unix),
   tried every 10 ms for at most 2 s. Both apps lock the same file the same way, so they exclude
   each other and each other's threads. On timeout the operation fails with "busy"; it never
   writes without the lock. The lock goes with the handle, also on a crash.
   Hangar takes it in every `open` of a scope, reads included, because opening may sync and save
   (adopted files); the cost is one lock per call. It is Hangar's only lock per scope: each open
   handle locks on its own, so it keeps Hangar's threads apart too, and waiting for a busy scope
   never holds up another. The scope folder is looked at again under the lock (a link swapped in
   is refused). Read-only overviews (`list_note_folders`, the search) take no lock and write
   nothing.
   **The lock file is never trusted:** never read, never written, never truncated. A `.lock` that
   is a link, a folder, not a regular file or a file with more than one name (a hard link) is
   refused before and after opening (`O_NOFOLLOW` on Unix, `FILE_FLAG_OPEN_REPARSE_POINT` plus an
   attribute check on Windows, the link count from the handle), so the lock can neither create
   nor hold a file outside the scope. It is opened without delete sharing on Windows, so nobody
   renames or deletes it while Hangar holds it; after locking, Hangar opens the name again and
   compares volume and file ID with the locked handle, and starts over when the name was replaced
   meanwhile. On Windows the ID is the 128-bit one of `GetFileInformationByHandleEx(FileIdInfo)`
   (unique on ReFS too), falling back to the 64-bit index of `GetFileInformationByHandle` where a
   file system does not answer it; on Unix device and inode.
2. **Atomic files.** Notes and indexes are written to `.<name>.<pid>.<n>.tmp` in the same folder,
   synced, then renamed over the target, never cut in place. Both apps use this temporary name;
   its extension is `.tmp`, so neither lists it as a note, and both leave it out of their
   watchers. On Windows a rename onto a file the other app holds open without sharing delete fails
   with access denied, sharing or lock violation (5, 32, 33): it is tried again every 25 ms for at
   most 1 s, then the save fails and the temporary file is removed. A new note is created with
   `create_new`, and renames and moves use `persist::rename_no_replace` (a change of case only
   renames the file itself); on Unix it moves regular files only, never a link. Temporary files of
   either app older than 10 minutes are left over from a crash and are removed when their scope is
   opened for writing, from the trash only while it is a real folder (never through a link).
3. **Versions and conflicts.** A note's version is the SHA-256 of its bytes, in lowercase hex.
   `read_note` answers `{ content, version }`; `write_note` takes `expected` and answers
   `{ kind: "saved", version }` or `{ kind: "changed", version }`. With `expected`, Hangar compares
   the file's version on disk with it under the scope lock and writes nothing when they differ;
   `version` is then the version on disk, `null` when the note is gone. A text already on disk as
   given counts as saved. Modification time and length were rejected as the version: an edit of
   the same length within the file system's time resolution would pass unnoticed. The check reads
   at most 1 MiB + 1 byte: a file grown larger elsewhere gets a version no read hands out, so the
   save answers `changed` and the next read answers "too large".
   Moving a private note into the shared notes deletes the source only at the version it copied;
   changed elsewhere meanwhile, the source stays, next to the copy.
   `delete_note` takes `expected` too and answers `{ kind: "deleted" }` or `{ kind: "changed" }`;
   the editor uses it when it drops an empty new note on leaving, so a text Hangar Note wrote into
   it meanwhile stays. A delete by the person (it goes to the trash) and a rename carry no version:
   neither loses text.
   **In the window:** a refused save keeps the person's text in the editor and shows one line
   ("This note was changed elsewhere, for example in Hangar Note. Your changes are not saved
   yet.") with "Reload" and "Keep my version". Nothing is saved while the question is open.
   "Keep my version" saves over the version reported; if that changed once more, the question
   comes again. Deleted elsewhere, the choices are "Discard" and "Keep my version" (saved as a new
   note with the same title). Leaving the note, or closing the panel, without an answer keeps the
   person's text as a note of its own ("<title> (my version)") next to the other version, so
   neither is lost. While "Keep my version" is on its way, leaving makes no second copy.
   **Saving lives outside the panel** (`src/noteSaves.ts`, since the third security review):
   a single slot for the whole panel let a failed save of one note be replaced by input in the
   next, so each note (folder and id) has its own slot with its newest unsaved text, the version
   its next write expects and at most one write on its way. Typing puts text into that note's slot
   only; the panel writes after a 500 ms pause. Leaving a note writes it at once and waits for
   that one attempt, at most 1.5 s; what still waits then goes on alone, so switching notes never
   stalls and never drops a save that was on its way when the person left.
   **A failed save** (busy in the other app, a file that could not be written) keeps its text and
   is tried again by its slot after 0.5, 1, 2, 4 and 8 s (six times); a refusal with another code
   is not. A slot whose editor is gone ends, when trying again is over, with the text as a new
   note in the General area; only when that fails too is it given up, and the backend logs that
   with a fixed reason (`busy`, `refused`, `failed`), never with a title, path or content. An
   unanswered conflict of a slot without editor is kept as "<title> (my version)" in its folder.
   Opening such a note again while its copy is on its way shows the person's text with the
   question again; once the copy is made, the slot keeps the version the text was based on, so the
   next write meets the other version as a conflict and never overwrites it unchecked.
   Every note a slot makes (that copy, or the new home "Keep my version" gives a note deleted
   elsewhere) is made once and reused on every later try; if only the General copy succeeds, a
   copy made but never written goes to the trash, so no empty note is left; it is removed only
   at the version of an empty file (`EMPTY_VERSION`), so a copy the other app wrote into stays.
   **Reopening a note whose write is still on its way** shows that text, not the older one on
   disk, with the version that write will give; otherwise the next input would be written over
   it at the new version. **A dropped note** (the person deleted it) reports nothing and starts
   nothing more: a write still on its way finishes silently, so no stale conflict blocks the
   editor. **Moving and exporting** a note read its file on disk: both wait for the save and do
   nothing, with a short hint ("The note is still being saved. Try again in a moment."), while
   its text is not on disk yet; showing it in the file manager only waits.
   **Quitting** gives every note one more attempt and, when it fails, the General copy at once,
   not the long ladder; it waits at most 7 s (one attempt with up to 2 s for the scope lock, then
   making and writing the copy in the General area, each up to 2 s, and a margin). An answer to a
   conflict still on its way is awaited the same way.
4. **Changes made elsewhere.** `notes_watch.rs` watches the notes folder recursively with
   `notify` (already a dependency for the file claims, [[0005-team-collaboration]]), links not
   followed. It reports only foreign changes: temporary files, `.lock`, folders, everything outside
   the scope folders (Hangar Note's writer lock, the shared notes' trash) and every path Hangar
   itself just left as it is are ignored. Hangar's own writes, renames and removals are remembered
   with the file's length and modification time for 10 s (at most 4096 paths), and count as own
   only while the file still looks that way, so a change by the other app right after Hangar's
   own is still reported. Bursts are bundled: the folder must be quiet for 250 ms (at most 1 s
   after the first event), and two signals are at least 500 ms apart. The event handler only adds
   paths to one set of at most 512, beyond which the burst counts as foreign. A flood of events
   thus costs one bounded set and at most two signals a second. The signal
   `notes-changed-outside` carries no payload; the main window reloads the notes list and the open
   note, and forwards a refresh to the detached panel. The open note is reloaded only when no input
   waits for saving, no conflict is open, nothing was typed since the read began and the editor
   shows exactly the text known to be on disk (read or saved last); an open, unsaved editor is
   never replaced, also not after a failed save. Without a watcher (it could not start) the window still
   reads again on focus, as before.
5. **Tolerant parsing.** `folder.json`, its entries, `trash.json` and its items accept unknown
   fields and keep them (`#[serde(flatten)]` into a map) when Hangar writes the index back.
   Fields of a note entry do not move into its trash record and back. An index Hangar cannot use
   is never rewritten:
   - **Not JSON at all** (cut short, garbled): set aside as `folder.json.broken-<millis>` or
     `trash.json.broken-<millis>` and rebuilt from the files, as before; nothing is lost.
   - **JSON of another version or shape, too large, a link or unreadable:** left exactly as it is.
     The scope is listed and read from its files in memory, and every change in it is refused
     ("format Hangar cannot change"); a trash index of that kind is not written, deleted files
     are adopted from the folder instead.

### Security
- **Paths from the other app are untrusted.** An entry's `file` must be one plain `.md` name: no
  folder part, no `..`, no absolute path, no character Windows refuses (`:` would name an NTFS
  stream) and no control character; IDs must be canonical UUIDs. Other entries are dropped and
  their file, if it passes the shared entry rules, is adopted again. Entries already in an index
  keep the looser check of before (a dotfile adopted earlier, a stem above 255 bytes from a long
  title in four-byte characters), so such a note stays listed in Hangar; Hangar Note drops them,
  and renaming the note gives it a name both accept.
- Errors reach the window without a path: an I/O error names the kind of file ("The note file",
  "The notes index"), since a note's file name is its title and the folder names the person; the
  full text stays in the log.
- **No link is followed out of the notes folder.** A scope folder or `.trash` that is a symbolic
  link or junction counts as missing for reading and is refused for writing; entries naming a
  link are dropped; note files are read through `persist::open_regular` (no link at the last
  component, regular files only); existence checks for free names use `symlink_metadata`.
- Size limits stay: notes at most 1 MiB (`read_capped`), indexes at most 4 MiB; a version check
  reads at most 1 MiB + 1 byte. A scope and its trash adopt files only up to 5000 entries and
  the 4 MiB write limit ("Reading the shared folder" above).
- No note content reaches a log line; log lines name the index file and the scope key only.
- **Adopted IDs** follow the shared `stable_id` rule (test vector above), so both apps give an
  adopted file the same ID and an index that cannot be written still lists stable IDs.
- **Security review of 2026-11-28** (four low findings, fixed):
  - **N1, a move before the index check.** A rename or a restore whose index would grow past the
    4 MiB write limit moved the file first and then failed to write `folder.json`, so the note
    was on disk under its new name without an entry (a restore also lost its trash record). Both
    now encode the changed index first (`Folder::encode`), move the file only when it fits, and
    then write exactly those bytes.
  - **N2, the first write into a note just made.** A quick note, the daily review's "Add to
    notes", "Keep my version" for a note deleted elsewhere, the copy of an unanswered conflict and
    the General copy wrote their first text unchecked. Hangar Note (its watcher) or a sync can
    write into a note between its creation and that write, which was then overwritten. The first
    write now expects `EMPTY_VERSION`, later ones the version the last write answered
    (`MadeNote.version` in `src/noteSaves.ts`). A quick note that changed meanwhile meets the typed
    text as a conflict; a note made by the coordinator or the review is left to the other writer
    and the text goes into a new one, at most three (`MAX_FRESH_NOTES`), then the attempt fails
    and the text waits: with its question for "Keep my version", in the General copy for a copy
    nobody answers. Foreign text is never overwritten. Only when the General copy also fails (its
    three new notes changed elsewhere, as for any failed General copy) is the text given up, the
    last step that already existed.
  - **N3, the legacy migration.** `allgemein/` and `.papierkorb/` were checked with `is_dir`, which
    follows links, and merged with `fs::rename`, which replaces a target on Windows; the General
    merge took the scope lock only after moving the files. Now a link on either side is skipped
    and logged (`movable`, links inside a legacy folder stay where they are), every file moves with
    `rename_no_replace` and looks for the next free name when its name was taken meanwhile
    (`move_to_free_name`), and a scope's legacy trash and the General merge run under the scope
    lock, taken before anything moves. A scope whose lock cannot be had is skipped and migrated on
    a later start, as in Hangar Note.
  - **N4, unbounded scope listings.** `list_folders`, `search` and the migration listed every
    entry of the notes root. They use Hangar Note's `scope_keys` now: at most 20000 entries of the
    listing looked at, General first, then the other keys sorted, at most 1000 scopes
    (`MAX_SCOPES`). Cleaning stale temporary files looks at most at 20000 entries.
- **Contract amendment of 2026-11-28** (agreed with Hangar Note, same contract version, rules
  only get stricter):
  - **N5, short temporary names.** The temporary file of an atomic write carries at most the
    first 64 bytes of the target's name, cut at a character boundary
    (`persist::atomic_temp_name`), so `.<name>.<pid>.<n>.tmp` stays at most 101 bytes; before, a
    note whose name was close to 255 bytes could never be saved. The stale file sweep
    (`is_temp_name`) matches old full names and new cut ones alike. Uniqueness comes from
    `<pid>`, `<n>` and `create_new`, never from the name.
  - **N6, device names.** One rule for note file names and exported file names
    (`text::is_reserved_on_windows`): `CON`, `PRN`, `AUX`, `NUL`, `CONIN$`, `CONOUT$`, and `COM`
    or `LPT` with a digit `0` to `9` or a superscript `¹²³`, in any case, with an extension and
    with trailing dots or spaces.
  - **H1, separators in titles.** U+2028 and U+2029 count as control characters
    (`text::is_title_control`): a typed title with one inside is refused, a file name gets `_`,
    and a foreign index title or file name with one falls back as for any control character.

## Consequences
- Supersedes the single writer and the handover marker of Hangar Note's first plan: Hangar writes
  no `.handover.json` and never stops writing notes.
- Both apps carry the shared rules as duties; a change to one of them is a new contract version
  and goes through both sessions.
- The busy, unusable-format, lock-entry and full-index errors carry a stable code
  (`[notes_busy] `, `[notes_index_unusable] `, `[notes_lock_not_regular] `,
  `[notes_index_full] `), so the window shows them in its own words (`src/backendError.ts`);
  every other notes error arrives as English text ([[notes]]). A save coordinator that meets a
  full folder does not try again: its copy goes to the General area.
- Two differences in reading stay on purpose: Hangar parses an index as a whole, so an entry of
  an unknown shape makes the index unusable (left as it is, changes refused) where Hangar Note
  skips that entry; and Hangar keeps the looser name check for entries already in its index
  (Security). Both only make Hangar more careful; neither lets it write what Hangar Note refuses.
- **Hangar Drive is a third writer** (Hangar Note's ADR 0005, addendum of 2026-11-28, contract
  "drive-local 1"): it syncs the notes folder in place, takes the scope lock around every rename
  that changes a scope or its trash, and writes only plain `.md` notes, `folder.json`, `.trash/`
  and `trash.json` in scope folders. `folder.json`, `trash.json` and every `.md` may therefore come
  from another device; Hangar already reads them as untrusted input under the rules above
  (limits, title cleaning, duplicate rule, set-aside of non-JSON indexes, no link followed), and
  the first write into a new note (N2) also covers a sync writing there. `.hangar-drive` at the
  notes root is no scope: `is_folder_key` accepts only `general` or 32 hex digits, so
  `scope_keys` and the watcher (`notes_watch.rs`) skip it. `folder.json.path` reaches only
  `FolderInfo.path` and `SearchHit.path` for display in `notes.rs`; every file access goes through
  `<root>/<key>`.
- Hangar's scope lock is opened like Hangar Note's: on Windows `FILE_SHARE_READ |
  FILE_SHARE_WRITE` without `FILE_SHARE_DELETE` and `FILE_FLAG_OPEN_REPARSE_POINT`, on Unix
  `O_NOFOLLOW | O_NONBLOCK`. Both ask for read and write access, so neither app's open ever meets
  a sharing violation from the other; a sharing violation (from a third program) fails the
  operation at once in both apps.

> [!question] Unverified
> Whether `notify`'s Windows backend reports every rename inside a recursive watch under heavy
> load; the focus reread stays as a fallback either way. macOS and Linux: built and tested on
> Windows only; the lock, link and rename code has a Unix branch that runs in CI. Whether the
> window uses `folder.json.path` for anything beyond display (Hangar Drive addendum) was checked
> in `notes.rs` only, not in every frontend path.

## Evidence
- Tests with real files under `tests/.tmp/` (notes.rs, notes_lock.rs, notes_watch.rs): two stores
  in two threads and two extra processes writing one `folder.json` lose no entry (both fail
  without the lock, checked once by disabling it), a changed note is not overwritten and answers
  its version, a checked delete keeps a written note, unknown fields survive rename, reorder,
  create and delete, an unusable index stays byte for byte, a broken trash index is set aside, a
  rename onto a file held open waits and then succeeds or fails cleanly, linked scope and trash
  folders (junction on Windows) are not followed, stream names are not trusted, the watcher
  signals once per foreign burst and never for Hangar's own write.
- After the security review: a hard-linked `.lock` is refused, a held one cannot be deleted
  (Windows), a grown note answers `changed` then "too large", a move never replaces a file, a busy
  scope holds up no other, adopted files get distinct orders, errors carry no path, stale
  temporary files go, a moved note changed elsewhere keeps its source, every name and ID Hangar
  writes passes Hangar Note's entry rules, `stable_id` matches the test vector, and in the window
  (`src/NotesPanel.test.tsx`) a refused save followed by a signal of a change outside keeps the
  text and is tried again (fails without the fix, checked once).
- After the second review: a linked trash keeps a matching old temporary file in its target, a
  move on Unix refuses a link, a refused save of one note survives typing in the next and reaches
  its note, "Keep my version" for a deleted note makes the new note once, and the last-resort
  copy goes to General before the backend is told, without the text. Each of these tests fails
  without its fix (checked once).
- The save coordinator (`src/noteSaves.test.ts`, fake timers): a save of one note on its way when
  the person types in another is kept and saved; quitting with the note's scope locked for good
  ends within its wait with one attempt and the General copy; an unanswered conflict is copied
  once and the copy reused; only General working leaves no empty copy; two notes failing in turn
  stay apart; a note opened again during its copy meets the other version as a conflict; input typed during a save follows right after it; a deleted note kept as mine is
  made once across tries; a refusal goes to General after one try and is given up without the
  text only when that fails. Disabling the rule behind each makes its test fail (checked once).
- After the fourth review: a note reopened during its write shows that text and the next input
  keeps it (coordinator and window), a dropped note reports nothing after its write, a move and an
  export wait for the save and refuse while the text is not on disk, and the empty copy is removed only
  at the empty version. Each test fails without its fix (checked once).
- Reading rules of Hangar Note's ADR 0005 (2026-11-28, `notes.rs`, `text.rs`), ported with Hangar
  Note's own test cases: `foreign_titles_are_normalized_and_the_note_keeps_its_id`,
  `duplicate_index_entries_are_dropped_and_the_first_wins` (also for trash records),
  `an_index_too_large_to_read_back_is_not_written`,
  `a_full_scope_adopts_no_more_files_and_refuses_new_notes`,
  `adoption_keeps_the_index_below_its_byte_limit`,
  `a_delete_into_a_full_trash_is_refused_and_moves_nothing`,
  `index_findings_are_logged_once_per_file`, `a_typed_title_loses_its_invisible_characters`, and
  in `text.rs` the joiner vectors of Hangar Note's `naming.rs`. The title, duplicate and full-trash
  tests fail without their rule (checked once).
- Security review of 2026-11-28: `a_rename_past_the_index_limit_is_refused_and_moves_nothing`,
  `a_restore_past_the_index_limit_is_refused_and_moves_nothing` (N1);
  `src/noteSaves.test.ts` "notes made for a text" (copy, "Keep my version", General copy, the
  daily review's note, the bound of new notes, the text kept after the bound for "Keep my
  version" and for a copy) and `src/NotesPanel.test.tsx` "writes a note it
  just made only while it is still empty" (N2);
  `migration_never_follows_a_linked_legacy_folder` (junctions on Windows),
  `migration_skips_a_scope_whose_lock_is_held`,
  `a_migration_move_never_replaces_a_file_that_took_its_name` (N3);
  `scope_listings_are_bounded_and_keep_general`, Hangar Note's test unchanged (N4). The N1, N2
  and first two N3 tests fail without their fix (checked once).
- Contract amendment of 2026-11-28, with Hangar Note's vectors:
  `temp_names_carry_at_most_64_bytes_of_the_name`,
  `a_name_close_to_255_bytes_is_written_atomically`,
  `a_note_with_a_name_close_to_255_bytes_saves`,
  `only_exact_temp_names_match_old_and_cut_alike` (N5);
  `device_names_are_reserved_in_every_spelling` and the device cases in `export.rs`,
  `exec_alias.rs`, `hangar_drive.rs`, `arena.rs` (N6);
  `line_and_paragraph_separators_count_as_control_characters`,
  `line_and_paragraph_separators_never_reach_a_title` (H1).
