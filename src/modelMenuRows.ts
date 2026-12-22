// The order, the filter and the short names of the model flyout (ModelMenu.tsx). Pure, so the
// rules are testable without a menu: local models that run well come first, then by name; a long
// list gets a filter field; a long model id is cut in its middle, where it says the least.

import type { FitLevel, ModelEntry, ModelSection } from "./localLlm";

/** From this many models in the flyout on, a filter field sits at its top. */
export const MODEL_FILTER_FROM = 10;

/** How many characters of a model's name a row shows before it is cut in the middle. */
export const SHORT_NAME_CHARS = 38;

/** Runs smoothly, runs slowly, nobody knows, too big: the order of the traffic light. */
const FIT_RANK: Readonly<Record<FitLevel, number>> = { green: 0, yellow: 1, unknown: 2, red: 3 };

/**
 * A local section's models: those that fit this computer first (smooth, slow, unknown, too big),
 * then by name as people read it ("qwen3:8b" before "qwen3:14b"). Models without a light (the
 * program's own, a cloud provider's) keep the order their source gave them. A light in `opened`
 * counts instead of the present one.
 */
export function sortModelEntries(
  entries: readonly ModelEntry[],
  language: string,
  opened?: ReadonlyMap<string, FitLevel>,
): ModelEntry[] {
  if (entries.every((entry) => entry.fit === undefined)) return [...entries];
  const collator = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
  const rank = (entry: ModelEntry) =>
    FIT_RANK[opened?.get(entryKey(entry)) ?? entry.fit?.level ?? "unknown"];
  return [...entries].sort((a, b) => rank(a) - rank(b) || collator.compare(a.label, b.label));
}

/** A model's key in the flyout: two servers may name the same model. */
export function entryKey(entry: ModelEntry): string {
  return `${entry.model.source}:${entry.model.id}`;
}

/** The lights at one moment, by [`entryKey`]: a light that comes later must not move the rows. */
export function openedLights(sections: readonly ModelSection[]): ReadonlyMap<string, FitLevel> {
  return new Map(
    sections.flatMap((section) =>
      section.entries.map((entry) => [entryKey(entry), entry.fit?.level ?? "unknown"] as const),
    ),
  );
}

/** How many models the flyout lists: what decides whether it gets a filter field. */
export function modelCount(sections: readonly ModelSection[]): number {
  return sections.reduce((sum, section) => sum + section.entries.length, 0);
}

/** Every word of the filter occurs in the model's name or id, ignoring case. */
export function matchesModel(entry: ModelEntry, query: string): boolean {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const text = `${entry.label} ${entry.model.id}`.toLocaleLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * The sections narrowed to the models the filter finds; a section without a match goes, with
 * its own rows ("Add model …", "Search model …"). An empty filter keeps everything.
 */
export function filterSections(sections: readonly ModelSection[], query: string): ModelSection[] {
  if (query.trim() === "") return [...sections];
  return sections.flatMap((section) => {
    const entries = section.entries.filter((entry) => matchesModel(entry, query));
    if (entries.length === 0) return [];
    const { source, heading, note, custom } = section;
    return [
      {
        source,
        heading,
        entries,
        // The heading keeps saying how many the source holds.
        total: section.entries.length,
        ...(custom === undefined ? {} : { custom }),
        ...(note === undefined ? {} : { note }),
      },
    ];
  });
}

/**
 * A long name cut in the middle, so its start (the maker) and its end (size and quantization,
 * "…GGUF:Q4_K_M") both stay; `null` when it fits. Counts characters, not UTF-16 units.
 */
export function shortModelName(name: string, max = SHORT_NAME_CHARS): string | null {
  const chars = Array.from(name);
  if (chars.length <= max) return null;
  const keep = max - 1;
  const tail = Math.ceil(keep / 2);
  const head = keep - tail;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}
