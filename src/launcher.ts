// Launcher (Ctrl+Shift+P): one field, one list. Pure ranking of the entries; the dialog builds the
// entries (sessions, projects, program in folder, files, notes, commits, snippets, settings,
// commands) and runs the chosen one.

import { fuzzyMatch } from "./fuzzy";

export const LAUNCHER_SECTIONS = [
  "recent",
  "sessions",
  "projects",
  "start",
  "files",
  "notes",
  "commits",
  "snippets",
  "settings",
  "commands",
] as const;
export type LauncherSection = (typeof LAUNCHER_SECTIONS)[number];

/** Entries shown without a query; more would turn the list into reading instead of picking. */
export const LAUNCHER_LIMIT = 8;

/** With a query: at most this many per section, so thousands of files cannot push out the rest. */
export const SECTION_LIMIT = 5;

/** With a query: at most this many in all. */
export const MATCH_LIMIT = 24;

/** Without a query: at most this many recently used entries above the rest. */
export const RECENT_LIMIT = 5;

/**
 * With a query: the most recently used entry gains this much, each older one a point less, so of
 * two similar matches the one used lately comes first. Small next to a better match: a word start
 * alone is worth 7 (fuzzy.ts).
 */
export const RECENT_BONUS = 6;

export interface RankLimits {
  /** Without a query. */
  idle: number;
  /** With a query, per section. */
  perSection: number;
  /** With a query, in all. */
  total: number;
}

const DEFAULT_LIMITS: RankLimits = {
  idle: LAUNCHER_LIMIT,
  perSection: SECTION_LIMIT,
  total: MATCH_LIMIT,
};

export interface LauncherEntry {
  key: string;
  section: LauncherSection;
  label: string;
  /** Dimmed second part, e.g. the full path. Searched as well. */
  detail?: string;
  /** Words that are searched but not shown, e.g. the program name of a session. */
  keywords?: string;
  /** Shown without a query; the others (e.g. every program in every folder) only when searched. */
  primary?: boolean;
  /**
   * Found for this very query by a search of its own (the notes' full text): it matches even where
   * its label does not, and ranks like a match of the whole query.
   */
  found?: boolean;
  disabled?: boolean;
}

export interface RankedEntry<T extends LauncherEntry> {
  entry: T;
  /** Matched characters of the label, for highlighting. */
  positions: number[];
}

export interface RankedSection<T extends LauncherEntry> {
  section: LauncherSection;
  items: RankedEntry<T>[];
}

/** Searched text per entry, built once: the file index alone can hold thousands of entries. */
const searchTexts = new WeakMap<LauncherEntry, string>();

function searchText(entry: LauncherEntry): string {
  let text = searchTexts.get(entry);
  if (text === undefined) {
    text = [entry.label, entry.detail ?? "", entry.keywords ?? ""].join(" ");
    searchTexts.set(entry, text);
  }
  return text;
}

/**
 * The entries to show for this query, grouped by section. Without a query: the recently used
 * entries first (`recent`, newest first, at most `RECENT_LIMIT`, in a section of their own), then
 * the other primary entries in their given order, at most `idle`. With a query: the best matches,
 * at most `perSection` per section and `total` in all; sections appear in the order of their best
 * entry, entries within a section by score, and a recently used entry gains a little
 * (`RECENT_BONUS`). Ties keep the given order.
 */
export function rankEntries<T extends LauncherEntry>(
  entries: readonly T[],
  query: string,
  limits: Partial<RankLimits> = {},
  recent: readonly string[] = [],
): RankedSection<T>[] {
  const { idle, perSection, total } = { ...DEFAULT_LIMITS, ...limits };
  const searching = query.trim() !== "";
  const ranked: { entry: T; positions: number[]; score: number; index: number }[] = [];
  const sections: RankedSection<T>[] = [];
  if (!searching) {
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    const used = recentEntries(recent, byKey);
    if (used.length > 0) {
      sections.push({ section: "recent", items: used.map((entry) => ({ entry, positions: [] })) });
    }
    const shownKeys = new Set(used.map((entry) => entry.key));
    entries.forEach((entry, index) => {
      if (entry.primary === true && !shownKeys.has(entry.key)) {
        ranked.push({ entry, positions: [], score: 0, index });
      }
    });
  } else {
    const bonus = new Map(recent.map((key, place) => [key, Math.max(0, RECENT_BONUS - place)]));
    // A full-text hit counts like the query matching itself, just below a label that matches it.
    const whole = (fuzzyMatch(query, query)?.score ?? 1) - 1;
    entries.forEach((entry, index) => {
      const match = fuzzyMatch(query, searchText(entry));
      if (match === null) {
        if (entry.found === true) ranked.push({ entry, positions: [], score: whole, index });
        return;
      }
      const positions = match.positions.filter((position) => position < entry.label.length);
      const base = entry.found === true ? Math.max(match.score, whole) : match.score;
      ranked.push({ entry, positions, score: base + (bonus.get(entry.key) ?? 0), index });
    });
    ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  }
  const cap = searching ? total : idle;
  let shown = 0;
  for (const item of ranked) {
    if (shown >= cap) break;
    let group = sections.find((section) => section.section === item.entry.section);
    if (!group) {
      group = { section: item.entry.section, items: [] };
      sections.push(group);
    }
    if (searching && group.items.length >= perSection) continue;
    group.items.push({ entry: item.entry, positions: item.positions });
    shown += 1;
  }
  return sections;
}

/** The recently used entries that still exist and can run, newest first. */
function recentEntries<T extends LauncherEntry>(
  recent: readonly string[],
  byKey: ReadonlyMap<string, T>,
): T[] {
  const found: T[] = [];
  for (const key of recent) {
    const entry = byKey.get(key);
    if (entry === undefined || entry.disabled === true) continue;
    found.push(entry);
    if (found.length >= RECENT_LIMIT) break;
  }
  return found;
}

/** Entries in display order, for keyboard navigation across sections. */
export function flatEntries<T extends LauncherEntry>(sections: readonly RankedSection<T>[]): T[] {
  return sections.flatMap((section) => section.items.map((item) => item.entry));
}

/**
 * Next selectable index for arrow keys; wraps around and skips disabled entries. `-1` when no
 * entry can be selected.
 */
export function moveSelection(
  entries: readonly Pick<LauncherEntry, "disabled">[],
  current: number,
  step: 1 | -1,
): number {
  const count = entries.length;
  for (let offset = 1; offset <= count; offset += 1) {
    const index = (((current + step * offset) % count) + count) % count;
    if (entries[index]?.disabled !== true) return index;
  }
  return -1;
}

/** First selectable entry, `-1` if there is none. */
export function firstSelectable(entries: readonly Pick<LauncherEntry, "disabled">[]): number {
  return entries.findIndex((entry) => entry.disabled !== true);
}
