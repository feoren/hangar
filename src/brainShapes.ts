// The shapes the second brain can take (ADR 0040, "Shapes"). A shape decides only where the
// neurons, the cores and the dust sit and how the synapses arc; the synapses themselves, the
// impulses, the minimap and the live activity are the same in every shape. The brain keeps its
// own layout (brainLayout.ts); the other five live in brainForms.ts. Pure, tested in
// brainShapes.test.ts.

import type { Neuron, Synapse } from "./brain";
import { BRAIN_SHAPES, DEFAULT_SHAPE, parseBrainShape, type BrainShape } from "./brainShape";
import {
  bendOf,
  corePositions,
  dustPoints,
  layoutBrain,
  type BrainLayout,
  type Vec3,
} from "./brainLayout";
import {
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

export { BRAIN_SHAPES, DEFAULT_SHAPE, parseBrainShape, type BrainShape };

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
};

/** Dust specks a scene draws; the same count in every shape lets two shapes blend index by index. */
export const DUST_COUNT = 2200;

/** How long the neurons glide from one shape into the next. */
export const MORPH_SECONDS = 0.9;

/** Brings every position back into the frame, scaled about the middle; never enlarges. */
function keepInside(positions: Float32Array): void {
  let wide = 0;
  let tall = 0;
  for (let index = 0; index < positions.length; index += 3) {
    wide = Math.max(wide, Math.hypot(positions[index] ?? 0, positions[index + 2] ?? 0));
    tall = Math.max(tall, Math.abs(positions[index + 1] ?? 0));
  }
  const scale = Math.min(1, wide > 0 ? SHAPE_RADIUS / wide : 1, tall > 0 ? SHAPE_HEIGHT / tall : 1);
  if (scale >= 1) return;
  for (let index = 0; index < positions.length; index += 1) {
    positions[index] = (positions[index] ?? 0) * scale;
  }
}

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
  const layout =
    shape === "galaxy"
      ? layoutGalaxy(neurons, synapses, seed)
      : shape === "tree"
        ? layoutTree(neurons, synapses, seed)
        : shape === "sphere"
          ? layoutSphere(neurons)
          : shape === "helix"
            ? layoutHelix(neurons, synapses, seed)
            : layoutNebula(neurons, synapses, seed);
  keepInside(layout.positions);
  return layout;
}

/** Where the cores of `count` sessions float in `shape`. */
export function shapeCores(shape: BrainShape, count: number): Vec3[] {
  switch (shape) {
    case "brain":
      return corePositions(count);
    case "galaxy":
      return galaxyCores(count);
    case "tree":
      return treeCores(count);
    case "sphere":
      return sphereCores(count);
    case "helix":
      return helixCores(count);
    case "nebula":
      return nebulaCores(count);
  }
}

const DUSTS: Record<Exclude<BrainShape, "brain">, Dust> = {
  galaxy: galaxyDust,
  tree: treeDust,
  sphere: sphereDust,
  helix: helixDust,
  nebula: nebulaDust,
};

const dustCache = new Map<string, Float32Array>();

/**
 * The dust of `shape`: x, y, z and the size factor of `count` specks, the same for every project
 * (so even a small one reads as its shape). Cached; do not change the result.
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
 * the axis like the rungs of a helix, loosely in a nebula.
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
