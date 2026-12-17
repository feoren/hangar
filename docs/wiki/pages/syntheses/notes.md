---
title: Notes (contract)
type: synthesis
tags: [notes, contract]
sources: ["[[notes-and-start-usability]]", "[[note-gitattributes-measurement]]"]
created: 2026-11-07
updated: 2026-12-17
---

# Notes (contract)

Decision and storage: [[0004-notes-per-working-folder]]. Code: `src-tauri/src/notes.rs`.
All commands run in a blocking thread in the backend; errors arrive as readable text (English).

`folder` is always `{ path: string | null }`: the working folder (absolute) or `null` for "General".

| Command | Arguments | Result |
|---|---|---|
| `list_note_folders` | none | `[{ folderKey, path \| null, noteCount, updatedAt \| null }]`; "General" always first, then scopes with notes, most recent first |
| `list_notes` | `folder` | `[{ id, title, updatedAt \| null, order }]`, sorted by `order`; if the scope does not exist: `[]` |
| `read_note` | `folder`, `id` | `{ content, version \| null }`: Markdown and its version (SHA-256 hex of the bytes, opaque; `null` for shared notes) |
| `write_note` | `folder`, `id`, `content` (at most 1 MiB UTF-8), `expected?` (version read) | `{ kind: "saved", version }` or `{ kind: "changed", version \| null }`: with `expected`, Hangar re-reads the file under the scope lock and writes nothing when it changed elsewhere (`null`: deleted there); atomic. Race-free against Hangar Note only while it, too, writes notes under the scope lock, a duty of both apps ([[0025-notes-shared-with-hangar-note]], "Shared rules") |
| `create_note` | `folder`, `title` | `id` (UUID); creates the scope if needed, the new note goes to the end |
| `rename_note` | `folder`, `id`, `title` | `null`; the file is renamed along with it, `id` stays |
| `delete_note` | `folder`, `id`, `expected?` | `{ kind: "deleted" }` or `{ kind: "changed" }` (with `expected`, a note written elsewhere stays); the file moves to `.trash/`, ID and title are kept in `.trash/trash.json` |
| `reorder_notes` | `folder`, `ids: string[]` | `null`; the given IDs move to the front in that order, the rest follow |
| `reveal_notes_folder` | `folder` | `null`; opens the folder in the file manager (creates it) |
| `search_notes` | `query` | `[{ folderKey, path \| null, id, title, excerpt, updatedAt \| null }]`; all scopes, case-insensitive substring in title or content (no regex); title hits first, then newest; at most 50 |
| `list_trash` | `folder` | `[{ id, title, deletedAt \| null }]`, most recently deleted first; `[]` without a trash |
| `restore_note` | `folder`, `id` (from `list_trash`) | `id` of the restored note (the old one unless taken again); goes to the end of the list, file name follows the title |
| `export_note` | `folder`, `id` | `string \| null`: path written, `null` if the save dialog was cancelled; the backend opens the dialog (`.md`, name from the title) |
| `reveal_note` | `folder`, `id` | `null`; selects the file in Explorer (`explorer.exe /select,"<path>"`) or Finder (`open -R`); Linux opens the folder |

- Stored folder names: `general` for the General area and `.trash` for the trash. Older installs
  used `allgemein` and `.papierkorb`; the backend renames them once on startup.
- `updatedAt`: Unix time in ms (modification time of the file).
- Title: not empty after trimming, at most 200 characters, no control characters (no line break).
  The file name is derived from it and may differ; the frontend always shows `title`.
- Errors: invalid title, invalid ID (not a UUID), "note not found", path not absolute,
  too large, not UTF-8, I/O error. Error texts never contain note content. Coded, shown in the
  window's own words: `[notes_busy] ` (scope lock held elsewhere for 2 s), `[notes_index_unusable] `
  (index of another format, read only), `[notes_lock_not_regular] ` ([[0025-notes-shared-with-hangar-note]]).
- Concurrent calls are safe: every call on a scope holds the scope lock `notes/<scope>/.lock`,
  which also keeps Hangar Note out while both follow the shared rules of
  [[0025-notes-shared-with-hangar-note]] (lock around every index and note write, lowercase hex
  SHA-256 versions, `.<name>.<pid>.<n>.tmp` temporary files, moves that never replace a file,
  entry names and IDs both accept, 1 MiB per note and 4 MiB per index, the `stable_id` test
  vector). A busy scope answers `[notes_busy] ` after 2 s; the window tries such a save again on
  its own. The frontend should still debounce writes (e.g. 500 ms after the last keystroke and on
  tab switch).
- I/O errors reach the window without a path ("The note file cannot be read or written: ...").
- Files edited externally: `read_note` always reads the file; newly added `.md` files
  show up on the next `list_notes` with an ID derived from scope and file name; changes made
  outside Hangar arrive as the signal `notes-changed-outside` (no payload).
- Search: `query` is trimmed; empty finds nothing; more than 200 characters or a control character
  is an error ("Invalid search"). Files above 1 MiB or not UTF-8 are skipped, at most 5000 files
  are read per search. Read only: no scope is synced or rewritten. `excerpt`: up to 160
  characters around the first hit in the content, whitespace collapsed, `…` at a cut; the start
  of the content when only the title matches.
- Trash: `.trash/trash.json` (`{ version: 1, items: [{ id, title, file, deletedAt }] }`) records
  each deletion. `.md` files in `.trash/` without a record (deleted before 0.3.0) are adopted on
  `list_trash` with a new ID, title from the file name without the `<millis>-` prefix, and that
  prefix as `deletedAt`. Nothing is ever deleted for good. A record whose `file` is not a plain
  `.md` name inside `.trash/`, or whose ID or title is invalid, is ignored (its file, if there, is
  adopted again), so an edited `trash.json` cannot move a foreign file into the notes.

## Detached side panel window
Decision: [[0007-detachable-side-panel]]. Code: `src-tauri/src/panel_window.rs`. Since 0.6.0 the
whole right panel (Notes, Changes, Files) detaches, not only the notes; the notes-only window
(label `notes`, `open_notes_window`, `set_notes_on_top`, `notes_to_main`) is gone. The backend
creates the window; the frontend cannot create webviews.

| Command | Window | Arguments | Result |
|---|---|---|---|
| `open_panel_window` | main | `alwaysOnTop: boolean`, `bounds: { x, y, width, height } \| null` (logical pixels) | `null`; creates the window with label `panel`, URL `index.html?window=panel`, title "Hangar", at least 320 x 360; size from `bounds` (460 x 680 without, or when not finite, not positive or over 16384), position from `bounds` only while a point 80 x 16 px into its title bar lies on a monitor, otherwise the system places it; if it exists, only unminimizes, shows and focuses it |
| `set_panel_on_top` | panel | `onTop: boolean` | `null`; keeps the calling window on top or not; any window other than `panel` fails |
| `panel_to_main` | panel | `message: PanelMessage` | `null`; delivers the validated message as event `panel-message` to the window `main` only; `showMain` and `showSession` first bring the main window to the front |

```ts
type PanelMessage =
  | { kind: "sendToTerminal"; text: string; sessionId?: number | null } // main pastes it (bracketed paste)
  | { kind: "notesChanged"; folderKey: string }                          // main reloads that scope
  | { kind: "showMain" }                                                 // main to the front
  | { kind: "showSession"; sessionId: number }                           // main activates that session (unknown ids: nothing)
  | { kind: "ready" }                                                    // the panel listens: main sends its context
  | { kind: "noteOpen"; open: boolean }                                  // a terminal capture goes into the open note (ADR 0027)
  | { kind: "fileChosen"; sessionId: number; path: string };             // what a snippet's {{file}} means for that session
```

- Validation: unknown kinds or extra fields are rejected when the arguments are read.
  `sendToTerminal.text`: not empty, at most 1 MiB, no control characters except tab, CR and LF
  (an ESC could end bracketed paste early). `folderKey`: `general` or 32 hex digits.
  `sessionId`: an unsigned integer. `fileChosen`: only for the session handed to the panel, its
  path relative to the working folder, not empty, at most 32 KiB, no control characters. `panel_to_main` called from any window other than `panel`
  fails ("Only the panel window may send panel messages").
- `open_file_viewer` accepts the windows `main` and `panel` (both show the Files tab); every
  other window gets "Only the main window or the side panel may open a file viewer".
- The frontend opens the panel view when the URL has `?window=panel`.

Capabilities:

- Main window (`capabilities/default.json`): `allow-open-panel-window`,
  `core:window:allow-set-focus`; no `core:webview:allow-create-webview-window` (a contract test
  keeps it out).
- `panel` window (`capabilities/panel.json`, `windows: ["panel"]`): the note commands above,
  `allow-git-diff`, `allow-git-log`, `allow-git-commit-diff`, `allow-list-session-folder`,
  `allow-open-file-viewer`, `allow-panel-to-main`, `allow-set-panel-on-top`,
  `core:event:allow-listen` and `core:event:allow-unlisten` (listening only, never `allow-emit`
  or `allow-emit-to`), `allow-close-panel-window` and `allow-destroy-panel-window` (the close
  handler ends the window once input is saved; both act on the calling window only), no
  `core:window:*` permission at all (those commands take any window's label),
  `clipboard-manager:allow-write-text` (copy;
  `navigator.clipboard` fails in WebView2). No session commands; text reaches a session only as
  a validated paste through the main window (`panel_to_main`). No
  claims, gate or team commands (the main window pushes what the tabs show), no profiles,
  updates or session export. A contract test (`src-tauri/tests/contract.rs`) pins the exact list.
- Why the panel window may not emit: Tauri events carry no sender. `Event<T>` in
  `@tauri-apps/api` has only `event`, `id` and `payload`, and `tauri::Event` in Rust (2.12.5) only
  an id and the payload. The main window therefore cannot tell a `tray-quit` from the backend from
  one emitted by another webview; the narrowed capability is the protection. The main window
  should still only act on `tray-quit` and on `panel-message`, whose payload the backend has
  checked.

## Notes UI (frontend, as built)
- `src/NotesPanel.tsx` serves both the right panel and the detached window. List per scope
  (`src/notesScope.ts`), search, trash, one note in the CodeMirror editor (`src/markdownEditor.ts`,
  checkbox widget on `TaskMarker` nodes) or the preview (`src/markdownPreview.ts`, task boxes with
  `data-line`). Text logic in `src/noteText.ts` (progress, toggling, excerpt, word count, captured
  output). Writes are debounced 500 ms and flushed on leaving a note and on quit (`flushNotes`).
- Detached window (`src/PanelWindow.tsx`, `src/panelBridge.ts`): the main window stays the single
  source of truth. It pushes the panel context as event `panel-context` with
  `emitTo("panel", …)`: active session id and folder, its attention state (a change reads the
  changes again), every session's id, title and whether it runs (names in the claims texts,
  "Send to" targets), the claims snapshot, and the team activities trimmed to peers, teammates'
  overlaps and session repositories. An unchanged context (same JSON) is not sent again; the
  `ready` message forces a send. Commands go as event `panel-command` (`quickNote`, `capture`,
  `refresh`, `flush`, `show` with a tab). The panel window checks every payload
  (`parsePanelContext` refuses the whole context if one part is malformed, `parsePanelCommand`)
  and only listens; it answers through `panel_to_main`: `sendToTerminal` (then `showMain`),
  `showSession` from a claims warning, `ready` once its context listener is attached, and
  `notesChanged` after a change, which the main window also takes as the reply to `flush` on
  quit (it waits at most the usual quit timeout). The main window checks every `panel-message`
  again (`parsePanelMessage`) before it acts.
- `hangar.panelWindow` in localStorage (`{ detached, onTop, tab, bounds }`, per machine) is
  shared by both windows; the panel follows settings and theme through the `storage` event. The
  old `hangar.notesWindow` is read once when the new key is missing and removed on the next
  write, as is the old `hangar.notesContext`.
- Sending text from the app (a note's "Send to", a snippet) goes through `src/appPaste.ts`.
  xterm wraps a paste in bracketed paste markers only while the program has DECSET 2004 on
  (`term.modes.bracketedPasteMode`); otherwise every line break becomes CR and each line but the
  last runs at once. In that case, and when the text holds bidi or zero-width characters
  (`hasInvisible`, line breaks, tabs and emoji joiners ignored), the main window shows an inline
  question with Cancel (focused, also Escape) and "Send anyway"; nothing is written before the
  answer, and nothing at all if the session closes meanwhile. Since the security audit of
  2026-11-15, Ctrl+V and Shift+Insert ask the same question (`src/clipboardPaste.ts`): a web page
  can put a hidden line break and a command into the clipboard (pastejacking), and without
  bracketed paste that line runs as it arrives. Windows Terminal warns before a multi-line paste
  too. The setting "Warn before pasting several lines" (`warnMultilinePaste`, on by default)
  turns the question off for the clipboard; text without anything to warn about still pastes
  synchronously. After a yes, the warning is computed again with the current mode
  (`askBeforePaste`): a program that turned bracketed paste off while the question was open gets
  a second question with the new warning, and the text is dropped if the mode changes again.
  Residual risk: the mode is xterm's view (`term.modes.bracketedPasteMode`), set when xterm
  parses the program's DECSET 2004 output. A program that turns the mode off in output still in
  flight (written by the PTY, not yet parsed by xterm) can receive the paste unbracketed; no
  terminal can close that gap, because the program can change the mode at any time after the
  paste was sent. The editor marks invisible characters with CodeMirror's
  `highlightSpecialChars`, extended by the bidi embeddings, U+2068 and U+2060 to U+2064.
- While detached, the main window shows no right panel (the terminal gets the space); the
  sidebar buttons, the menu entries and the shortcuts for notes, changes and files bring the
  panel window to the front on that tab. The panel window toggles "Always on top" through
  `set_panel_on_top`, for itself only, and remembers its place on move and resize (`screenX`,
  `screenY`, `innerWidth`, `innerHeight`, already logical pixels, 400 ms after the last change).
  Closing the panel window (its own close button or "Back into the main window") runs its
  `onCloseRequested` handler: `@tauri-apps/api` 2.12 awaits it and then calls `destroy()`, so
  pending input is saved first and `detached` turns false; the main window sees that through
  the `storage` event and opens the docked panel on the window's last tab. On quit the `flush`
  command keeps `detached`, and the next start opens the window again. If the window vanished
  without a word, the main window finds out on focus (`Window.getByLabel`), and on quit it does
  not wait for a window that is gone.

## Shared notes (ADR 0006, phases 1 and 2)
Decision: [[0006-encrypted-project-notes]]. Code: `src-tauri/src/project_notes.rs` (app),
`crates/hangar-team-crypto/src/notes.rs` (formats), `src/sharedNotes.ts` and
`src/SharedNotesDialog.tsx` (window).

`folder` gains `shared?: boolean`. With `shared: true` the note commands above work on the shared
notes of the repository that contains `path`, in its main worktree's `.hangar/notes/`:
`list_notes` (sorted by last change, `order` 0), `read_note`, `write_note` (writes only when the
text changed), `create_note`, `rename_note`, `delete_note` (the encrypted file moves to
`notes/shared/<vault id>/.trash/` in the app data folder), `list_trash`, `restore_note` (a new id
and a new encryption if the old id is taken), `export_note` (writes the decrypted Markdown where
the person chooses). `reorder_notes` is a no-op; `reveal_note` and `reveal_notes_folder` fail
("Shared notes are encrypted and have no readable file to show"). `search_notes` also searches
the shared notes of every project unlocked in this run, decrypted in memory; such hits carry
`shared: true` and the main worktree as `path`.

| Command | Arguments | Result |
|---|---|---|
| `shared_notes_status` | `folder`, `label`, `untitled` | `SharedStatus` (below); resolves conflicted note files first and stages exactly those files; one call at a time, and `off` without running git when `.hangar/notes` is missing |
| `shared_notes_prepare` | `folder` | `string`: the notes recovery code, shown once; kept in memory until `enable`, `cancel` or 15 minutes, and a second call before that returns the same code |
| `shared_notes_save_code` | `folder`, `heading` | `{ outcome: "saved", path } \| { outcome: "cancelled" \| "insideRepository" }`; the dialog starts in Documents (else Desktop); a place inside the repository or any Git work tree is refused and nothing is written |
| `shared_notes_copy_code` | `folder` | `null`; copies the prepared code marked as secret, clears the clipboard after 60 s if it still holds the code |
| `shared_notes_cancel` | `folder` | `null`; drops the prepared code (the dialog closed) |
| `shared_notes_enable` | `folder`, `label`, `untitled` | `SharedStatus`; stores the key ring in the keychain, writes `.gitattributes`, `README.md`, `vault.json`; stages nothing |
| `shared_notes_unlock` | `folder`, `code`, `label`, `untitled` | `{ outcome: "unlocked", status } \| { outcome: "wrongCode" \| "typo" \| "teamCode" }` |
| `move_note` | `from`, `id`, `to` | `string`: the new id; created in `to`, the source goes to its trash |
| `shared_notes_team` | `folder` | `TeamNotes \| null`: the team of a team vault (by its hint), else the team that links this clone |
| `shared_notes_team_enable` | `folder`, `label`, `untitled` | `SharedStatus`; owner or admin of the linked team on a relay of version 2: the relay stores the team's ring first (at most 20 s), then the files are written; no code |
| `shared_notes_to_team` | `folder`, `label`, `untitled` | `SharedStatus`; an unlocked solo vault joins the linked team: `vault.json` becomes a team vault without `codeSlot` only after the relay stored the ring |
| `shared_notes_link` | `folder`, `label`, `untitled` | `SharedStatus`; links the main worktree of a team vault to the team its hint names, also without a running session there |

```ts
type SharedStatus =
  | { state: "unavailable" }                       // no Git repository: no Shared group
  | { state: "off" }                               // setup line with "Turn on"
  | { state: "locked"; reason: "needsCode" | "team" | "damaged" | "link" | "waiting" | "oldServer" }
                                                   // "Enter code" only for needsCode, "Link" only for link
  | { state: "newerFormat" }                       // no action
  | { state: "unlocked"; uncommitted: number; ignored: boolean; unreadable: number;
      resolved: { title: string; copy: string | null }[]; renewing: boolean; team: boolean };

type TeamNotes = { project: string; manager: boolean; speaks: boolean | null;
                   linked: boolean; exists: boolean | null };
```

- `label`: the window's word for "other version" (at most 40 characters, no control characters,
  no `(`, `)` or `,`); a conflict copy is titled `Title (label, Name)`, in solo mode
  `Title (label)`. `untitled`: the window's title for a note whose own title the app would
  refuse (the last one sent is used by every later call).
- Conflicts: `UU`, `AA`, `UD` and `DU` on `<uuid>.note` are resolved when both present sides open:
  the later `updated` keeps the id (ours on a tie), the other becomes a new note; a deleted side
  loses; equal versions need no copy. Hangar runs `git add -- <paths>` for exactly these files and
  never commits. Stages are read as the XY code promises; a stage that cannot be read whole
  leaves the conflict. `DD` is cleared with `git rm --cached`. A `vault.json` conflict is resolved
  only when both sides are of this format and both key rings are on this computer (the id that
  sorts first stays); otherwise it stays for the person.
- `uncommitted`: entries of `git status --porcelain=v1 -- .hangar/notes`; `ignored`:
  `git check-ignore` of `vault.json`; `unreadable`: note files that do not open here.
- The notes window has the same commands (`capabilities/notes.json`).

UI: where the shown project (the opened one, else the active session's) can have shared notes, a
segmented switch **Private | Shared** with counts sits above the list (`src/notesSide.ts`, choice in
`localStorage` `hangar.notesSide`). Private lists the notes on this computer with the scope chips;
Shared lists the project's shared notes and shows one line per state with at most one action;
quiet hints below say what is not committed, ignored or unreadable. Search lists the hits of the
chosen side. The toolbar "+" and the quick note create on the chosen side (on a locked or off
Shared side they go to the private notes); captured terminal output always goes to the private
notes. Without the switch (no project, no Git repository) search shows shared hits with a lock
icon. A note's
More menu offers "Move to shared notes" or "Move to this computer". Setup is one dialog: the code,
Copy, Save as file, "I saved the code", and "Turn on" only after that box is ticked.

Team vaults (phase 2, code in `src-tauri/src/project_notes/team.rs`): the key ring comes from the
team ([[0006-encrypted-project-notes]], "Phase 2 design" and "Phase 2 as built"). `waiting`
means the clone is linked but this computer has no key yet, `oldServer` a team server of
protocol version 1. While `renewing` is true every save, create, rename and restore answers
"Waiting for an owner or admin to renew the notes key; saving is paused"; reading goes on.

Old keys ([[0006-encrypted-project-notes]], "Old keys after a removal"): `list_notes` items of a
team vault carry `oldKey: true` when the note is sealed with another key than the ring's newest
(left out when false, never set for private or solo notes). `shared_notes_status` re-encrypts,
under the newest key, every note under an old key whose exact file this computer knew (record
`notes/shared/<vault id>/seen` in the app data folder), one file at a time, never while
`renewing` and never a note whose conflict is left to Git; `uncommitted` counts those files. A
conflict side under an old key is kept under the note's id and never re-encrypted as the copy;
both sides old and different stay for Git. `restore_note` refuses a team note under an old key
that this computer did not know when its id is taken again (`[notes_restore_old_key]`), since a
new id means a new encryption. The window marks such notes in the list (warning sign,
"Old key, origin uncertain"), shows one line in the open note and asks before "Send to"
(Cancel, "Send anyway") and before "Move to this computer" (Cancel, "Move anyway").
