// Parts the later shapes of the second brain share (ADR 0040, "Shapes"): how active a file or a
// folder is, a ball of points packed around a spot, and dust drawn from the project itself (a
// city's buildings, a solar system's orbits, a constellation's lines). Pure and deterministic,
// tested through brainShapes.test.ts and brainFormParts.test.ts.

import type { Neuron, Synapse } from "./brain";
import { DUST_COUNT, GOLDEN, SPHERE_RADIUS, turnZ, type Speck } from "./brainForms";
import type { BendRule } from "./brainGlide";
import { bendOf, type BrainLayout, type Vec3 } from "./brainLayout";
import { scaleMotion } from "./brainOrbits";
import type { BrainShape } from "./brainShape";

/**
 * The newest time below each neuron: a file's own `time`, a folder's newest among all files below
 * it; `-1` where nothing is known. Folders come before what they hold, so one backward walk adds
 * children before parents.
 */
export function newestBelow(neurons: readonly Neuron[]): number[] {
  const newest = neurons.map((neuron) => (neuron.kind === "dir" ? -1 : (neuron.time ?? -1)));
  for (let index = neurons.length - 1; index > 0; index -= 1) {
    const parent = neurons[index]?.parent ?? -1;
    if (parent >= 0) newest[parent] = Math.max(newest[parent] ?? -1, newest[index] ?? -1);
  }
  return newest;
}

/** Links and shared commits per neuron (the folder synapses left out). */
export function linkCounts(count: number, synapses: readonly Synapse[]): number[] {
  const counts = new Array<number>(count).fill(0);
  for (const synapse of synapses) {
    if (synapse.kind === "tree") continue;
    counts[synapse.from] = (counts[synapse.from] ?? 0) + 1;
    counts[synapse.to] = (counts[synapse.to] ?? 0) + 1;
  }
  return counts;
}

/** A file without a known time counts as this recent: low, but not flat on the ground. */
const UNKNOWN_RECENCY = 0.15;

/**
 * How active each file is, from 0 (old, alone) to 1 (newest, most connected): three parts how
 * recently it changed among the project's files (its rank, so one old history does not flatten
 * the rest), two parts how many links and shared commits it has. Folders get 0. The backend sends
 * no file sizes, so activity is what a building's height and a planet's orbit can follow.
 */
export function activity(neurons: readonly Neuron[], synapses: readonly Synapse[]): number[] {
  const timed: { index: number; time: number }[] = [];
  for (const [index, neuron] of neurons.entries()) {
    if (neuron.kind !== "dir" && neuron.time !== null) timed.push({ index, time: neuron.time });
  }
  timed.sort((a, b) => a.time - b.time || a.index - b.index);
  const recency = new Array<number>(neurons.length).fill(UNKNOWN_RECENCY);
  for (const [rank, entry] of timed.entries()) {
    recency[entry.index] = timed.length === 1 ? 1 : rank / (timed.length - 1);
  }
  const links = linkCounts(neurons.length, synapses);
  const most = Math.max(0, ...links);
  return neurons.map((neuron, index) => {
    if (neuron.kind === "dir") return 0;
    const linked = most > 0 ? Math.log1p(links[index] ?? 0) / Math.log1p(most) : 0;
    return Math.min(1, Math.max(0, 0.6 * (recency[index] ?? 0) + 0.4 * linked));
  });
}

/** `count` points packed into a ball of `radius` around `center`, densest in the middle. */
export function packBall(center: Vec3, count: number, radius: number): Vec3[] {
  const points: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    // A golden spiral on shells that grow with the cube root: even, and the same every time.
    const share = (index + 0.5) / Math.max(1, count);
    const r = radius * Math.cbrt(share);
    const y = 1 - 2 * ((index * 0.6180339887) % 1);
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const turn = index * GOLDEN;
    points.push([
      center[0] + Math.cos(turn) * ring * r,
      center[1] + y * r,
      center[2] + Math.sin(turn) * ring * r,
    ]);
  }
  return points;
}

/** Specks as the flat array a scene draws (x, y, z, size), exactly `count` of them, topped up. */
export function dustArray(specks: readonly Speck[], count: number = DUST_COUNT): Float32Array {
  const cloud = new Float32Array(count * 4);
  if (specks.length === 0) return cloud;
  for (let index = 0; index < count; index += 1) {
    const speck = specks[index] ?? specks[index % specks.length];
    if (speck === undefined) continue;
    cloud[index * 4] = speck.point[0];
    cloud[index * 4 + 1] = speck.point[1];
    cloud[index * 4 + 2] = speck.point[2];
    cloud[index * 4 + 3] = speck.scale;
  }
  return cloud;
}

/** A line of dust from `a` to `b`: `count` specks spaced evenly, a little off the exact line. */
export function lineSpecks(
  a: Vec3,
  b: Vec3,
  count: number,
  scale: number,
  random: () => number,
  jitter = 0,
): Speck[] {
  const specks: Speck[] = [];
  for (let index = 0; index < count; index += 1) {
    const t = (index + 0.5) / count;
    specks.push({
      point: [
        a[0] + (b[0] - a[0]) * t + (random() - 0.5) * jitter,
        a[1] + (b[1] - a[1]) * t + (random() - 0.5) * jitter,
        a[2] + (b[2] - a[2]) * t + (random() - 0.5) * jitter,
      ],
      scale: scale * (0.8 + random() * 0.4),
    });
  }
  return specks;
}

/**
 * Hands `budget` specks to parts by weight: each part gets its share rounded down, the largest
 * remainders one more, and none more than `cap`. Parts of weight 0 get none.
 */
export function shareOut(weights: readonly number[], budget: number, cap = Infinity): number[] {
  const total = weights.reduce((sum, weight) => sum + Math.max(0, weight), 0);
  if (total <= 0 || budget <= 0) return weights.map(() => 0);
  const ideal = weights.map((weight) => (Math.max(0, weight) / total) * budget);
  const counts = ideal.map((value) => Math.min(cap, Math.floor(value)));
  let left = budget - counts.reduce((sum, value) => sum + value, 0);
  const order = ideal
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    if ((weights[index] ?? 0) <= 0 || (counts[index] ?? 0) >= cap) continue;
    counts[index] = (counts[index] ?? 0) + 1;
    left -= 1;
  }
  return counts;
}

/** Points on a circle of `radius` around `center` in the plane spanned by `a` and `b`. */
export function circlePoint(center: Vec3, a: Vec3, b: Vec3, radius: number, angle: number): Vec3 {
  const c = Math.cos(angle) * radius;
  const s = Math.sin(angle) * radius;
  return [
    center[0] + a[0] * c + b[0] * s,
    center[1] + a[1] * c + b[1] * s,
    center[2] + a[2] * c + b[2] * s,
  ];
}

/** A dust cloud as specks again, `count` of them, repeating the cloud if it is shorter. */
export function fromCloud(cloud: Float32Array, count: number): Speck[] {
  const total = Math.max(1, Math.floor(cloud.length / 4));
  const specks: Speck[] = [];
  for (let index = 0; index < count; index += 1) {
    const at = (index % total) * 4;
    specks.push({
      point: [cloud[at] ?? 0, cloud[at + 1] ?? 0, cloud[at + 2] ?? 0],
      scale: cloud[at + 3] ?? 1,
    });
  }
  return specks;
}

/**
 * A drawing's dust per shape: x, y, z and the size factor of `count` specks, the same for every
 * project (so even a small one reads as its shape). Cached; do not change the result.
 */
export function dustOf(
  specksFor: (shape: BrainShape, count: number) => readonly Speck[],
): (shape: BrainShape, count?: number) => Float32Array {
  const known = new Map<string, Float32Array>();
  return (shape, count = DUST_COUNT) => {
    const key = `${shape}:${String(count)}`;
    const cached = known.get(key);
    if (cached !== undefined) return cached;
    const specks = specksFor(shape, count);
    const cloud = new Float32Array(count * 4);
    for (let index = 0; index < count; index += 1) {
      // A sampler that came up short is topped up by repeating its first specks.
      const speck = specks[index] ?? specks[index % Math.max(1, specks.length)];
      if (speck === undefined) continue;
      cloud.set([speck.point[0], speck.point[1], speck.point[2], speck.scale], index * 4);
    }
    known.set(key, cloud);
    return cloud;
  };
}

// ---------------------------------------------------------------------------------------------
// The frame and the arcs every shape has, in both drawings

/**
 * The frame every shape stays inside, so the camera's distance (fitDistance) and the minimap need
 * no knowledge of the shape: neurons within this radius of the vertical axis and this far up or
 * down. The brain itself is a little shorter than this in both directions.
 */
export const SHAPE_RADIUS = 0.95;
export const SHAPE_HEIGHT = 0.75;

/**
 * Brings every position (and the layout's own dust) back into the frame, scaled about the middle by
 * one factor so they stay with its neurons; never enlarges. `more` is what else has to fit in (a
 * body's points as values and their stride). Returns the factor.
 */
export function keepInside(
  layout: BrainLayout,
  more: readonly (readonly [Float32Array, number])[] = [],
): number {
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
  for (const [values, stride] of more) measure(values, stride);
  const scale = Math.min(1, wide > 0 ? SHAPE_RADIUS / wide : 1, tall > 0 ? SHAPE_HEIGHT / tall : 1);
  if (scale >= 1) return 1;
  for (let index = 0; index < layout.positions.length; index += 1) {
    layout.positions[index] = (layout.positions[index] ?? 0) * scale;
  }
  // A turning disc's core is a distance: it shrinks with the layout, so the dust keeps turning with
  // its neurons. Moons circle their planet by index, so they need nothing.
  if (layout.motion !== undefined) scaleMotion(layout.motion, scale);
  const dust = layout.dust;
  if (dust === undefined) return scale;
  for (let index = 0; index < dust.length; index += 1) {
    // Every fourth value is a speck's size, not a place.
    if (index % 4 !== 3) dust[index] = (dust[index] ?? 0) * scale;
  }
  return scale;
}

/**
 * The arc of a synapse for `shape`: through the brain like fibres, along the arms and through the
 * bulge of a galaxy, straight along the branches of a tree, over the surface of a sphere, across
 * the axis like the rungs of a helix, loosely in a nebula, over the roofs of a city, straight in a
 * sky of constellations.
 */
export function arcOf(shape: BrainShape): BendRule {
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

// ---------------------------------------------------------------------------------------------
// The solar system's orbits

/** The plane of the orbits leans toward the camera, so the default view looks onto it. */
export const SOLAR_TILT = 0.55;
/**
 * A planet's turn in radians per second at `PLANET_AT` from the sun; others go by Kepler's third
 * law (rate by the orbit's radius to the power -1.5), so the innermost takes about a minute and a
 * quarter per orbit and the outermost about seven: alive, never hectic.
 */
const PLANET_RATE = 0.06;
const PLANET_AT = 0.3;
/** Moons turn round their planet as one slow disc: a full turn in about 50 seconds. */
export const MOON_SPIN = 0.125;
/** The sun turns about itself, its files and its glow alike: a full turn in about two minutes. */
export const SUN_SPIN = 0.05;

/** The axis an orbit turns about: the normal of its plane, tilted as `onOrbit` tilts the plane. */
export function orbitAxis(orbit: Orbit): Vec3 {
  return turnZ([0, Math.cos(orbit.incline), Math.sin(orbit.incline)], SOLAR_TILT);
}

/** How fast a planet on an orbit of `radius` circles the sun. */
export function planetRate(radius: number): number {
  return PLANET_RATE * (PLANET_AT / Math.max(0.05, radius)) ** 1.5;
}

export interface Orbit {
  radius: number;
  /** A slight tilt of the orbit against the others, about the x axis. */
  incline: number;
}

export function onOrbit(orbit: Orbit, angle: number, up = 0): Vec3 {
  const c = Math.cos(orbit.incline);
  const s = Math.sin(orbit.incline);
  const x = Math.cos(angle) * orbit.radius;
  const z = Math.sin(angle) * orbit.radius;
  return turnZ([x, up * c - z * s, up * s + z * c], SOLAR_TILT);
}

/** The top level folders from the most active (the newest change below it) to the least. */
export function byActivity(
  neurons: readonly Neuron[],
  tops: readonly number[],
  sizes: readonly number[],
) {
  const newest = newestBelow(neurons);
  return [...tops].sort(
    (a, b) => (newest[b] ?? -1) - (newest[a] ?? -1) || (sizes[b] ?? 0) - (sizes[a] ?? 0) || a - b,
  );
}
