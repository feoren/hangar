// Where the second brain shows and of which project (ADR 0040): its own view in the body, opened
// from the sidebar or the bar above the session, and a minimap docked in the sidebar above
// "Recently opened". Which projects the view offers, which one it shows and whether the minimap
// is docked; the choice and the dock live in the layout (layout.ts), so they survive a restart.
// Pure, tested in brainDock.test.ts.

import { sameFolder } from "./brainActivity";

/** A project the second brain can show: a folder, and a session running in it if there is one. */
export interface BrainPlace {
  cwd: string;
  /** The folder's last part, as the chooser names it. */
  name: string;
  /** A session in this folder (the active one first): files open through it in the viewer. */
  sessionId: number | null;
}

/** Projects the chooser offers at most; the open sessions' folders come first. */
export const MAX_BRAIN_PLACES = 16;

/** A session as the chooser needs it. */
export interface PlaceSession {
  id: number;
  cwd: string;
  kind?: string | undefined;
}

function nameOf(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter((part) => part !== "");
  return parts[parts.length - 1] ?? cwd;
}

/**
 * The projects to choose from: the open sessions' folders (the active session's first), then the
 * recently used and the favorite folders, each folder once, at most MAX_BRAIN_PLACES. Update
 * sessions run in the home folder and are left out, as are empty folders.
 */
export function brainPlaces(
  sessions: readonly PlaceSession[],
  activeId: number | null,
  recent: readonly string[],
  favorites: readonly string[],
): BrainPlace[] {
  const places: BrainPlace[] = [];
  const add = (cwd: string, sessionId: number | null) => {
    if (cwd.trim() === "" || places.length >= MAX_BRAIN_PLACES) return;
    const known = places.find((place) => sameFolder(place.cwd, cwd));
    if (known !== undefined) {
      known.sessionId ??= sessionId;
      return;
    }
    places.push({ cwd, name: nameOf(cwd), sessionId });
  };
  const ordered = [...sessions].sort(
    (a, b) => Number(b.id === activeId) - Number(a.id === activeId),
  );
  for (const session of ordered) {
    if (session.kind !== "update") add(session.cwd, session.id);
  }
  for (const folder of recent) add(folder, null);
  for (const folder of favorites) add(folder, null);
  return places;
}

/**
 * The project the view shows: `wanted` when it is one of the places, else the first place;
 * `null` without any. A folder that left the places (no session, no longer recent or a
 * favorite) is not kept: the backend reads only folders it knows (`project_brain`).
 */
export function chosenPlace(
  places: readonly BrainPlace[],
  wanted: string | null,
): BrainPlace | null {
  if (wanted !== null) {
    const found = places.find((place) => sameFolder(place.cwd, wanted));
    if (found !== undefined) return found;
  }
  return places[0] ?? null;
}

/** What the brain shows and where, as the layout keeps it. */
export interface BrainDock {
  /** The minimap sits in the sidebar above "Recently opened". */
  docked: boolean;
  /** The project last chosen; `null` until one was. */
  folder: string | null;
}

export const DEFAULT_BRAIN_DOCK: BrainDock = { docked: false, folder: null };

/** Longest folder path kept; longer is no folder Hangar opened. */
const MAX_FOLDER_CHARS = 4096;

/** Reads the stored dock; anything broken counts as not docked and no project chosen. */
export function parseBrainDock(value: unknown): BrainDock {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return DEFAULT_BRAIN_DOCK;
  }
  const docked: unknown = Reflect.get(value, "docked");
  const folder: unknown = Reflect.get(value, "folder");
  return {
    docked: docked === true,
    folder:
      typeof folder === "string" && folder.trim() !== "" && folder.length <= MAX_FOLDER_CHARS
        ? folder
        : null,
  };
}

/** Docks the minimap of `folder` in the sidebar. */
export function dockBrain(dock: BrainDock, folder: string): BrainDock {
  return { ...dock, docked: true, folder };
}

/** Takes the minimap out of the sidebar; the chosen project stays for the next opening. */
export function undockBrain(dock: BrainDock): BrainDock {
  return dock.docked ? { ...dock, docked: false } : dock;
}

/** Another project chosen; a docked minimap follows it. */
export function chooseBrainFolder(dock: BrainDock, folder: string): BrainDock {
  return dock.folder !== null && sameFolder(dock.folder, folder) ? dock : { ...dock, folder };
}

/** Which body the work area shows: the sessions, the home view or the second brain. */
export type BodyView = "sessions" | "home" | "brain";

/**
 * The body from its parts: the brain wins while it is open, the home view shows while the
 * sessions are put aside or there are none.
 */
export function bodyView(brainOpen: boolean, homeShown: boolean): BodyView {
  if (brainOpen) return "brain";
  return homeShown ? "home" : "sessions";
}

/**
 * The docked minimap's state: `none` while it is not docked, the sidebar is folded, WebGL2 is
 * missing or there is no project; `aside` while the big view is open (its section stays, the
 * canvas rests, so at most one WebGL context runs at any time); `live` otherwise.
 */
export type MinimapState = "none" | "aside" | "live";

export function minimapState(options: {
  dock: BrainDock;
  offered: boolean;
  collapsed: boolean;
  brainOpen: boolean;
  hasPlace: boolean;
}): MinimapState {
  if (!options.offered || !options.dock.docked || options.collapsed || !options.hasPlace) {
    return "none";
  }
  return options.brainOpen ? "aside" : "live";
}

/** A file asked from outside the brain view: the search for it, with a token per request. */
export interface BrainFocus {
  query: string;
  token: number;
}

/**
 * The search a new request asks for, `null` when there is none or it was taken already (`seen`
 * is the token taken last): the same file asked twice still flies there twice.
 */
export function focusQuery(focus: BrainFocus | null, seen: number | null): string | null {
  return focus === null || focus.token === seen ? null : focus.query;
}

/**
 * What to search for a file the brain of `root` should fly to: its path below the root with `/`
 * (compared without case on Windows paths), as the neurons name it; a path outside the root falls
 * back to its file name, which the search still finds where the project holds one.
 */
export function brainQueryFor(path: string, root: string): string {
  const slashed = path.replace(/\\/g, "/");
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const windows = /^[a-zA-Z]:\//.test(base) || base.startsWith("//");
  const inside =
    base !== "" &&
    (windows
      ? slashed.toLowerCase().startsWith(`${base.toLowerCase()}/`)
      : slashed.startsWith(`${base}/`));
  if (inside) return slashed.slice(base.length + 1);
  const cut = slashed.lastIndexOf("/");
  return cut < 0 ? slashed : slashed.slice(cut + 1);
}
