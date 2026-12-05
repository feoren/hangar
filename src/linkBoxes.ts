// How the sidebar shows link groups (ADR 0014). Expanded, the members of a link group that stand
// one after another in a program or project group sit in a box in the group's color, with a head
// that names the group and a chevron that folds it. When a group forms or grows, its members are
// pulled together once, at the place of the topmost member in each sidebar group
// (sessionGroups.ts `gatherMembers`); after that the list keeps the order the person gives it
// (drag, Alt+arrows), so members split by other rows, or sitting in another sidebar group, get one
// box per run, each with its own head. The collapsed sidebar marks the same runs with a colored
// edge beside the badges. Pure, so the runs are tested without React.

import type { LinkGroup, LinkMark } from "./links";

/** Closed boxes are kept with the folded sidebar groups (layout.ts `closedAgentGroups`). */
export const LINK_BOX_PREFIX = "link:";

/** A stretch of one sidebar group's rows: a row of its own, or a box of one link group's members. */
export type LinkRun<T> =
  | { kind: "row"; row: T }
  | {
      kind: "box";
      group: number;
      /** Index into the link palette (links.ts `linkColor`). */
      color: number;
      /** The loop brake holds the group's messages: the box's frame is dashed. */
      braked: boolean;
      /** How many sessions the whole group has, in this box or not. */
      members: number;
      /** Where the group is folded (`linkBoxKey`). */
      key: string;
      rows: T[];
    };

/** Members per link group, for the box's "Link group · 3". */
function memberCounts(marks: ReadonlyMap<number, LinkMark>): Map<number, number> {
  const counts = new Map<number, number>();
  for (const mark of marks.values()) counts.set(mark.group, (counts.get(mark.group) ?? 0) + 1);
  return counts;
}

/** Member names per link group, sorted, for the key that folds the group. */
function memberNames(marks: ReadonlyMap<number, LinkMark>): Map<number, string[]> {
  const names = new Map<number, string[]>();
  for (const mark of marks.values()) {
    const list = names.get(mark.group);
    if (list === undefined) names.set(mark.group, [mark.name]);
    else list.push(mark.name);
  }
  for (const list of names.values()) list.sort();
  return names;
}

/**
 * The key under which a link group's boxes are folded: its member names, hashed (FNV-1a, 32 bit)
 * to a short, fixed length. Group ids start anew with every run of Hangar, member names do not: a
 * remembered group linked again after a restart (ADR 0014) comes back with the same names, so it
 * comes back folded. A group whose members change is a new group and opens.
 */
export function linkBoxKey(names: readonly string[]): string {
  let hash = 0x811c9dc5;
  for (const char of [...names].sort().join("\n")) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${LINK_BOX_PREFIX}${hash.toString(16).padStart(8, "0")}`;
}

/**
 * One sidebar group's rows in list order, cut into runs: a member of a link group starts a box,
 * and every member of the same group that follows right after it joins that box.
 */
export function linkRuns<T extends { id: number }>(
  rows: readonly T[],
  marks: ReadonlyMap<number, LinkMark>,
): LinkRun<T>[] {
  const counts = memberCounts(marks);
  const names = memberNames(marks);
  const runs: LinkRun<T>[] = [];
  for (const row of rows) {
    const mark = marks.get(row.id);
    if (mark === undefined) {
      runs.push({ kind: "row", row });
      continue;
    }
    const open = runs[runs.length - 1];
    if (open?.kind === "box" && open.group === mark.group) {
      open.rows.push(row);
      continue;
    }
    runs.push({
      kind: "box",
      group: mark.group,
      color: mark.color,
      braked: mark.braked,
      members: counts.get(mark.group) ?? 0,
      key: linkBoxKey(names.get(mark.group) ?? []),
      rows: [row],
    });
  }
  return runs;
}

/** The sessions whose link group's boxes are folded: their rows are not on screen. */
export function foldedMembers(
  marks: ReadonlyMap<number, LinkMark>,
  open: (key: string) => boolean,
): Set<number> {
  const names = memberNames(marks);
  const folded = new Set<number>();
  for (const [id, mark] of marks) {
    if (!open(linkBoxKey(names.get(mark.group) ?? []))) folded.add(id);
  }
  return folded;
}

/** The rows a folded box hides drop out; a box that is open shows all of its rows. */
export function runRowsShown<T>(runs: readonly LinkRun<T>[], open: (key: string) => boolean): T[] {
  return runs.flatMap((run) => {
    if (run.kind === "row") return [run.row];
    return open(run.key) ? run.rows : [];
  });
}

/**
 * The row the group's tree guide ends at: its last row on screen, or none when a folded box comes
 * last, whose head the guide then ends at.
 */
export function treeEndRow<T extends { id: number }>(
  runs: readonly LinkRun<T>[],
  open: (key: string) => boolean,
): number | null {
  const last = runs[runs.length - 1];
  if (last === undefined || (last.kind === "box" && !open(last.key))) return null;
  return last.kind === "row" ? last.row.id : (last.rows[last.rows.length - 1]?.id ?? null);
}

/** What the rows of a box hold, for its head while it is folded. */
export interface LinkBoxSummary {
  /** Sessions that wait for the person. */
  waiting: number;
  /** Sessions that work. */
  working: number;
  /** Messages below the rows that wait for a click. */
  messages: number;
  /** The session on screen is among the rows. */
  holdsActive: boolean;
}

/** What one row adds to its box's summary. */
export interface LinkBoxRowFacts {
  waiting: boolean;
  working: boolean;
  messages: number;
}

/** The summary of a box's rows (`ids`), from each row's facts. */
export function linkBoxSummary(
  ids: readonly number[],
  facts: (id: number) => LinkBoxRowFacts,
  activeId: number | null,
): LinkBoxSummary {
  const summary: LinkBoxSummary = { waiting: 0, working: 0, messages: 0, holdsActive: false };
  for (const id of ids) {
    const row = facts(id);
    if (row.waiting) summary.waiting += 1;
    else if (row.working) summary.working += 1;
    summary.messages += row.messages;
    if (id === activeId) summary.holdsActive = true;
  }
  return summary;
}

/** A row as the collapsed sidebar lists it: its session and the sidebar group it belongs to. */
export interface RailRow {
  id: number;
  section: string;
}

/** How a member's badge in the collapsed sidebar takes part in its group's colored edge. */
export interface RailEdgePiece {
  color: number;
  braked: boolean;
  /** The first row of its run: the edge starts here. */
  first: boolean;
  /** The last row of its run: the edge ends here. */
  last: boolean;
}

/**
 * The edge piece of every member row in the collapsed sidebar, in list order. A run ends where the
 * next row is no member of the same group or sits in another sidebar group.
 */
export function linkRailEdges(
  rows: readonly RailRow[],
  marks: ReadonlyMap<number, LinkMark>,
): Map<number, RailEdgePiece> {
  const pieces = new Map<number, RailEdgePiece>();
  rows.forEach((row, index) => {
    const mark = marks.get(row.id);
    if (mark === undefined) return;
    const sameRun = (other: RailRow | undefined) =>
      other !== undefined &&
      other.section === row.section &&
      marks.get(other.id)?.group === mark.group;
    pieces.set(row.id, {
      color: mark.color,
      braked: mark.braked,
      first: !sameRun(rows[index - 1]),
      last: !sameRun(rows[index + 1]),
    });
  });
  return pieces;
}

/** The members of every link group, by group id, as the window last saw them. */
export type LinkGroupSnapshot = ReadonlyMap<number, ReadonlySet<number>>;

/** The members of each group in `groups`, by group id. */
export function linkGroupSnapshot(groups: readonly LinkGroup[]): Map<number, Set<number>> {
  return new Map(groups.map((group) => [group.id, new Set(group.members.map((m) => m.session))]));
}

/**
 * The groups that are new since `before` or gained a member (linked, joined, merged into): their
 * members are pulled together once. A group that lost a member keeps its order.
 */
export function grownLinkGroups(
  before: LinkGroupSnapshot,
  groups: readonly LinkGroup[],
): LinkGroup[] {
  return groups.filter((group) => {
    const known = before.get(group.id);
    return known === undefined || group.members.some((member) => !known.has(member.session));
  });
}

/**
 * What to pull together after the link state changed: the member ids of each new or grown group,
 * and the snapshot to compare the next state with. The first state the window reads (`before`
 * is `null`) is only remembered: groups that already stood before a reload keep the order the
 * person left them in.
 */
export function membersToGather(
  before: LinkGroupSnapshot | null,
  groups: readonly LinkGroup[],
): { gather: number[][]; seen: LinkGroupSnapshot } {
  const seen = linkGroupSnapshot(groups);
  if (before === null) return { gather: [], seen };
  return {
    gather: grownLinkGroups(before, groups).map((group) => group.members.map((m) => m.session)),
    seen,
  };
}
