// Main and second line of a session row in the Sessions group. Every session leads with its
// project folder, so the person always sees which project a row is; a name the person gave moves
// to the second place (the status line, the row inside a project group), and a session still
// called after its program ("Claude Code", "Claude Code (2)") shows the program there. Pure.

import { folderName } from "./folders";

export interface SessionLabel {
  /** Main line: the project folder, or the session's own name where it has no folder. */
  primary: string;
  /** Second place: the session's own name, or the program; the folder where no folder leads. */
  secondary: string;
  /** The folder leads (the name or program is in the second place). */
  byFolder: boolean;
}

export interface LabelInput {
  id: number;
  title: string;
  cwd: string;
  profileId: string;
  kind?: string | undefined;
}

/**
 * Who the status line names as its subject ("Claude Code is working"): the program, the name the
 * person gave the session, or for a numbered twin its numbered title, so two Claude Codes in one
 * folder stay apart. Without a known program, the session's title.
 */
export function statusSubject(
  label: SessionLabel | null,
  programName: string | undefined,
  title: string,
): string {
  if (label?.byFolder === true) return label.secondary;
  return programName ?? title;
}

/**
 * The project folder at the start of the second line, always: the line says where a session runs
 * even when the folder also is the row's title or the project group's header.
 */
export function detailPlace(label: SessionLabel | null, folder: string): string | null {
  const place = label === null ? folder : label.byFolder ? label.primary : label.secondary;
  return place === "" ? null : place;
}

/**
 * Last folder of a path, for Windows, POSIX and WSL paths alike; separators at the end do not
 * count. A drive or the file system root stays as it is ("C:\", "/"). Empty without a path.
 */
export function projectFolder(cwd: string): string {
  const trimmed = cwd.trim();
  if (trimmed === "") return "";
  return folderName(trimmed);
}

/**
 * Whether `title` is only the name Hangar gave on start: the program name, optionally numbered
 * as `numberedTitle` (sessions.ts) does it ("Claude Code (2)"). Case and outer spaces do not matter.
 */
export function isProgramTitle(title: string, programNames: readonly string[]): boolean {
  const wanted = title.trim().toLocaleLowerCase();
  if (wanted === "") return true;
  return programNames.some((name) => {
    const base = name.trim().toLocaleLowerCase();
    if (base === "") return false;
    if (wanted === base) return true;
    if (!wanted.startsWith(`${base} (`)) return false;
    return /^\(\d+\)$/.test(wanted.slice(base.length + 1));
  });
}

/**
 * Labels for the rows of one list, by session id. `programName` gives a profile's display name
 * (undefined for an unknown profile). Two sessions of the same program in folders of the same
 * name keep their numbered titles on the second line, so they stay apart.
 */
export function sessionLabels(
  sessions: readonly LabelInput[],
  programName: (profileId: string) => string | undefined,
): Map<number, SessionLabel> {
  const labels = new Map<number, SessionLabel>();
  const program = (session: LabelInput) => programName(session.profileId) ?? session.profileId;
  // A name that only repeats the folder ("hangar" in ...\hangar) says nothing the folder line
  // would not say, so the program takes the second line there as well.
  const repeatsFolder = (session: LabelInput) =>
    session.title.trim().toLocaleLowerCase() === projectFolder(session.cwd).toLocaleLowerCase();
  const programTitled = (session: LabelInput) =>
    repeatsFolder(session) || isProgramTitle(session.title, [program(session), session.profileId]);
  const leadsByFolder = (session: LabelInput) =>
    session.kind !== "update" && projectFolder(session.cwd) !== "";
  const twins = new Map<string, number>();
  const twinKey = (session: LabelInput) =>
    `${projectFolder(session.cwd).toLocaleLowerCase()}\u0000${program(session).toLocaleLowerCase()}`;
  for (const session of sessions) {
    if (!leadsByFolder(session) || !programTitled(session)) continue;
    const key = twinKey(session);
    twins.set(key, (twins.get(key) ?? 0) + 1);
  }
  for (const session of sessions) {
    const folder = projectFolder(session.cwd);
    if (!leadsByFolder(session)) {
      labels.set(session.id, { primary: session.title, secondary: folder, byFolder: false });
      continue;
    }
    const title = session.title.trim();
    if (!programTitled(session)) {
      labels.set(session.id, { primary: folder, secondary: title, byFolder: true });
      continue;
    }
    const shared = (twins.get(twinKey(session)) ?? 0) > 1;
    labels.set(session.id, {
      primary: folder,
      secondary: shared && title !== "" && !repeatsFolder(session) ? title : program(session),
      byFolder: true,
    });
  }
  return labels;
}

/**
 * The session's name where it stands alone (pane header, notification, question before a paste):
 * both places of its row in one line, "hangar-note · Claude Code (4)", so the person finds the
 * row it means.
 */
export function fullSessionName(label: SessionLabel): string {
  return label.byFolder ? `${label.primary} · ${label.secondary}` : label.primary;
}

/**
 * `fullSessionName` of session `id` among all open ones, labelled as the sidebar does it: a
 * worktree session keeps its own branch-named title. `undefined` for a session that is gone.
 */
export function sessionNameIn(
  sessions: readonly (LabelInput & { worktree?: unknown })[],
  id: number,
  programName: (profileId: string) => string | undefined,
): string | undefined {
  const session = sessions.find((s) => s.id === id);
  if (session === undefined) return undefined;
  if (session.worktree !== undefined) return session.title;
  const label = sessionLabels(
    sessions.filter((s) => s.worktree === undefined),
    programName,
  ).get(id);
  return label === undefined ? session.title : fullSessionName(label);
}

/**
 * Title of a row inside a project group: its header already names the folder, so the row leads
 * with the program (or the session's own name) instead of repeating the folder.
 */
export function projectRowName(label: SessionLabel | null, title: string): string {
  if (label === null) return title;
  return label.byFolder ? label.secondary : label.primary;
}
