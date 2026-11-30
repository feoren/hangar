---
title: "ADR 0037: Notes panel as a companion of Hangar Note"
type: decision
status: accepted
superseded_by:
tags: [hangar-note, notes, ui, settings, accessibility, cli]
sources: []
created: 2026-11-30
updated: 2026-11-30
---

# ADR 0037: Notes panel as a companion of Hangar Note

## Context
Hangar's notes panel (`src/NotesPanel.tsx`) is a full notes app of its own: list, search, scopes,
editor, preview, send to a session, shared vaults ([[0004-notes-per-working-folder]],
[[0006-encrypted-project-notes]]). Since [[0025-notes-shared-with-hangar-note]] Hangar Note reads
and writes the same private notes, since [[0026-hangar-note-channel]] Hangar finds and starts it,
and since [[0027-routing-notes-to-hangar-note]] the terminal capture and the daily review go to
it. Opening a note there still takes three steps today (open the note in Hangar, "More", "Open in
Hangar Note"), and the panel looks like Hangar (blue accent), not like the app that owns the notes.

The owner asked for a panel that, while Hangar Note is installed, opens notes there directly and
looks like Hangar Note. Decided with the owner on 2026-11-30:
1. With Hangar Note installed, one click on a note opens it in Hangar Note; "Edit in Hangar"
   stays as a secondary path in the menu.
2. A slim list in Hangar Note's look (title, preview, date), with search, "This project" and
   "New note" on top; "New note" creates the note in Hangar Note.
3. Hangar keeps send to session, drag into the terminal and the quick capture (the capture
   already routes to Hangar Note, ADR 0027).
4. A setting "Open notes in: Hangar Note (default while installed) / Hangar", and "Hide notes
   panel", both offered only while Hangar Note is installed. Without Hangar Note everything stays
   as today (rule: only offer what works). Later the same day the owner added the drag onto a
   terminal for that case too (see Open questions 3).
5. Shared and team notes open in Hangar until Hangar Note opens them, then in Hangar Note too; the
   list shows no special case for them.

Hangar Note's answers (its repository, read only, 2026-11-30):
- Its command line: `open --note <id> [--folder <p>]` brings Hangar Note forward with the note
  open and the focus in its text. `new [--folder <p>]` creates an empty note (General, or the
  private notes of that project) and opens it; `--folder` is being added on its side now.
  Shared notes: `open --shared --folder <p> --note <id>` with the vault note's UUID; a locked vault
  shows Hangar Note's unlock line. There is no team flag.
- Its design values: tokens in its `src/styles.css` (`:root` dark from line 17,
  `:root[data-theme="light"]` from line 89, `--row-inset`, `--row-gap`, `--row-radius` at lines
  67 to 69), list rows `.note-row*` (around lines 2339 to 2500 at the time of reading), row markup
  in `src/NoteParts.tsx` (`NoteRowItem`, `ListTop`, `SearchField`), `src/HangarLayout.tsx`.
  Hangar's tokens are the origin of Hangar Note's.

Code references below are as of commit `47f741c`; `src/NotesPanel.tsx` is being changed in another
worktree at the same time, so line numbers there may move.

What exists in Hangar today (verified in code):
- `hangar_note::Launch` has `Open { folder, note }`, `Quick { folder }`, `Capture { folder, source }`;
  `hangar_note::command` builds the argv; `open_launch` refuses shared folders
  (`src-tauri/src/hangar_note.rs:242`, `:304`, `:345`).
- `hangar_note_status` answers a `bool`; `hangar_note_open` checks the notes window, the scope and
  the focus (`src-tauri/src/commands.rs:5506`, `:5516`).
- The panel asks `api.hangarNoteStatus` on mount and focus (`noteApp` state) and offers
  `hangarNote.open` in the note's "More" menu and in the list's "More" menu.
- Rows are `<button class="note-row">` with title, excerpt (two lines), meta (project, time);
  arrow keys move between rows (`onRowKey`). Rows have **no** context menu and **no** drag today:
  there is no `dataTransfer`, `onContextMenu` or drag code in `src/NotesPanel.tsx`. The only drag
  into a terminal is the Files tab's pointer drag (`PathDrag` in `src/FilesPanel.tsx`, handled by
  `dragPath` in `src/App.tsx`), because Tauri's own file drop owns the webview's drag events.
- The right panel's tabs are `notes | changes | files` (`src/SidePanel.tsx`, `SideTab` in
  `src/layout.ts`, default `notes`).
- Display settings live in localStorage under `hangar.settings` (`src/settings.ts`), parsed with a
  fallback per key (as `notePlace`).

## Options
1. **Keep the panel as it is, with a faster menu entry.** Least work, but the person still edits
   the same note in two different editors, and the panel keeps looking like a second notes app.
2. **Embed Hangar Note's list or editor** (shared component, or Hangar Note's window as a child).
   One look for free, but it couples two release cycles and two webviews, and an embedded foreign
   window cannot follow Hangar's focus, keyboard and panel rules.
3. **A companion list** (chosen): Hangar keeps its own list and the Hangar only actions (send,
   drag, capture), draws it with Hangar Note's tokens and row shape, and hands opening and
   creating to Hangar Note's command line. Each app stays the owner of its own code; the contract
   between them is the argv Hangar Note already documents.

## Decision

### Modes
The panel computes one explicit mode, never loose flags (`src/notesMode.ts`, new, pure):

```ts
type NotesMode =
  | { kind: "own" }                                  // Hangar Note not installed: today's panel
  | { kind: "companion"; openIn: "hangarNote" | "hangar"; caps: NoteAppCaps }
  | { kind: "hidden"; openIn: "hangarNote" | "hangar"; caps: NoteAppCaps }; // "Hide notes panel" on
interface NoteAppCaps { newFolder: boolean; openShared: boolean }
```

- `own` whenever `hangar_note_status` says not installed, whatever the stored settings say.
- `companion` while installed: the Hangar Note look in every case; the click target follows
  `openIn`.
- `hidden` while installed and the setting is on. When the panel is shown on demand (see "Hiding
  the notes panel") it renders exactly as `companion` with the same `openIn`.
- One pure function `notesMode(status, settings)` computes it, and one pure function
  `sideTabs(mode, onDemand)` gives the right panel's tab list; both in `src/notesMode.ts`.
- Where it is computed: `App.tsx` (from `useHangarNoteInstalled`, which then answers the
  status object) and `PanelWindow.tsx` for the detached window; both pass the mode to
  `NotesPanel` and `SidePanel` as a prop. The panel's own status effect
  (`src/NotesPanel.tsx:400` to `:419`) is removed, so one status call per window decides.
- The mode is computed again on every status answer (mount, window focus), so an uninstall or a
  new install changes the panel at the next focus. Until the first answer the status is unknown:
  the panel keeps today's look (`own`) and the tab list follows the stored `notesPanelHidden`, so a
  person who hid the tab never sees it flash at start; an answer "not installed" brings it back.

### Flow per action (mode `companion`, `openIn: "hangarNote"`)

| Action | What happens | What the person sees |
| --- | --- | --- |
| Click on a row, Enter or Space | Pending text of that note is saved first (`saveNow`, as the existing menu entry does); then `hangar_note_open` with the note's folder and ID. A shared note goes the same way only while `caps.openShared`; otherwise it opens in Hangar's editor as today. | Hangar Note comes forward with the note open. The row shows a quiet "Opening in Hangar Note" state (see "Start states") until Hangar's window loses the focus. |
| "New note" (the filled `+` on top) | Private side: `hangar_note_new` with the folder a new note gets today (`privateTarget`, from `newNoteFolder(scope, sessionFolder)` in `src/notesScope.ts`: the session folder for "This project" and "All", General without a session or on General, the chosen project on its chip). Shared side: a new shared note in Hangar's editor, as today (`new` has no `--shared`). Without `caps.newFolder` the backend starts `quick` instead (see Backend); the frontend makes the same call. | Hangar Note comes forward with an empty note, focus in its text. |
| Ctrl+Shift+N (`quickNote` in `src/App.tsx`) | `hangar_note_new` from the main window with the active session's folder (`sessionFolder ?? GENERAL_FOLDER`, as the capture does), also while the panel is closed or detached; the panel is not opened and the "pressed again inside the notes closes them" rule does not apply, since the focus moves to Hangar Note. On the Shared side of an open, focused panel it creates a shared note in Hangar's editor, as the `+` does. | As for "New note". |
| Search | Unchanged: Hangar's own search over the same notes ([[0026-hangar-note-channel]]: the search stays with Hangar); a hit is a row like any other, so a click opens it in Hangar Note. Escape clears, then leaves the panel, as today. | The list filters while typing; "No notes match" with the query when empty. |
| "This project" and the other scope chips | Unchanged logic (`scopeChips`), restyled; "This project" stays first and shows only with a session folder. | The list of that scope. |
| Send to session | Row menu: "Send to {session}" (the active one) and "Send to another session" (the existing send picker, `notes.sendPick`). Pending text of an open note is saved first (`saveNow`); then the text is read with `api.readNote(folder, id)` (`read_note`), cleaned by `sendableText` and pasted through `onSend`, the same path as the editor's Send button: bracketed paste, never Enter. A shared note with the old-key mark (`oldKeys`) is not sent from the list: the entry opens it in Hangar's editor (`openNote(note, true)`) and asks the existing question there (`oldKeyQuestion`, `askingSend`), because that question is bound to the open note today. | The target session shows; the screen reader hears `notes.sent`. |
| Drag a row onto a terminal | **New** (no drag exists today), in every mode, `own` included (owner, 2026-11-30): a pointer drag modeled on the Files tab's `PathDrag` (`move`, `drop`, `cancel`), a 4 px threshold so a click stays a click, the pane under the pointer lit by the existing `dropTarget`. On drop the note's text goes to that session exactly as "Send to". Shared notes with the old-key mark do not drag (the question needs the note view). Escape cancels. | The pane lights up while hovered; on drop the text is pasted without Enter. |
| Row menu (right click, Context Menu key, Shift+F10, or the row's "More" button) | Items: "Open in Hangar Note" (first), "Edit in Hangar", separator, "Send to {session}", "Send to another session" (opens the existing send picker), "Copy as Markdown". No "Delete" (owner, 2026-11-30): deleting stays in the open note in Hangar's editor. Today copy works only on the open note (`textRef` in `src/NotesPanel.tsx`); it gets a note parameter and reads the text with `api.readNote` as "Send to" does. Built with the panel's existing `PopupMenu` (a new `menu.kind` `"row"` holding the row's note key) and its keyboard rules; right click as on the Files tab's rows (`onContextMenu`, `src/FilesPanel.tsx:1142`). | A menu at the row; focus returns to the row on close. |
| "Edit in Hangar" (menu) or Shift+Enter on a row | Today's `openNote(note, true)`: Hangar's editor with preview, send button and footer, in the Hangar Note look. | The note in the panel; "Back" returns to the list. |
| Quick capture (selection to note) | Unchanged, routed by [[0027-routing-notes-to-hangar-note]]. | As today. |

With `openIn: "hangar"` the click, Enter and Space open Hangar's editor as today; the row menu
then offers "Edit in Hangar" first and "Open in Hangar Note" second, and "New note" creates the
note in Hangar. Everything else, the look included, is the same.

The toolbar keeps the list's "More" button at its end (`notes.more`: "Open folder", "Open in
Hangar Note"); the Shared side switch and all scope chips stay, restyled.

Mode `own`: today's panel plus the drag onto a terminal (owner, 2026-11-30: the drag is a Hangar
feature and works without Hangar Note); no row menu, no Hangar Note look, no setting. The row
menu is built for `companion` only.

### Start states (what the person sees when it goes wrong)
- **Hangar Note not running.** Nothing to do: the command line starts it, and its single
  instance plugin hands a second start to the running app ([[0026-hangar-note-channel]]). A cold
  start takes longer, so the row's "Opening" state stays until Hangar's window loses the focus or
  8 s pass. After 8 s without a focus change the panel shows a quiet line under the toolbar
  (`role="status"`): "Hangar Note has not opened yet." with "Edit in Hangar" as its action.
  Whether a started Hangar Note always takes the foreground on Windows, macOS and Linux is
  [UNVERIFIED]; the fallback line exists for exactly that case.
- **Gone after detection** (uninstalled between the last status and the click). `start` reads
  `install.json` again and answers `hangar_note_missing`. The panel then asks the status again,
  falls back to mode `own`, opens the note in Hangar's editor right away and says so in a
  `role="status"` line: "Hangar Note is no longer installed, so the note opens here."
- **Start failing** (`hangar_note_start`, also for a program now in a sync root, ADR 0026
  addendum). A `role="alert"` line with the existing `hangarNote.start` text and two buttons,
  "Try again" and "Edit in Hangar". Nothing opens on its own: the person may want to retry.
- **Cannot be opened** (`hangar_note_invalid`: a folder that is gone, not local, a share or a
  device path, a note ID Hangar Note cannot take). The note opens in Hangar's editor right away and
  a `role="status"` line shows the existing `hangarNote.invalid` text.
- **Not focused / wrong window** (`HangarNoteError::NotFocused`, `WrongWindow`; their messages
  carry no `[code]`): shown through `setError(errorText(e))`, as the "Open in Hangar Note" menu
  entry does today. They happen only when the window loses the focus between click and call.
- **Locked shared vault.** Hangar Note shows its own unlock line; Hangar sends nothing else.

### Backend (`src-tauri/src/hangar_note.rs`, `src-tauri/src/commands.rs`)
Changes under `src-tauri/` rebuild the app and end the owner's sessions, so they are built in a
worktree and merged in one batch.

- `Launch::New { folder: Option<PathBuf> }` builds `new [--folder P]`.
- `Launch::Open` gains `shared: bool`; with `shared` it builds `open --shared --folder P --note ID`
  and requires both a folder and a note (a shared note without either is `Invalid`).
- Validation as for `open`: the folder through `folder_arg` (absolute, so it never reads as an
  option), not a share or device path (`network_or_device`) and an existing directory (as
  `quick_launch`); the note ID through `note_arg` (canonical lowercase UUID; shared note IDs are
  `Uuid::new_v4().to_string()` in `src-tauri/src/project_notes.rs`, the same form). `new` with a
  folder runs the same folder checks; `new` without one opens General. Hangar builds `new` (with
  or without a folder) only while `caps.new_folder`; plain `new` exists since Hangar Note 0.3.0,
  but one capability for both keeps a single rule, and every build that lists `new-folder` also
  takes plain `new`. Without `new_folder` the same command builds `Launch::Quick { folder }`
  (`quick [--folder P]`, which takes no folder for General), so the frontend never chooses
  between `new` and `quick` and the detached window, which may not call `hangar_note_quick`
  (main window only), works too.
- `open_launch(folder, note, caps)`: a shared folder is allowed only while `caps.open_shared`,
  else `Invalid` as today.
- **Capabilities** (agreed with Hangar Note on 2026-11-30). `InstallIn` reads an optional
  `commands: [string]` array from `install.json`, which stays `version` 1. Hangar Note writes a
  name only from the build on that accepts the command: `new-folder` for `new --folder <p>`,
  `open-shared` for `open --shared --folder <p> --note <id>`. Mapping: `new_folder` is true when
  the list holds `new-folder`, `open_shared` when it holds `open-shared`; unknown names are
  ignored; an absent, empty or malformed list (not an array, entries not strings) gives both
  false and never makes the whole `install.json` invalid. Serde's `Option<Vec<String>>` would
  fail the whole file on a wrong type, so the field is read as `Option<serde_json::Value>` and
  mapped by hand. So Hangar never starts a command an older Hangar Note would refuse (a detached
  start sees no exit code).
- `hangar_note_status` answers `{ installed: bool, newFolder: bool, openShared: bool }` instead of a
  `bool` (a changed public interface of the backend, named in the report of the work).
  `src/api.ts` parses it with a checked guard; anything else counts as not installed.
- New command `hangar_note_new(window, scope, folder: NoteFolder)`: notes window only
  (`notes_window`), `notes_in_scope`, focused window only, private folders only (shared is
  `Invalid`), allowed for the main window and the detached panel in the capabilities like
  `hangar_note_open`. Errors map through the existing `HangarNoteError` codes; no new code.
- `hangar_note_open` passes the capabilities to `open_launch`; nothing else changes.

### Setting
- Where: Settings > General, a group "Notes" that shows only while Hangar Note is installed
  (rule: only offer what works). Two fields:
  - "Open notes in": a two option segmented control, "Hangar Note" and "Hangar". Not shown
    while "Hide notes panel" is on (owner, 2026-11-30); its stored value is kept and counts for
    the panel shown on demand.
  - "Hide notes panel": a switch, with the help text naming where the notes are then.
- Keys in `hangar.settings` (localStorage, display only, as `notePlace`):
  `notesOpenIn: "hangarNote" | "hangar"`, default `"hangarNote"`; `notesPanelHidden: boolean`,
  default `false`. Each parsed on its own with a fallback to its default (`parseNotesOpenIn`,
  `parseNotesPanelHidden`), so a missing or foreign value is the default.
- Migration: none. Old stores lack both keys and get the defaults; the defaults only take effect
  while Hangar Note is installed, so a person without it sees no change. A person with Hangar Note
  installed gets the click into Hangar Note after the update, which is the owner's decision 1;
  the first such click is announced once by a toast "Notes now open in Hangar Note" with the
  action "Change" (opens the setting), shown once per machine (`notesOpenInSeen` in the same
  store).

### Hiding the notes panel (mode `hidden`)
- The right panel's tabs become `changes | files`; `SidePanel` gets the tab list from the mode
  instead of the constant `TABS`. A stored `sideTab: "notes"` is shown as `changes` while hidden
  and kept in the store, so the tab comes back where it was.
- What replaces the tab: every way into the notes goes to Hangar Note instead.
  - Ctrl+Shift+N (`quickNote`): as in `companion` (`hangar_note_new` with the active session's
    folder, General without one; the backend falls back to `quick`).
  - The notes toggle (menu, sidebar button, `toggleNotes`): `hangar_note_open` on the active
    session's folder (`sessionFolder ?? GENERAL_FOLDER`), labelled "Open Hangar Note"
    (`hangarNote.openApp`).
  - Quick access "Notes in ..." (`openNotes`): `hangar_note_open` on that folder.
  - Quick access note hits (`openNoteAt`): `hangar_note_open` with the note (shared ones only with
    `caps.openShared`, else the panel is shown for that note, see below).
  - The capture: unchanged routing (ADR 0027). Its "own" fallback writes into Hangar's notes and
    shows the notes tab for that moment.
  - Sending a note into a session: from Hangar Note, through Hangar's channel
    ([[0035-hangar-channel-for-hangar-note]]).
- "On demand": when a flow must show Hangar's editor (capture fallback, a shared note Hangar Note
  cannot open), the notes tab appears for that moment and disappears again when the panel closes
  or another tab is chosen. This is a transient `notesOnDemand: boolean` in the window's state
  (`App.tsx`, `PanelWindow.tsx`), never stored; `sideTabs(mode, onDemand)` reads it. Hiding is a
  preference about the tab, never a loss of function.
- Bringing it back: the switch in Settings > General > Notes; its help text says where the notes
  are, so no extra toast. If Hangar Note is uninstalled, the mode is `own` and the tab is back on
  the next focus.
- The detached panel window (`PanelWindow.tsx`) follows the same tab list.

### Styling plan
Scoped to the panel: the panel root gets the class `note-look` in mode `companion` (`<div
class="notes note-look">`), in the docked panel and the detached window alike. Tokens are
redefined only under that class; nothing outside the panel changes.

Diff of Hangar Note's `:root` against Hangar's `src/styles.css` (read 2026-11-30). Identical in
both themes, so nothing to do: `--bg`, `--panel`, `--panel-raised`, `--hover`, `--border`,
`--text`, `--muted`, `--ok`, `--error`, `--shadow`, `--mono`, `--space-1..3`, `--ease-out`,
`--edge-toggle-size`. Different or missing, and needed by the panel:

| Token | Dark (Hangar Note) | Light (Hangar Note) | Hangar today (dark / light) |
| --- | --- | --- | --- |
| `--accent` | `#ffb547` | `#875801` | `#5aa9ff` / `#0969da` |
| `--primary` | `#ffb547` | `#875801` | `#2f6fb3` / `#0969da` |
| `--primary-hover` | `#ffc674` | `#784e02` | `#3a7fc8` / `#0860ca` |
| `--on-primary` | `#0e1116` | `#ffffff` | `#ffffff` / inherited `#ffffff` |
| `--selected` | `#2b251c` | `#f3efe7` | missing |
| `--row-inset` | `10px` | same | missing |
| `--row-gap` | `1px` | same | missing |
| `--row-radius` | `6px` | same | missing |
| `--radius` | `8px` | same | missing |

Different but not used by the panel, so not copied: `--warn`, `--on-warn`, `--danger` (dark),
`--scrim` (dark), `--brand-mark` (light), `--brand-n`, `--drive`, `--on-drive`, `--table`,
`--note-selection`, `--swatch-border`. Hangar's `--md-selection` stays blue, as Hangar Note keeps
its text selection blue.

```css
.notes.note-look {
  --accent: #ffb547;
  --primary: #ffb547;
  --primary-hover: #ffc674;
  --on-primary: #0e1116;
  --selected: #2b251c;
  --row-inset: 10px;
  --row-gap: 1px;
  --row-radius: 6px;
  --radius: 8px;
}
:root[data-theme="light"] .notes.note-look {
  --accent: #875801;
  --primary: #875801;
  --primary-hover: #784e02;
  --on-primary: #ffffff;
  --selected: #f3efe7;
}
```

Classes (Hangar's existing names, new rules under `.note-look` only):
- `.note-look .notes-toolbar`: search and the filled `+` in one row, padding `var(--row-inset)`.
- `.note-look .notes-search`: height 34px, `border-radius: var(--radius)`, `background:
  var(--panel)`, border transparent; on `:focus-within` the border in `--accent` and the
  background `--bg` (Hangar Note's `.search`).
- `.note-look .notes-new` (the `+`, now `primary-button` with `PlusIcon` 16): 34 by 34 px,
  `border-radius: var(--radius)`, dark text on orange in dark mode (10.8 : 1 per Hangar Note's
  measurement), white on `#875801` in light mode (6.1 : 1).
- `.note-look .notes-list-wrap`: `padding: var(--row-inset)`, no top border;
  `.note-look .notes-list`: `display: flex; flex-direction: column; gap: var(--row-gap);
  padding: 0`.
- `.note-look .note-item` (the `<li>`, new class): `position: relative; border-radius:
  var(--row-radius)`.
- `.note-look .note-row`: `min-height: 56px; padding: 9px 10px 9px 16px; border-radius:
  var(--row-radius); transition: background-color 120ms var(--ease-out)`; hover on the item
  `background: var(--panel)`; the row whose note is open in Hangar's editor or was opened last
  `background: var(--selected)`; `:focus-visible` keeps the global 2px `--accent` outline with
  `outline-offset: -2px`.
- `.note-look .note-row-head`: `align-items: baseline`; the title 14px 600 on one line with
  ellipsis; the date (`.note-row-meta`) moves into the head at its right end, 12px, `--muted`,
  `tabular-nums`, as Hangar Note's `NoteRowItem`.
- `.note-look .note-row-excerpt`: one line with ellipsis (Hangar shows two lines today); in
  "All" and in search hits the project goes first in it, 12px 600, then " · " and the preview.
- `.note-look .row-tools`: the row's "More" button on hover and focus within, over the date,
  which fades out under it (Hangar Note's `.row-tools` pattern, never the only way to the menu).
- `.note-look .scope-chip.on`: border and inset ring in `--accent`, background `--selected`.
- Progress and the shared lock keep their markup; `.note-progress.complete` takes `--accent`.
- Under `prefers-reduced-motion: reduce` the row and tools transitions are off.
- Not taken over: Hangar Note's note colors (the row edge and tinted active row), pins and
  categories. Hangar does not read those fields of the index today (it keeps unknown fields,
  [[0025-notes-shared-with-hangar-note]]); whether their place in the index allows a read only
  display later is [UNVERIFIED].

Contrast: every pair above comes from Hangar Note's measured tokens on the same surfaces
(`--bg`, `--panel`, `--hover` are identical); the light `--accent` `#875801` keeps 4.5 : 1 on
every light surface per Hangar Note's own comment. A test checks the pairs again in Hangar (see
Tests).

### Accessibility
- The list stays a `<ul>` with an `aria-label`; each row a `<button>`. Each row gets
  `aria-describedby` pointing at one hidden hint per list: "Opens in Hangar Note. Shift+Enter
  edits it in Hangar." (or the reverse for `openIn: "hangar"`), so the click target is never a
  surprise.
- Keyboard: Up and Down move between rows (today's `onRowKey`), Home and End to the first and
  last, Enter and Space the primary action, Shift+Enter the secondary one, the Context Menu key
  and Shift+F10 open the row menu. These are row keys, not global shortcuts, and they follow the
  precedent of `rowMoveStep` (`src/shortcuts.ts:85`, Alt+Up and Alt+Down on a focused sidebar
  row): a pure `noteRowKey(event): "up" | "down" | "first" | "last" | "primary" | "secondary" |
  "menu" | null` in `src/shortcuts.ts` with tests in `src/shortcuts.test.ts`; `onRowKey` maps it.
  No new Ctrl+letter shortcut.
- Ctrl+Shift+N is no new binding: it is Hangar's existing `quickNote` (`src/shortcuts.ts:43`,
  label at `:362`), the only Ctrl+Shift+N in `matchShortcut`, chosen there because Ctrl+N alone
  stays with shells and agents (Readline history forward). This decision only changes what the
  action does in `companion` with `openIn: "hangarNote"` and in `hidden` whatever `openIn` says
  (see the flow table and "Hiding the notes panel"); in `companion` with `openIn: "hangar"` and in
  `own` it stays today's `quickNote`. Shift+F10 does not touch dictation: F8 to F10 start it only
  without a modifier (`startsDictation`, `src/shortcuts.ts`). Its menu label
  (`notes.quickNoteMenu`, "New quick note") and the `+` button's tooltip keep the shortcut label
  from `SHORTCUT_LABELS`, so no collision inside Hangar is added. A terminal
  cannot tell Ctrl+Shift+N from Ctrl+N anyway, so no shell or agent CLI loses a key it could
  receive; that no agent CLI binds Ctrl+Shift+N through an extended keyboard protocol is
  [UNVERIFIED].
- The row's "More" button is a real button (`aria-haspopup="menu"`, `aria-expanded`, label
  "More for {title}"), visible on hover and on focus within. It is a sibling of the row's
  `<button class="note-row">` inside `<li class="note-item">`, never a child (a button inside a
  button is invalid HTML); Tab reaches it after its row, Up and Down skip it (they move only
  between the row buttons in `rows`).
- Focus: after "Open in Hangar Note" the focus stays on the row (Hangar Note takes the window
  focus); after "Edit in Hangar" it goes to the editor as today; after a closed menu back to the
  row; after a drop to the terminal (`focusTerminal`).
- Status lines: "Opening", the slow start and the fallback line use `role="status"`, the start
  failure `role="alert"`, all next to the list's top, never only a color change.
- The drag has a keyboard equivalent, so the pointer drag is never the only way: the row menu's
  "Send to" in `companion`, the open note's Send button (Enter on the row, then the button) in
  `own`.
- The setting's controls have visible labels and help texts; the segmented control is a
  `radiogroup` like `.notes-sides`.

### i18n keys (all 12 languages in `src/i18n.ts`, German with "du")

| Key | English text |
| --- | --- |
| `settings.notesGroup` | Notes |
| `settings.notesOpenIn` | Open notes in |
| `settings.notesOpenInHelp` | Where a click on a note opens it. The note's menu always offers the other one. |
| `settings.notesOpenInHangarNote` | Hangar Note |
| `settings.notesOpenInHangar` | Hangar |
| `settings.notesHide` | Hide notes panel |
| `settings.notesHideHelp` | Your notes stay in Hangar Note. {shortcut} starts a new note there. |
| `notes.editInHangar` | Edit in Hangar |
| `notes.rowHintNote` | Opens in Hangar Note. Shift+Enter edits it in Hangar. |
| `notes.rowHintHangar` | Opens here. Shift+Enter opens it in Hangar Note. |
| `notes.rowMore` | More for {title} |
| `notes.opening` | Opening in Hangar Note |
| `notes.slowStart` | Hangar Note has not opened yet. |
| `notes.noteAppGone` | Hangar Note is no longer installed, so the note opens here. |
| `notes.tryAgain` | Try again |
| `notes.nowInHangarNote` | Notes now open in Hangar Note. |
| `notes.change` | Change |
| `hangarNote.openApp` | Open Hangar Note |

`{shortcut}` is filled with `formatShortcut(SHORTCUT_LABELS.quickNote, t)`, so German reads
"Strg+Umschalt+N". `notes.tryAgain` is new on purpose: the only "Try again" today is
`account.tryAgain`, which belongs to the account dialog.

Reused: `notes.new`, `notes.more`, `notes.search`, `notes.searchClear`, `notes.scope*`,
`notes.sendTo`, `notes.sendPick` (already "Send to another session"), `notes.sent`,
`notes.copyMarkdown`, `notes.copied`,
`notes.quickNoteMenu`, `hangarNote.open`, `hangarNote.start`, `hangarNote.missing`,
`hangarNote.invalid`.

### Tests
- Rust, `src-tauri/src/hangar_note.rs`: argv of `new` with and without a folder; argv of
  `open --shared --folder P --note ID`; shared without folder or note refused; relative, share,
  device and missing folders refused for `new` and shared `open`; non canonical IDs refused;
  `open_launch` refuses shared without `open_shared` and allows it with; `commands` parsing
  (absent, empty, unknown values, not an array, an array with a non string entry) gives the right
  capabilities and never fails the whole `install.json`; `new` without `new_folder` builds
  `quick [--folder P]`.
- Rust, `src-tauri/src/commands.rs` or the service it calls: `hangar_note_new` refuses a shared
  folder and a folder outside the window's scope.
- Frontend, `src/notesMode.test.ts` (new): mode per status and settings, including uninstalled
  with stored `hidden` (gives `own`) and an unknown status; `sideTabs` per mode and `onDemand`.
- `src/shortcuts.test.ts`: `noteRowKey` for every row key, and `null` for Ctrl or Alt held.
- `src/App` tests: Ctrl+Shift+N in `companion` with `openIn: "hangarNote"` calls `hangarNoteNew`
  with the active session's folder and does not open the panel; with `openIn: "hangar"` it keeps
  today's quick note.
- `src/settings.test.ts`: defaults, fallback for foreign values of `notesOpenIn` and
  `notesPanelHidden`, round trip.
- `src/NotesPanel.test.tsx`: click opens in Hangar Note after saving pending text; with
  `openIn: "hangar"` it opens the editor; Shift+Enter and the menu's "Edit in Hangar"; shared row
  opens in Hangar without `openShared` and in Hangar Note with it; "New note" calls
  `hangarNoteNew` with `privateTarget` per scope, Hangar's editor on the shared side;
  `hangar_note_missing` and `hangar_note_invalid` fall back to the editor with the status line;
  a row send of an old-key shared note opens the editor and asks there;
  `hangar_note_start` shows the alert with both buttons; the slow start line after 8 s (fake
  timers) and none after a window blur; row menu by right click, Context Menu key and Shift+F10;
  send from the menu pastes without Enter; the row menu has no "Delete"; mode `own` renders
  today's panel (no `note-look`, no row menu) with the drag.
- Drag: a pure helper for the drag phases and threshold (`src/noteDrag.test.ts`), and in
  `src/App` tests a drop on a pane sends the note's text to that session.
- `src/SidePanel.test.tsx`: tabs without `notes` in mode `hidden`, keyboard order still wraps;
  a stored `sideTab: "notes"` shows `changes` and is kept.
- `src/SettingsDialog` test: the "Notes" group only while installed; "Open notes in" hidden
  while "Hide notes panel" is on and its value kept.
- Contrast: a test computes the WCAG ratio of the `note-look` pairs (text, muted, accent on
  `--bg`, `--panel`, `--hover`, `--selected`; `--on-primary` on `--primary`) in both themes from
  the values in `src/styles.css`, as Hangar Note's `colors.test.ts` does for its own.
- i18n: the existing completeness test covers all 12 languages.
- By hand, Windows 11: cold start and running Hangar Note, uninstall between status and click,
  docked and detached panel, light and dark, keyboard only.

### Out of scope
- Hangar Note's note colors, pins, categories, templates and its "Today" button in Hangar's list.
- A team flag or team routes in the command line (Hangar Note has none; team routes are
  [[0036-team-routes-for-hangar-note]]).
- Routing the search to Hangar Note (stays with Hangar, ADR 0026).
- A new shared note created in Hangar Note (its `new` has no `--shared`).
- Changes to Hangar's own editor beyond the scoped tokens.
- macOS and Linux behaviour of the foreground hand over ([UNVERIFIED], checked with the first
  builds there).

## Consequences
- A person with Hangar Note edits notes in one editor; Hangar becomes the place that sends notes
  into sessions, which is what only Hangar can do.
- Two code paths for a row (Hangar Note and Hangar) stay alive; the mode type keeps them explicit
  and tested.
- The panel depends on Hangar Note's argv contract and on the `commands` list in
  `install.json`; an older Hangar Note keeps working through `open` and `quick`.
- `hangar_note_status` changes its answer shape; every caller (`useHangarNote.ts`,
  `HangarFamily.tsx`, `NotesPanel.tsx`) moves to the new type in the same change.
- Without Hangar Note the panel stays as today; only the drag onto a terminal is new there.

## Open questions
1. Settled on 2026-11-30: Hangar Note accepts the optional `commands` list in `install.json`
   with the names `new-folder` and `open-shared` (plain `new` is already released in 0.3.0, so a
   name `new` would be ambiguous); see "Capabilities" above.
2. Settled on 2026-11-30: drag into the terminal did not exist in the notes panel; it belongs to
   the first step, built with the pattern of the Files tab's `PathDrag`, as described above.
3. Decided by the owner on 2026-11-30: the drag works in every mode, `own` included; the row
   menu stays `companion` only; it has no "Delete"; "Open notes in" is hidden while "Hide notes
   panel" is on.

## As built (2026-11-30)
Built as decided above, with these deviations (reviewed before the commit):
1. **Tab list.** `sideTabs(tabHidden, onDemand)` takes a boolean from a second pure function
   `notesTabHidden(status, settings)` instead of the mode: while the status is still unknown the
   mode is `own`, yet the stored `notesPanelHidden` must keep the tab hidden (no flash at start),
   which the mode alone cannot say. `shownSideTab(stored, tabs)` maps a stored tab that is not
   offered to the first one there is. All in `src/notesMode.ts`.
2. **Toast mark.** `notesOpenInSeen` lives under its own localStorage key
   `hangar.notesOpenInSeen`, not in `hangar.settings`: the main window writes its whole settings
   object there, so a mark the detached panel window set would be lost on the next save.
3. **Drop handler untested.** `dragNote` in `src/App.tsx` (and Ctrl+Shift+N there) has no test,
   since `src/App.tsx` has no test harness; the drag phases are tested in `src/noteDrag.test.ts`,
   `quickNoteDestination` in `src/notesMode.test.ts`, the row drag in `src/NotesPanel.test.tsx`.
4. **Detached window.** No drag there (the window has no panes, as for the Files tab's rows), and
   its toast "Notes now open in Hangar Note" has no "Change" action (the settings live in the main
   window).
5. **Enter and Space** on a row go through the native button activation (its `click`), so a note
   opens exactly once; `noteRowKey` still names them `primary`, and `onRowKey` leaves them alone.
6. **Fallbacks in the main window.** Ctrl+Shift+N, the notes switch and quick access fall back to
   Hangar's own way when Hangar Note answers `hangar_note_missing` (the status is asked again) or
   `hangar_note_invalid`, with the reason as a start hint (`notes.noteAppGone`,
   `hangarNote.invalid`). The detached window's Ctrl+Shift+N falls back to its own quick note on
   every error, without a hint.
7. **Folder allowlist.** `folder_arg` in `src-tauri/src/hangar_note.rs` checks every folder
   handed to Hangar Note, for every launch (`open`, `open --shared`, `new`, `quick`, `capture`),
   with `local_place_with`: on Windows only a local drive letter path (`C:\…`, `\\?\C:\…`) whose
   drive is no network drive (`GetDriveTypeW`); every other prefix is refused. See the addendum in
   [[0026-hangar-note-channel]].
8. **Old team keys fail closed** (found in the security review). The panel keeps the old key
   status per note as known old, known current or not known (`OldKeys` in `src/notes.ts`). A
   shared note whose status is not known, such as a search hit from a project whose shared notes
   were never listed, does not drag, and "Send to" first reads its folder's list: it sends at once
   only when the list says the key is current, otherwise it opens the note and asks there.

## Evidence
- Hangar code at `47f741c`: `src-tauri/src/hangar_note.rs` (`Launch`, `command`, `open_launch`,
  `quick_launch`, `InstallIn`), `src-tauri/src/commands.rs` (`hangar_note_status`,
  `hangar_note_open`, `hangar_note_quick`), `src/NotesPanel.tsx` (`renderRow`, `onRowKey`,
  `scopeChips`, `sendNow`, no drag or context menu), `src/FilesPanel.tsx` (`PathDrag`),
  `src/App.tsx` (`dragPath`, `toggleNotes`, `quickNote`, `openNotes`, `openNoteAt`,
  `captureSelection`), `src/SidePanel.tsx` (`TABS`), `src/layout.ts` (`SideTab`),
  `src/settings.ts` (`hangar.settings`, `notePlace`), `src/notesScope.ts` (`newNoteFolder`),
  `src/shortcuts.ts` (`quickNote`, `rowMoveStep`, `startsDictation`), `src/styles.css` (`:root` at
  line 2, light at line 214, `.notes-search`, `.scope-chip`, `.note-row` around lines 7470 to 7670,
  `.primary-button` using `--on-primary`, the global focus outline in `--accent`),
  `src-tauri/src/project_notes.rs` (shared note IDs from `Uuid::new_v4`).
- Hangar Note's repository, read only on 2026-11-30: `src/styles.css` (tokens at lines 17 to 131,
  `.search`, `.list-wrap`, `.note-list`, `.note-item`, `.note-row*`, `.row-tools`),
  `src/NoteParts.tsx` (`ListTop`, `SearchField`, `NoteRowItem`), `src/HangarLayout.tsx`.
- Hangar Note's answers on its command line (`open`, `new`, `open --shared`) as relayed by the
  main agent on 2026-11-30; `new --folder` and `open --shared` not yet seen in its released code
  ([UNVERIFIED]).

> [!question] Unverified
> Marked `[UNVERIFIED]` above: whether a started Hangar Note always takes the foreground (Windows,
> macOS, Linux); whether Hangar Note's index fields for colors and pins allow a read only display;
> Hangar Note's `new --folder`, `open --shared` and the `commands` list in released code (not in
> its repository at `3efc680` on 2026-11-30).
