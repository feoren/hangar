// The names of the second brain's designs (ADR 0040, "Designs"), kept apart from their colors
// (brainDesigns.ts) so the settings can name and parse a design cheaply. A design is free to
// combine with every shape: the shape decides where things sit, the design how they look.

import type { MessageKey } from "./i18n";

export const BRAIN_DESIGNS = [
  "standard",
  "blueprint",
  "neon",
  "ink",
  "biolume",
  "terminal",
  "thermal",
  "aurora",
  "kintsugi",
] as const;
export type BrainDesign = (typeof BRAIN_DESIGNS)[number];

/** The look until the person picks another: the theme's own colors, as before designs existed. */
export const DEFAULT_DESIGN: BrainDesign = "standard";

/** A stored or unknown value as a design; anything unknown is the standard look. */
export function parseBrainDesign(value: unknown): BrainDesign {
  return BRAIN_DESIGNS.find((design) => design === value) ?? DEFAULT_DESIGN;
}

/** What the person reads for each design: its name, and what it looks like. */
export const DESIGN_NAMES: Record<BrainDesign, MessageKey> = {
  standard: "brain.design.standard",
  blueprint: "brain.design.blueprint",
  neon: "brain.design.neon",
  ink: "brain.design.ink",
  biolume: "brain.design.biolume",
  terminal: "brain.design.terminal",
  thermal: "brain.design.thermal",
  aurora: "brain.design.aurora",
  kintsugi: "brain.design.kintsugi",
};

export const DESIGN_SHOWS: Record<BrainDesign, MessageKey> = {
  standard: "brain.designShows.standard",
  blueprint: "brain.designShows.blueprint",
  neon: "brain.designShows.neon",
  ink: "brain.designShows.ink",
  biolume: "brain.designShows.biolume",
  terminal: "brain.designShows.terminal",
  thermal: "brain.designShows.thermal",
  aurora: "brain.designShows.aurora",
  kintsugi: "brain.designShows.kintsugi",
};
