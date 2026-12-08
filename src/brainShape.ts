// The names of the second brain's shapes (ADR 0040, "Shapes"), kept apart from their layouts
// (brainShapes.ts) so the settings can name and parse a shape without loading any of that code.

import type { MessageKey } from "./i18n";

export const BRAIN_SHAPES = [
  "brain",
  "galaxy",
  "tree",
  "sphere",
  "helix",
  "nebula",
  "city",
  "solar",
  "coral",
  "mycelium",
  "crystal",
  "constellations",
  "atom",
  "swarm",
] as const;
export type BrainShape = (typeof BRAIN_SHAPES)[number];

/** The shape of a project until the person picks another. */
export const DEFAULT_SHAPE: BrainShape = "brain";

/** A stored or unknown value as a shape; anything unknown is the brain. */
export function parseBrainShape(value: unknown): BrainShape {
  return BRAIN_SHAPES.find((shape) => shape === value) ?? DEFAULT_SHAPE;
}

/** What the person reads for each shape: its name, and what it shows. */
export const SHAPE_NAMES: Record<BrainShape, MessageKey> = {
  brain: "brain.shape.brain",
  galaxy: "brain.shape.galaxy",
  tree: "brain.shape.tree",
  sphere: "brain.shape.sphere",
  helix: "brain.shape.helix",
  nebula: "brain.shape.nebula",
  city: "brain.shape.city",
  solar: "brain.shape.solar",
  coral: "brain.shape.coral",
  mycelium: "brain.shape.mycelium",
  crystal: "brain.shape.crystal",
  constellations: "brain.shape.constellations",
  atom: "brain.shape.atom",
  swarm: "brain.shape.swarm",
};

export const SHAPE_SHOWS: Record<BrainShape, MessageKey> = {
  brain: "brain.shows.brain",
  galaxy: "brain.shows.galaxy",
  tree: "brain.shows.tree",
  sphere: "brain.shows.sphere",
  helix: "brain.shows.helix",
  nebula: "brain.shows.nebula",
  city: "brain.shows.city",
  solar: "brain.shows.solar",
  coral: "brain.shows.coral",
  mycelium: "brain.shows.mycelium",
  crystal: "brain.shows.crystal",
  constellations: "brain.shows.constellations",
  atom: "brain.shows.atom",
  swarm: "brain.shows.swarm",
};
