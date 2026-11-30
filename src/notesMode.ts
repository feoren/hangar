// The notes panel next to Hangar Note (ADR 0037): one explicit mode per window, computed from
// Hangar Note's status and two display settings, and the pure rules that follow from it (the
// right panel's tabs, where a row, "New note" and Ctrl+Shift+N go).

import { splitBackendError } from "./backendError";
import type { SideTab } from "./layout";
import type { NotesSide } from "./notesSide";

/** Where a click on a note opens it while Hangar Note is installed. */
export type NotesOpenIn = "hangarNote" | "hangar";

export const NOTES_OPEN_IN: readonly NotesOpenIn[] = ["hangarNote", "hangar"];

export const DEFAULT_NOTES_OPEN_IN: NotesOpenIn = "hangarNote";

export function parseNotesOpenIn(value: unknown): NotesOpenIn {
  return NOTES_OPEN_IN.find((choice) => choice === value) ?? DEFAULT_NOTES_OPEN_IN;
}

export function parseNotesPanelHidden(value: unknown): boolean {
  return value === true;
}

/** The commands of Hangar Note's command line that came after its first contract. */
export interface NoteAppCaps {
  /** `new [--folder P]`; without it the backend starts `quick` instead. */
  newFolder: boolean;
  /** `open --shared --folder P --note ID`. */
  openShared: boolean;
}

/** What `hangar_note_status` answers. */
export interface NoteAppStatus extends NoteAppCaps {
  installed: boolean;
}

export const NOT_INSTALLED: NoteAppStatus = {
  installed: false,
  newFolder: false,
  openShared: false,
};

/** The backend's answer, checked; anything but the expected object counts as not installed. */
export function parseNoteAppStatus(value: unknown): NoteAppStatus {
  if (typeof value !== "object" || value === null) return NOT_INSTALLED;
  const installed: unknown = Reflect.get(value, "installed");
  const newFolder: unknown = Reflect.get(value, "newFolder");
  const openShared: unknown = Reflect.get(value, "openShared");
  if (
    typeof installed !== "boolean" ||
    typeof newFolder !== "boolean" ||
    typeof openShared !== "boolean"
  ) {
    return NOT_INSTALLED;
  }
  return installed ? { installed, newFolder, openShared } : NOT_INSTALLED;
}

export type NotesMode =
  /** Hangar Note is not installed (or not known yet): the panel as it always was. */
  | { kind: "own" }
  /** Hangar Note is installed: the panel in its look; a click opens a note where `openIn` says. */
  | { kind: "companion"; openIn: NotesOpenIn; caps: NoteAppCaps }
  /** Installed and "Hide notes panel" on: no notes tab; shown on demand it renders as companion. */
  | { kind: "hidden"; openIn: NotesOpenIn; caps: NoteAppCaps };

export const OWN_MODE: NotesMode = { kind: "own" };

export interface NotesModeSettings {
  notesOpenIn: NotesOpenIn;
  notesPanelHidden: boolean;
}

/** The mode for a status (`null` while unknown) and the stored settings. */
export function notesMode(status: NoteAppStatus | null, settings: NotesModeSettings): NotesMode {
  if (status === null || !status.installed) return OWN_MODE;
  const caps = { newFolder: status.newFolder, openShared: status.openShared };
  return {
    kind: settings.notesPanelHidden ? "hidden" : "companion",
    openIn: settings.notesOpenIn,
    caps,
  };
}

/**
 * Whether the notes tab is hidden: in mode `hidden`, and while the status is still unknown when
 * the setting says so, so a person who hid the tab never sees it flash at start.
 */
export function notesTabHidden(status: NoteAppStatus | null, settings: NotesModeSettings): boolean {
  if (status === null) return settings.notesPanelHidden;
  return notesMode(status, settings).kind === "hidden";
}

const ALL_TABS: readonly SideTab[] = ["notes", "changes", "files"];
const WITHOUT_NOTES: readonly SideTab[] = ["changes", "files"];

/** The right panel's tabs; a hidden notes tab shows while a flow needs it (`onDemand`). */
export function sideTabs(tabHidden: boolean, onDemand: boolean): readonly SideTab[] {
  return tabHidden && !onDemand ? WITHOUT_NOTES : ALL_TABS;
}

/** The tab shown for the stored one: a tab that is not offered shows as the first one there is. */
export function shownSideTab(stored: SideTab, tabs: readonly SideTab[]): SideTab {
  return tabs.includes(stored) ? stored : (tabs[0] ?? stored);
}

/** Whether the panel draws itself in Hangar Note's look and offers its row menu. */
export function companionLook(mode: NotesMode): boolean {
  return mode.kind !== "own";
}

/** Where a note opens. */
export type NoteTarget = "hangarNote" | "hangar";

/**
 * Where the click, Enter or Space on a row opens its note (`primary`), and Shift+Enter or the
 * menu's second entry (`secondary`). A shared note goes to Hangar Note only for a build that opens
 * shared notes; otherwise both stay in Hangar.
 */
export function rowTarget(
  mode: NotesMode,
  shared: boolean,
  which: "primary" | "secondary",
): NoteTarget {
  if (mode.kind === "own") return "hangar";
  if (shared && !mode.caps.openShared) return "hangar";
  const primary: NoteTarget = mode.openIn === "hangarNote" ? "hangarNote" : "hangar";
  if (which === "primary") return primary;
  return primary === "hangarNote" ? "hangar" : "hangarNote";
}

/** Whether Hangar Note can open this note at all (for the menu's "Open in Hangar Note"). */
export function opensInHangarNote(mode: NotesMode, shared: boolean): boolean {
  return mode.kind !== "own" && (!shared || mode.caps.openShared);
}

/**
 * Where "New note" (the `+`) makes the note: in Hangar Note on the private side while a click
 * opens notes there; a shared note always in Hangar (Hangar Note's `new` has no `--shared`).
 */
export function newNoteDestination(mode: NotesMode, side: NotesSide): NoteTarget {
  if (mode.kind === "own" || side === "shared") return "hangar";
  return mode.openIn === "hangarNote" ? "hangarNote" : "hangar";
}

/**
 * Where Ctrl+Shift+N makes the note: in Hangar Note in mode `hidden` (the panel is not there),
 * and in `companion` while a click opens notes there, except on the Shared side of the panel that
 * has the focus, where a new shared note goes into Hangar's editor as the `+` makes it.
 */
export function quickNoteDestination(mode: NotesMode, focusedSide: NotesSide | null): NoteTarget {
  if (mode.kind === "hidden") return "hangarNote";
  if (mode.kind === "own" || mode.openIn === "hangar") return "hangar";
  return focusedSide === "shared" ? "hangar" : "hangarNote";
}

/** How a start of Hangar Note failed, by its error code (`HangarNoteError` in hangar_note.rs). */
export type NoteAppFailure =
  /** `hangar_note_missing`: uninstalled since the last status. */
  | "gone"
  /** `hangar_note_invalid`: a folder or note Hangar Note cannot take. */
  | "invalid"
  /** `hangar_note_start`: the program did not start. */
  | "failed"
  /** Anything else, e.g. the window lost the focus between click and call. */
  | "other";

export function noteAppFailure(error: unknown): NoteAppFailure {
  if (typeof error !== "string") return "other";
  switch (splitBackendError(error).code) {
    case "hangar_note_missing":
      return "gone";
    case "hangar_note_invalid":
      return "invalid";
    case "hangar_note_start":
      return "failed";
    default:
      return "other";
  }
}

/**
 * Whether the toast "Notes now open in Hangar Note" was shown on this machine. A key of its own,
 * not in `hangar.settings`: the main window writes its whole settings object there, so a mark the
 * detached panel window set would be lost on its next save.
 */
export const OPEN_IN_SEEN_KEY = "hangar.notesOpenInSeen";

export function openInSeen(): boolean {
  try {
    return localStorage.getItem(OPEN_IN_SEEN_KEY) === "1";
  } catch {
    // Without storage the toast would show on every click: count it as seen.
    return true;
  }
}

export function markOpenInSeen(): void {
  try {
    localStorage.setItem(OPEN_IN_SEEN_KEY, "1");
  } catch {
    // Without storage nothing is remembered; `openInSeen` then says seen anyway.
  }
}
