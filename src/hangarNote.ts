// Hangar Note's logo beside a session (ADR 0026): a click starts a new note in Hangar Note in the
// session's working folder (`hangar_note_quick`). It shows only while Hangar Note is installed and
// only for a session whose folder is a local absolute one; where it shows is a setting with the
// same places as Hangar Drive's logo (hangarDrive.ts `DrivePlace`).

import { DRIVE_PLACES, hasControl, type DrivePlace } from "./hangarDrive";
import type { Platform } from "./platform";
import type { SessionView } from "./sessions";

/** The same places as Hangar Drive's logo; "off" keeps only the session menu's entry. */
export type NotePlace = DrivePlace;

export const NOTE_PLACES: readonly NotePlace[] = DRIVE_PLACES;

/** In the session row like Hangar Drive's logo, after the folder's name. */
export const DEFAULT_NOTE_PLACE: NotePlace = "sessionCard";

export function parseNotePlace(value: unknown): NotePlace {
  return NOTE_PLACES.find((place) => place === value) ?? DEFAULT_NOTE_PLACE;
}

/**
 * The folder a new note of `session` goes to: its working folder when that is a local absolute
 * one of this platform (a drive letter on Windows, `/` elsewhere), `null` otherwise. A WSL or
 * share path, an update session and a path with control characters get no offer.
 */
export function noteFolder(
  session: Pick<SessionView, "cwd" | "kind">,
  platform: Platform,
): string | null {
  const cwd = session.cwd;
  if (session.kind === "update" || cwd.trim() === "") return null;
  if (hasControl(cwd)) return null;
  const local = platform === "windows" ? /^[A-Za-z]:[\\/]/.test(cwd) : cwd.startsWith("/");
  return local ? cwd : null;
}

/**
 * Where a row shows the logo: the place the setting names; a row layout without the folder has
 * no place after the folder name, so the logo moves beside the row there.
 */
export function effectiveNotePlace(place: NotePlace, rowHasFolder: boolean): NotePlace {
  if (place === "sessionCard" && !rowHasFolder) return "besideCard";
  return place;
}

/**
 * How many logo columns a place outside the row (left edge or beside it) takes for `shown`
 * logos (Hangar Drive's and Hangar Note's): a row of several lines stacks them in one column, a
 * row of one line has no height for that and puts them side by side.
 */
export function logoColumns(rowLines: number, shown: number): number {
  if (shown <= 0) return 0;
  return rowLines > 1 ? 1 : shown;
}

/** Whether the place `at` shows the logo of a session with `folder`. */
export function noteShownAt(place: NotePlace, at: NotePlace, folder: string | null): boolean {
  return folder !== null && place === at && place !== "off";
}

/**
 * The session a project group header's logo stands for while the setting puts it there: the
 * first of the group's sessions that has a folder for a note.
 */
export function headerNote(
  place: NotePlace,
  sessionIds: readonly number[],
  folders: ReadonlyMap<number, string>,
): number | null {
  if (place !== "projectHeader") return null;
  return sessionIds.find((id) => folders.has(id)) ?? null;
}
