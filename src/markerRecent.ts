// The icons and emoji picked last in the marker dialog (ADR 0042), newest first, shown on top of
// the picker. Kept per machine in localStorage; without storage the list is simply empty.

import { MARKER_ICON_IDS } from "./markerIcons";
import { parseEmoji } from "./marker";

export type MarkerPick = { kind: "icon"; value: string } | { kind: "emoji"; value: string };

const STORAGE_KEY = "hangar.markerRecent";
export const MAX_RECENT_PICKS = 12;

/** Keeps only valid picks (an icon this version knows, an emoji that fits), without repeats. */
export function parseRecent(raw: unknown): MarkerPick[] {
  if (!Array.isArray(raw)) return [];
  const picks: MarkerPick[] = [];
  const list: unknown[] = raw;
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const kind: unknown = Reflect.get(item, "kind");
    const value: unknown = Reflect.get(item, "value");
    if (typeof value !== "string") continue;
    const pick: MarkerPick | null =
      kind === "icon" && MARKER_ICON_IDS.includes(value)
        ? { kind, value }
        : kind === "emoji" && parseEmoji(value) === value
          ? { kind, value }
          : null;
    if (pick !== null && !picks.some((other) => samePick(other, pick))) picks.push(pick);
  }
  return picks.slice(0, MAX_RECENT_PICKS);
}

export function samePick(a: MarkerPick, b: MarkerPick): boolean {
  return a.kind === b.kind && a.value === b.value;
}

/** The list with `pick` first, an earlier copy of it removed, cut to `MAX_RECENT_PICKS`. */
export function withRecent(list: readonly MarkerPick[], pick: MarkerPick): MarkerPick[] {
  return [pick, ...list.filter((other) => !samePick(other, pick))].slice(0, MAX_RECENT_PICKS);
}

export function loadRecent(): MarkerPick[] {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    return text === null ? [] : parseRecent(JSON.parse(text));
  } catch {
    return [];
  }
}

export function saveRecent(list: readonly MarkerPick[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // No storage: the list lives only until the dialog closes.
  }
}
