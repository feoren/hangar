// The two drawings of the second brain (ADR 0040, "Two drawings"), kept apart from their code
// (brainKit.ts loads it) so the settings can name and parse one cheaply. A drawing is free to
// combine with every shape and every design.

import type { MessageKey } from "./i18n";

export const BRAIN_DRAWINGS = ["bodies", "points"] as const;
export type BrainDrawing = (typeof BRAIN_DRAWINGS)[number];

/** The drawing until the person picks the other: every shape with a body of its own. */
export const DEFAULT_DRAWING: BrainDrawing = "bodies";

/** A stored or unknown value as a drawing; anything unknown is the default. */
export function parseBrainDrawing(value: unknown): BrainDrawing {
  return BRAIN_DRAWINGS.find((drawing) => drawing === value) ?? DEFAULT_DRAWING;
}

/** What the person reads for each drawing. */
export const DRAWING_NAMES: Record<BrainDrawing, MessageKey> = {
  bodies: "brain.drawing.bodies",
  points: "brain.drawing.points",
};
