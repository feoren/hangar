// The shapes the second brain can take (ADR 0040, "Shapes"). A shape decides only where the
// neurons, the cores and the dust sit and how the synapses arc; the synapses themselves, the
// impulses, the minimap and the live activity are the same in every shape. The brain keeps its
// own layout (brainLayout.ts); the galaxy, tree, sphere, helix and nebula live in brainForms.ts,
// the city, crystal and atom in brainFormsBuilt.ts, the coral reef, mycelium and swarm in
// brainFormsLiving.ts, the solar system and the constellations in brainFormsSky.ts. Pure, tested
// in brainShapes.test.ts.

import type { Neuron, Synapse } from "./brain";
import { BRAIN_SHAPES, DEFAULT_SHAPE, parseBrainShape, type BrainShape } from "./brainShape";
import { scaleMotion } from "./brainOrbits";
import {
  bendOf,
  corePositions,
  dustPoints,
  layoutBrain,
  type BrainLayout,
  type Vec3,
} from "./brainLayout";
import {
  DUST_COUNT,
  galaxyCores,
  galaxyDust,
  helixCores,
  helixDust,
  layoutGalaxy,
  layoutHelix,
  layoutNebula,
  layoutSphere,
  layoutTree,
  nebulaCores,
  nebulaDust,
  SPHERE_RADIUS,
  sphereCores,
  sphereDust,
  treeCores,
  treeDust,
  type Dust,
} from "./brainForms";
import {
  atomCores,
  atomDust,
  cityCores,
  cityDust,
  crystalCores,
  crystalDust,
  layoutAtom,
  layoutCity,
  layoutCrystal,
} from "./brainFormsBuilt";
import {
  coralCores,
  coralDust,
  layoutCoral,
  layoutMycelium,
  layoutSwarm,
  myceliumCores,
  myceliumDust,
  swarmCores,
  swarmDust,
} from "./brainFormsLiving";
import {
  constellationsCores,
  constellationsDust,
  layoutConstellations,
  layoutSolar,
  solarCores,
  solarDust,
} from "./brainFormsSky";

export { BRAIN_SHAPES, DEFAULT_SHAPE, DUST_COUNT, parseBrainShape, type BrainShape };

/**
 * The frame every shape stays inside, so the camera's distance (fitDistance) and the minimap need
 * no knowledge of the shape: neurons within this radius of the vertical axis and this far up or
 * down. The brain itself is a little shorter than this in both directions.
 */
export const SHAPE_RADIUS = 0.95;
export const SHAPE_HEIGHT = 0.75;

/**
 * How much further back the minimap's camera stands for each shape: it looks closer than the big
 * view on purpose so the brain fills its small frame, but a galaxy's wide disc or a sphere would
 * be cut off at the same distance.
 */
export const MINI_SCALE: Record<BrainShape, number> = {
  brain: 1,
  galaxy: 1.2,
  tree: 1,
  sphere: 1.2,
  helix: 1.12,
  nebula: 1.04,
  city: 1.1,
  solar: 1.15,
  coral: 1.14,
  mycelium: 1.15,
  crystal: 1.08,
  constellations: 1.15,
  atom: 1.1,
  swarm: 1.08,
};

/** How long the neurons glide from one shape into the next. */
export const MORPH_SECONDS = 0.9;

/**
 * Brings every position (and the layout's own dust) back into the frame, scaled about the middle
 * by one factor so the dust stays with its neurons; never enlarges.
 */
function keepInside(layout: BrainLayout): void {
  let wide = 0;
  let tall = 0;
  const measure = (values: Float32Array, stride: number) => {
    for (let index = 0; index + 2 < values.length; index += stride) {
      wide = Math.max(wide, Math.hypot(values[index] ?? 0, values[index + 2] ?? 0));
      tall = Math.max(tall, Math.abs(values[index + 1] ?? 0));
    }
  };
  measure(layout.positions, 3);
  if (layout.dust !== undefined) measure(layout.dust, 4);
  const scale = Math.min(1, wide > 0 ? SHAPE_RADIUS / wide : 1, tall > 0 ? SHAPE_HEIGHT / tall : 1);
  if (scale >= 1) return;
  for (let index = 0; index < layout.positions.length; index += 1) {
    layout.positions[index] = (layout.positions[index] ?? 0) * scale;
  }
  // A turning disc's core is a distance: it shrinks with the layout, so the dust keeps turning with
  // its neurons. Moons circle their planet by index, so they need nothing.
  if (layout.motion !== undefined) scaleMotion(layout.motion, scale);
  const dust = layout.dust;
  if (dust === undefined) return;
  for (let index = 0; index < dust.length; index += 1) {
    // Every fourth value is a speck's size, not a place.
    if (index % 4 !== 3) dust[index] = (dust[index] ?? 0) * scale;
  }
}

type Layouter = (
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
) => BrainLayout;

const LAYOUTS: Record<Exclude<BrainShape, "brain">, Layouter> = {
  galaxy: layoutGalaxy,
  tree: layoutTree,
  sphere: (neurons) => layoutSphere(neurons),
  helix: layoutHelix,
  nebula: layoutNebula,
  city: layoutCity,
  solar: layoutSolar,
  coral: layoutCoral,
  mycelium: layoutMycelium,
  crystal: layoutCrystal,
  constellations: layoutConstellations,
  atom: layoutAtom,
  swarm: layoutSwarm,
};

/**
 * Lays out the neurons (in the order brain.ts keeps) in `shape`; `seed` (the project's folder)
 * makes each project's layout its own and stable. The same input always gives the same positions.
 */
export function layoutShape(
  shape: BrainShape,
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  if (shape === "brain") return layoutBrain(neurons, synapses, seed);
  const layout = LAYOUTS[shape](neurons, synapses, seed);
  keepInside(layout);
  return layout;
}

const CORES: Record<BrainShape, (count: number) => Vec3[]> = {
  brain: corePositions,
  galaxy: galaxyCores,
  tree: treeCores,
  sphere: sphereCores,
  helix: helixCores,
  nebula: nebulaCores,
  city: cityCores,
  solar: solarCores,
  coral: coralCores,
  mycelium: myceliumCores,
  crystal: crystalCores,
  constellations: constellationsCores,
  atom: atomCores,
  swarm: swarmCores,
};

/** Where the cores of `count` sessions float in `shape`. */
export function shapeCores(shape: BrainShape, count: number): Vec3[] {
  return CORES[shape](count);
}

const DUSTS: Record<Exclude<BrainShape, "brain">, Dust> = {
  galaxy: galaxyDust,
  tree: treeDust,
  sphere: sphereDust,
  helix: helixDust,
  nebula: nebulaDust,
  city: cityDust,
  solar: solarDust,
  coral: coralDust,
  mycelium: myceliumDust,
  crystal: crystalDust,
  constellations: constellationsDust,
  atom: atomDust,
  swarm: swarmDust,
};

const dustCache = new Map<string, Float32Array>();

/**
 * The dust of `shape`: x, y, z and the size factor of `count` specks, the same for every project
 * (so even a small one reads as its shape). Cached; do not change the result. Shapes that draw
 * their dust from the project (`BrainLayout.dust`) use this one for the still picture only.
 */
export function shapeDust(shape: BrainShape, count: number = DUST_COUNT): Float32Array {
  const key = `${shape}:${String(count)}`;
  const known = dustCache.get(key);
  if (known !== undefined) return known;
  const specks = shape === "brain" ? dustPoints(count) : DUSTS[shape](count);
  const cloud = new Float32Array(count * 4);
  for (let index = 0; index < count; index += 1) {
    // A sampler that came up short is topped up by repeating its first specks.
    const speck = specks[index] ?? specks[index % Math.max(1, specks.length)];
    if (speck === undefined) continue;
    cloud.set([speck.point[0], speck.point[1], speck.point[2], speck.scale], index * 4);
  }
  dustCache.set(key, cloud);
  return cloud;
}

/** How strongly a synapse bends toward the middle (negative: away from it). */
export type BendRule = (kind: Synapse["kind"] | "thought", length: number) => number;

/**
 * The arc of a synapse for `shape`: through the brain like fibres, along the arms and through the
 * bulge of a galaxy, straight along the branches of a tree, over the surface of a sphere, across
 * the axis like the rungs of a helix, loosely in a nebula, over the roofs of a city, straight in a
 * sky of constellations.
 */
export function bendFor(shape: BrainShape): BendRule {
  switch (shape) {
    case "brain":
      return bendOf;
    case "galaxy":
      return (kind, length) =>
        kind === "tree" ? 0.03 : kind === "thought" ? -0.1 : Math.min(0.6, 0.22 + length * 0.35);
    case "tree":
      return (kind, length) =>
        kind === "tree" ? 0 : kind === "thought" ? -0.08 : Math.min(0.45, 0.12 + length * 0.25);
    case "sphere":
      return (kind, length) => {
        if (kind === "tree") return 0;
        if (kind === "thought") return -0.05;
        // Both ends lie on the shell: the arc runs just above it instead of cutting through.
        const half = Math.min(0.97, length / (2 * SPHERE_RADIUS));
        const cosine = Math.sqrt(1 - half * half);
        return Math.max(-2.4, 2 * (1 - 1.05 / cosine));
      };
    case "helix":
      return (kind, length) =>
        kind === "tree" ? 0.02 : kind === "thought" ? -0.08 : Math.min(0.5, 0.15 + length * 0.3);
    case "nebula":
      return (kind, length) =>
        kind === "tree"
          ? 0.04
          : kind === "thought"
            ? -0.1
            : kind === "together"
              ? 0.08 + length * 0.2
              : 0.14 + length * 0.2;
    case "city":
      // Links bow over the roofs like bridges; a quarter's lines run straight to its buildings.
      return (kind, length) =>
        kind === "tree" ? 0 : kind === "thought" ? -0.06 : Math.min(0.5, 0.22 + length * 0.3);
    case "solar":
    case "atom":
      return (kind, length) =>
        kind === "tree" ? 0 : kind === "thought" ? -0.06 : Math.min(0.45, 0.15 + length * 0.25);
    case "coral":
    case "mycelium":
      return (kind, length) =>
        kind === "tree" ? 0.02 : kind === "thought" ? -0.08 : Math.min(0.4, 0.12 + length * 0.22);
    case "crystal":
      return (kind, length) =>
        kind === "tree" ? 0 : kind === "thought" ? -0.05 : Math.min(0.5, 0.2 + length * 0.3);
    case "constellations":
      // Flat in the sky: straight lines, as a star chart draws them.
      return (kind, length) =>
        kind === "thought" ? -0.04 : kind === "tree" ? 0 : Math.min(0.2, 0.05 + length * 0.1);
    case "swarm":
      return (kind, length) =>
        kind === "tree" ? 0.03 : kind === "thought" ? -0.1 : Math.min(0.45, 0.12 + length * 0.25);
  }
}

/** The arcs of two rules mixed, `t` from 0 (the first) to 1 (the second), on the glide's curve. */
export function blendBend(from: BendRule, to: BendRule, t: number): BendRule {
  const own = ease(t);
  return (kind, length) => from(kind, length) * (1 - own) + to(kind, length) * own;
}

/** A glide's progress after `seconds` more, from 0 to 1 and never beyond. */
export function advanceMorph(t: number, seconds: number): number {
  return Math.min(1, Math.max(0, t) + Math.max(0, seconds) / MORPH_SECONDS);
}

function ease(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5 ? 4 * clamped ** 3 : 1 - (-2 * clamped + 2) ** 3 / 2;
}

/** Share of the glide by which the neurons start apart, so the cloud flows and does not slide. */
const STAGGER = 0.35;

/**
 * `out` = the positions `from` and `to` mixed at `t` (0..1), each neuron on its own slight delay
 * so the swarm flows into the new shape. `t` 0 is `from`, 1 is `to` exactly.
 */
export function blendPositions(
  from: Float32Array,
  to: Float32Array,
  t: number,
  out: Float32Array,
): void {
  const items = Math.floor(Math.min(from.length, to.length, out.length) / 3);
  for (let index = 0; index < items; index += 1) {
    const delay = ((index * 0.6180339887) % 1) * STAGGER;
    const own = ease((t - delay) / (1 - STAGGER));
    for (let axis = 0; axis < 3; axis += 1) {
      const a = from[index * 3 + axis] ?? 0;
      const b = to[index * 3 + axis] ?? 0;
      out[index * 3 + axis] = a + (b - a) * own;
    }
  }
}

/** The same for dust clouds (x, y, z, size per speck). */
export function blendDust(
  from: Float32Array,
  to: Float32Array,
  t: number,
  out: Float32Array,
): void {
  const items = Math.floor(Math.min(from.length, to.length, out.length) / 4);
  for (let index = 0; index < items; index += 1) {
    const delay = ((index * 0.7548776662) % 1) * STAGGER;
    const own = ease((t - delay) / (1 - STAGGER));
    for (let axis = 0; axis < 4; axis += 1) {
      const a = from[index * 4 + axis] ?? 0;
      const b = to[index * 4 + axis] ?? 0;
      out[index * 4 + axis] = a + (b - a) * own;
    }
  }
}

/** One speck of a shape's still picture: a place in a square from -1 to 1, a size and a depth. */
export interface PreviewSpeck {
  x: number;
  y: number;
  /** 0.4 to 1.6, relative to the others. */
  size: number;
  /** 0 far, 1 near. */
  depth: number;
}

/**
 * About `count` specks of the shape's dust seen from the big view's default side, far ones first,
 * for a small still picture in the settings (no second WebGL context). The same turn as the
 * camera's start: yaw 1.2, pitch 0.16.
 */
export function previewSpecks(shape: BrainShape, count: number = 260): PreviewSpeck[] {
  const dust = shapeDust(shape);
  const total = Math.floor(dust.length / 4);
  const step = Math.max(1, Math.floor(total / count));
  const yaw = 1.2;
  const pitch = 0.16;
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const specks: PreviewSpeck[] = [];
  for (let index = 0; index < total; index += step) {
    const x = dust[index * 4] ?? 0;
    const y = dust[index * 4 + 1] ?? 0;
    const z = dust[index * 4 + 2] ?? 0;
    const across = cy * x + sy * z;
    const up = sp * sy * x + cp * y - sp * cy * z;
    const near = -cp * sy * x + sp * y + cp * cy * z;
    specks.push({
      x: across,
      y: -up,
      size: 0.4 + 1.2 * Math.min(1, Math.max(0, ((dust[index * 4 + 3] ?? 1) - 0.4) / 1.2)),
      depth: Math.min(1, Math.max(0, (near + 1) / 2)),
    });
  }
  return specks.sort((a, b) => a.depth - b.depth);
}
