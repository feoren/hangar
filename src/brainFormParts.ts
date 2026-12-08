// Parts the later shapes of the second brain share (ADR 0040, "Shapes"): how active a file or a
// folder is, a ball of points packed around a spot, and dust drawn from the project itself (a
// city's buildings, a solar system's orbits, a constellation's lines). Pure and deterministic,
// tested through brainShapes.test.ts and brainFormParts.test.ts.

import type { Neuron, Synapse } from "./brain";
import { DUST_COUNT, GOLDEN, type Speck, type TreeOrder } from "./brainForms";
import type { Vec3 } from "./brainLayout";

/** Where each neuron stands among the siblings it is counted with, and how many each parent has. */
export interface SiblingSlots {
  /** Place among the counted children of its parent, by neuron; 0 for neurons not counted. */
  slot: Int32Array;
  /** Number of counted children, by parent neuron. */
  size: Int32Array;
}

/**
 * Each neuron's place among its parent's children that `counts` (folders, or files and notes), in
 * the tree order, for all parents in one pass: linear, where a filter and an index search per
 * neuron would be quadratic in a folder of many files.
 */
export function siblingSlots(
  neurons: readonly Neuron[],
  order: TreeOrder,
  counts: (kind: Neuron["kind"]) => boolean,
): SiblingSlots {
  const slot = new Int32Array(neurons.length);
  const size = new Int32Array(neurons.length);
  for (const [parent, children] of order.children.entries()) {
    let next = 0;
    for (const child of children) {
      const neuron = neurons[child];
      if (neuron === undefined || !counts(neuron.kind)) continue;
      slot[child] = next;
      next += 1;
    }
    size[parent] = next;
  }
  return { slot, size };
}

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
