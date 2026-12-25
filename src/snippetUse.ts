// The snippet picker (Ctrl+Shift+E): which snippets show in which order, and how often each was
// inserted. Pure except for the storage of the counts, which stays on this machine like the
// recent entries of quick access: nothing else reads them.

import { fuzzyMatch } from "./fuzzy";
import { snippetLabel, type Snippet } from "./snippets";

export const SNIPPET_USES_KEY = "hangar.snippetUses";

/** How often each snippet was inserted, by its ID. */
export type SnippetUses = Readonly<Record<string, number>>;

export interface SnippetHit {
  snippet: Snippet;
  label: string;
  /** Matched characters of the label, for highlighting. */
  positions: number[];
}

/** Pinned ones first, then the most used; among equals the order of the settings. */
export function orderSnippets(snippets: readonly Snippet[], uses: SnippetUses): Snippet[] {
  const count = (snippet: Snippet) => uses[snippet.id] ?? 0;
  // Array.prototype.sort is stable, so equals keep their order.
  return [...snippets].sort(
    (a, b) => Number(b.pinned === true) - Number(a.pinned === true) || count(b) - count(a),
  );
}

/**
 * Every snippet that fits the query, never cut off: first those whose name contains every word,
 * then those whose text does, last the names that only hold the letters in order. Without a name
 * of its own a snippet is called by its first line, and in a line that long almost any short word
 * matches loosely; such a hit must not stand above a real one, because Enter takes the first.
 */
export function findSnippets(
  snippets: readonly Snippet[],
  uses: SnippetUses,
  query: string,
): SnippetHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const holds = (text: string) => {
    const lower = text.toLowerCase();
    return words.every((word) => lower.includes(word));
  };
  const named: (SnippetHit & { score: number })[] = [];
  const inText: SnippetHit[] = [];
  const loose: (SnippetHit & { score: number })[] = [];
  for (const snippet of orderSnippets(snippets, uses)) {
    const label = snippetLabel(snippet);
    const match = fuzzyMatch(query, label);
    const positions = match?.positions ?? [];
    const score = match?.score ?? 0;
    if (holds(label)) named.push({ snippet, label, positions, score });
    else if (holds(`${label} ${snippet.text}`)) inText.push({ snippet, label, positions: [] });
    else if (match !== null) loose.push({ snippet, label, positions, score });
  }
  if (words.length > 0) {
    named.sort((a, b) => b.score - a.score);
    loose.sort((a, b) => b.score - a.score);
  }
  return [...named, ...inText, ...loose].map(({ snippet, label, positions }) => ({
    snippet,
    label,
    positions,
  }));
}

/**
 * One more use of `id`, or none with `null`. Counts of snippets that are gone are dropped: a new
 * snippet may get the ID of a deleted one and must not start with its count.
 */
export function countUse(
  uses: SnippetUses,
  id: string | null,
  snippets: readonly Snippet[],
): SnippetUses {
  const kept = snippets.flatMap(({ id: key }): [string, number][] => {
    const count = (uses[key] ?? 0) + (key === id ? 1 : 0);
    return count > 0 ? [[key, count]] : [];
  });
  return Object.fromEntries(kept);
}

/** The stored counts; anything malformed counts as none. */
export function parseUses(text: string | null): SnippetUses {
  if (text === null) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, number] => Number.isSafeInteger(entry[1]) && entry[1] > 0,
    ),
  );
}

export function loadUses(): SnippetUses {
  try {
    return parseUses(localStorage.getItem(SNIPPET_USES_KEY));
  } catch {
    return {};
  }
}

export function saveUses(uses: SnippetUses): void {
  try {
    localStorage.setItem(SNIPPET_USES_KEY, JSON.stringify(uses));
  } catch {
    // Without storage the picker keeps the order of the settings after a restart.
  }
}
