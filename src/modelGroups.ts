// How the model flyout of a program row (ModelMenu.tsx) sets its groups apart: the quick picks,
// the program's own models, each local server and each cloud provider. The choice is stored in the
// settings; styles.css draws each look from the flyout's class, and the previews in the settings
// use the same colors. Pure.

import type { ModelSource } from "./api";

/**
 * - `bar`: each group starts with a bright bar over the whole width that stays while scrolling
 * - `boxes`: each group lies in a frame of its own
 * - `colors`: a colored line on the left and the name in the same color (default)
 */
export const MODEL_GROUPS = ["bar", "boxes", "colors"] as const;
export type ModelGroups = (typeof MODEL_GROUPS)[number];

export const DEFAULT_MODEL_GROUPS: ModelGroups = "colors";

/** Stored value, or the default for anything unknown (also settings from before the choice). */
export function parseModelGroups(value: unknown): ModelGroups {
  return MODEL_GROUPS.find((look) => look === value) ?? DEFAULT_MODEL_GROUPS;
}

/** The group a color belongs to (`data-tone`, styles.css): a source, or the quick picks. */
export type GroupTone = ModelSource | "presets";
