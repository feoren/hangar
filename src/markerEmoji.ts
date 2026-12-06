// Search over the marker's emoji (markerEmojiData.ts): by the English words and by the category.

import { MARKER_EMOJI_CATEGORIES, type MarkerEmojiCategory } from "./markerEmojiData";

export type { MarkerEmojiCategory };

/**
 * The categories with the entries that match `query` (every word of it must appear in the entry's
 * words or its category id); categories without a match are left out. An empty query keeps all.
 */
export function searchEmoji(query: string): MarkerEmojiCategory[] {
  const needles = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (needles.length === 0) return [...MARKER_EMOJI_CATEGORIES];
  return MARKER_EMOJI_CATEGORIES.map((category) => ({
    ...category,
    entries: category.entries.filter((entry) =>
      needles.every((needle) => entry.words.includes(needle) || category.id.includes(needle)),
    ),
  })).filter((category) => category.entries.length > 0);
}

/** The words of an emoji for its screen reader name, `null` when it is not in the list. */
export function emojiWords(emoji: string): string | null {
  for (const category of MARKER_EMOJI_CATEGORIES) {
    const found = category.entries.find((entry) => entry.emoji === emoji);
    if (found !== undefined) return found.words;
  }
  return null;
}
