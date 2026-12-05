// The entries of quick access chosen lately, newest first, so they wait at the top next time
// (launcher.ts `rankEntries`). Kept per machine in localStorage, like the layout: a convenience of
// this window that nothing else reads; without storage quick access simply starts without them.

export const RECENT_STORAGE_KEY = "hangar.launcherRecent";

/**
 * Keys kept: more than quick access shows, so an entry that is gone for now (a closed session)
 * does not push out the rest.
 */
export const RECENT_KEEP = 12;

/** `key` moves to the front; the list keeps each key once and at most `keep` of them. */
export function pushRecent(
  list: readonly string[],
  key: string,
  keep: number = RECENT_KEEP,
): string[] {
  return [key, ...list.filter((entry) => entry !== key)].slice(0, keep);
}

/** The stored list; anything that is not a list of strings counts as none. */
export function parseRecent(text: string | null): string[] {
  if (text === null) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const keys = raw.filter((entry): entry is string => typeof entry === "string" && entry !== "");
  return [...new Set(keys)].slice(0, RECENT_KEEP);
}

export function loadRecent(): string[] {
  try {
    return parseRecent(localStorage.getItem(RECENT_STORAGE_KEY));
  } catch {
    return [];
  }
}

/**
 * Whether `key` names the same entry after a restart. A session's key holds its id, which the
 * backend counts from 1 again on every start (manager.rs), so it would name another session
 * then; open sessions lead the list without a query anyway.
 */
export function lastsAcrossStarts(key: string): boolean {
  return !key.startsWith("session:");
}

/** Remembers that `key` was chosen, where it still means the same entry next time. */
export function rememberRecent(key: string): void {
  if (!lastsAcrossStarts(key)) return;
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(pushRecent(loadRecent(), key)));
  } catch {
    // Without storage, quick access starts without recent entries next time.
  }
}
