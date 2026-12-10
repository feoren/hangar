// The five shapes besides the brain (ADR 0040, "Shapes"): where each neuron sits in a galaxy, a
// tree, a sphere, a double helix and a nebula, plus the dust that gives each its silhouette. Pure
// and deterministic (seeded by the paths), so a project looks the same every time; tested in
// brainShapes.test.ts. brainShapes.ts picks among them and keeps every shape inside the same
// frame, so the camera, the picking and the minimap need to know nothing about the shape.

import type { Neuron, Synapse } from "./brain";
import {
  hashText,
  relax,
  seededRandom,
  type BrainLayout,
  type Region,
  type Vec3,
} from "./brainLayout";
import { stillMotion, turnWithDisc, type DiscSpin } from "./brainOrbits";

export const TAU = Math.PI * 2;
export const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** One dust point: where it lies and how large it is drawn relative to the others. */
export interface Speck {
  point: Vec3;
  scale: number;
}

/** A shape's dust: `count` specks in a fixed order, so two shapes' dust can blend index by index. */
export type Dust = (count: number) => Speck[];

/** Dust specks a scene draws; the same count in every shape lets two shapes blend index by index. */
export const DUST_COUNT = 2200;

// ---------------------------------------------------------------------------------------------
// Shared helpers

export function randomOf(seed: string, neurons: readonly Neuron[], index: number): () => number {
  return seededRandom(hashText(`${seed}\n${neurons[index]?.path ?? ""}`));
}

/** Roughly normal in [-1.5, 1.5] with a standard deviation near 0.5. */
export function bell(random: () => number): number {
  return random() + random() + random() - 1.5;
}

export function unit(x: number, y: number, z: number): Vec3 {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

/** The neurons in the order the shapes walk them: folders first, then files, depth first. */
export interface TreeOrder {
  children: number[][];
  /** Files and notes in depth first order. */
  files: number[];
  /** A folder's files are `files[first[i]]` up to, not including, `files[last[i]]`. */
  first: number[];
  last: number[];
}

export function treeOrder(neurons: readonly Neuron[]): TreeOrder {
  const count = neurons.length;
  const children: number[][] = Array.from({ length: count }, () => []);
  for (let index = 1; index < count; index += 1) {
    const parent = neurons[index]?.parent ?? -1;
    if (parent >= 0) children[parent]?.push(index);
  }
  const files: number[] = [];
  const first: number[] = new Array<number>(count).fill(0);
  const last: number[] = new Array<number>(count).fill(0);
  // Enter and exit markers instead of recursion: a folder's span is known once it is left.
  const stack: { index: number; exit: boolean }[] = count > 0 ? [{ index: 0, exit: false }] : [];
  while (stack.length > 0) {
    const top = stack.pop();
    if (top === undefined) break;
    if (top.exit) {
      last[top.index] = files.length;
      continue;
    }
    const neuron = neurons[top.index];
    if (neuron?.kind !== "dir") {
      files.push(top.index);
      continue;
    }
    first[top.index] = files.length;
    stack.push({ index: top.index, exit: true });
    const below = children[top.index] ?? [];
    const folders = below.filter((child) => neurons[child]?.kind === "dir");
    const leaves = below.filter((child) => neurons[child]?.kind !== "dir");
    // Popped last in, first out: folders come first, in the order the backend sorted them.
    for (const child of [...leaves].reverse()) stack.push({ index: child, exit: false });
    for (const child of [...folders].reverse()) stack.push({ index: child, exit: false });
  }
  return { children, files, first, last };
}

export function emptyLayout(count: number): BrainLayout {
  return {
    positions: new Float32Array(count * 3),
    regions: new Array<Region>(count).fill(2),
  };
}

export function setPoint(positions: Float32Array, index: number, point: Vec3): void {
  positions[index * 3] = point[0];
  positions[index * 3 + 1] = point[1];
  positions[index * 3 + 2] = point[2];
}

export function pointAt(positions: Float32Array, index: number): Vec3 {
  return [positions[index * 3] ?? 0, positions[index * 3 + 1] ?? 0, positions[index * 3 + 2] ?? 0];
}

/** The file count below each folder (a file counts itself). */
export function fileCounts(neurons: readonly Neuron[], order: TreeOrder): number[] {
  return neurons.map((neuron, index) =>
    neuron.kind === "dir" ? (order.last[index] ?? 0) - (order.first[index] ?? 0) : 1,
  );
}

/** Rotates around the z axis. */
export function turnZ(point: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [point[0] * c - point[1] * s, point[0] * s + point[1] * c, point[2]];
}

/** Points evenly spread over the unit sphere, top to bottom along a golden spiral. */
export function fibonacciSphere(count: number): Vec3[] {
  const points: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const y = 1 - (2 * (index + 0.5)) / count;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const turn = index * GOLDEN;
    points.push([Math.cos(turn) * radius, y, Math.sin(turn) * radius]);
  }
  return points;
}

/** An orthonormal frame around the unit vector `d`. */
export function frameOf(d: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const a = unit(
    helper[1] * d[2] - helper[2] * d[1],
    helper[2] * d[0] - helper[0] * d[2],
    helper[0] * d[1] - helper[1] * d[0],
  );
  const b: Vec3 = [d[1] * a[2] - d[2] * a[1], d[2] * a[0] - d[0] * a[2], d[0] * a[1] - d[1] * a[0]];
  return [a, b];
}

/** Specks of a sampler, topped up by repeating when a sampler gives fewer than asked. */
export function specksOf(
  count: number,
  sample: (random: () => number) => Speck | null,
  seed: string,
): Speck[] {
  const random = seededRandom(hashText(seed));
  const specks: Speck[] = [];
  for (let attempt = 0; attempt < count * 40 && specks.length < count; attempt += 1) {
    const speck = sample(random);
    if (speck !== null) specks.push(speck);
  }
  for (let index = 0; specks.length < count && specks.length > 0; index += 1) {
    const again = specks[index];
    if (again === undefined) break;
    specks.push(again);
  }
  return specks;
}

// ---------------------------------------------------------------------------------------------
// Galaxy: the top level folders are spiral arms, the sessions sit in the bright core

const ARMS = 4;
/** How far the arms turn from the core to their tips. */
const SWEEP = 4.6;
const CORE_RADIUS = 0.12;
const GALAXY_RADIUS = 0.78;
/** The disc leans toward the camera, so the default view looks onto it, not along it. */
export const GALAXY_TILT = 0.62;

/**
 * The galaxy turns with a faster core: the bulge in about 70 seconds, the arms in about three
 * minutes. The arms turn as one pattern (as density waves do) and only sway a little tighter and
 * looser, because a truly faster inside would wind them up into rings within minutes.
 */
export const GALAXY_DISC: DiscSpin = {
  axis: turnZ([0, 1, 0], GALAXY_TILT),
  inner: 0.09,
  outer: 0.035,
  coreIn: 0.06,
  coreOut: 0.16,
  sway: 0.16,
  swayRate: TAU / 150,
  reach: GALAXY_RADIUS,
};

function armPoint(arm: number, t: number, lateral: number, lift: number): Vec3 {
  const turn = (arm * TAU) / ARMS + SWEEP * t;
  const radius = CORE_RADIUS + (GALAXY_RADIUS - CORE_RADIUS) * t ** 0.85 + lateral;
  return [Math.cos(turn) * radius, lift, Math.sin(turn) * radius];
}

/** How wide an arm is at `t`: narrow at the core, loose at the tips. */
function armWidth(t: number): number {
  return 0.014 + 0.055 * t;
}

export function layoutGalaxy(
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const sizes = fileCounts(neurons, order);
  const { positions } = layout;
  const topFolders = (order.children[0] ?? [])
    .filter((index) => neurons[index]?.kind === "dir")
    .sort((a, b) => (sizes[b] ?? 0) - (sizes[a] ?? 0) || a - b);
  // The biggest folders first, each to the arm with the fewest files so far; on an arm they
  // follow one another outward from the core.
  const arms: number[][] = Array.from({ length: ARMS }, () => []);
  const armWeight: number[] = new Array<number>(ARMS).fill(0);
  const armOf: number[] = new Array<number>(count).fill(0);
  for (const folder of topFolders) {
    let arm = 0;
    for (let k = 1; k < ARMS; k += 1) if ((armWeight[k] ?? 0) < (armWeight[arm] ?? 0)) arm = k;
    arms[arm]?.push(folder);
    armOf[folder] = arm;
    armWeight[arm] = (armWeight[arm] ?? 0) + Math.max(1, sizes[folder] ?? 0);
  }
  const span: { lo: number; hi: number }[] = new Array<{ lo: number; hi: number }>(count);
  const START = 0.1;
  for (const [arm, list] of arms.entries()) {
    let used = 0;
    const total = Math.max(1, armWeight[arm] ?? 1);
    for (const folder of list) {
      const share = Math.max(1, sizes[folder] ?? 0) / total;
      span[folder] = {
        lo: START + (1 - START) * used,
        hi: START + (1 - START) * (used + share) - 0.012,
      };
      used += share;
    }
  }
  const t: number[] = new Array<number>(count).fill(START);
  const walkRank: number[] = new Array<number>(count).fill(0);
  for (const [rank, file] of order.files.entries()) walkRank[file] = rank;
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron === undefined) continue;
    const top = ancestorBelowRoot(neurons, index);
    if (neuron.kind !== "dir") {
      const rand = randomOf(seed, neurons, index);
      if (top === index) {
        // A file in the project's own folder: part of the bulge, like the root's near neighbors.
        const d = unit(bell(rand), bell(rand) * 0.6, bell(rand));
        const radius = 0.05 + rand() * 0.16;
        setPoint(positions, index, [d[0] * radius, d[1] * radius * 0.7, d[2] * radius]);
        continue;
      }
      const own = span[top];
      const folderFirst = order.first[top] ?? 0;
      const folderCount = Math.max(1, (order.last[top] ?? 0) - folderFirst);
      const rank = (walkRank[index] ?? 0) - folderFirst;
      const u = (rank + 0.5) / folderCount;
      const along = (own?.lo ?? START) + u * ((own?.hi ?? 1) - (own?.lo ?? START));
      t[index] = along;
      const width = armWidth(along);
      setPoint(
        positions,
        index,
        armPoint(
          armOf[top] ?? 0,
          along,
          bell(rand) * width * 1.2,
          bell(rand) * 0.07 * (1 - 0.6 * along),
        ),
      );
    }
  }
  // Folders sit on the arm's center line where their files lie; a folder without files follows
  // its parent. Children come after parents in the index order, files first below.
  const sum: number[] = new Array<number>(count).fill(0);
  const filesBelow: number[] = new Array<number>(count).fill(0);
  for (let index = count - 1; index > 0; index -= 1) {
    const parent = neurons[index]?.parent ?? -1;
    if (parent < 0) continue;
    if (neurons[index]?.kind === "dir") {
      sum[parent] = (sum[parent] ?? 0) + (sum[index] ?? 0);
      filesBelow[parent] = (filesBelow[parent] ?? 0) + (filesBelow[index] ?? 0);
    } else if (parent !== 0) {
      sum[parent] = (sum[parent] ?? 0) + (t[index] ?? START);
      filesBelow[parent] = (filesBelow[parent] ?? 0) + 1;
    }
  }
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron?.kind !== "dir") continue;
    const top = ancestorBelowRoot(neurons, index);
    const own = filesBelow[index] ?? 0;
    const parentT = t[neuron.parent] ?? START;
    t[index] = own > 0 ? (sum[index] ?? 0) / own : parentT;
    const rand = randomOf(seed, neurons, index);
    setPoint(
      positions,
      index,
      armPoint(armOf[top] ?? 0, t[index] ?? START, bell(rand) * 0.012, bell(rand) * 0.02),
    );
  }
  relax(neurons, synapses, positions, layout.regions, 0.03);
  // The disc leans toward the camera; the dust leans the same way.
  const motion = stillMotion(count);
  motion.disc = GALAXY_DISC;
  motion.swayRate = GALAXY_DISC.swayRate;
  for (let index = 0; index < count; index += 1) {
    const point = tiltGalaxy(pointAt(positions, index));
    setPoint(positions, index, point);
    turnWithDisc(motion, index, GALAXY_DISC, point);
  }
  layout.motion = motion;
  return layout;
}

/** The folder just below the root that holds `index` (the neuron itself for a top level one). */
export function ancestorBelowRoot(neurons: readonly Neuron[], index: number): number {
  let at = index;
  for (let guard = 0; guard < 64; guard += 1) {
    const parent = neurons[at]?.parent ?? -1;
    if (parent <= 0) return at;
    at = parent;
  }
  return at;
}

/** Pulls a point in toward the vertical axis when it lies further out than `limit`. */
function withinWidth(point: Vec3, limit: number): Vec3 {
  const wide = Math.hypot(point[0], point[2]);
  return wide <= limit ? point : [(point[0] * limit) / wide, point[1], (point[2] * limit) / wide];
}

/** Leans a point of the flat galaxy toward the camera. */
export function tiltGalaxy(point: Vec3): Vec3 {
  return turnZ(point, GALAXY_TILT);
}

export const galaxyDust: Dust = (count) =>
  specksOf(
    count,
    (random) => {
      const pick = random();
      let point: Vec3;
      let scale = 0.5 + random() * 0.9;
      if (pick < 0.68) {
        const t = random() ** 0.75;
        const arm = Math.floor(random() * ARMS);
        point = armPoint(arm, t, bell(random) * armWidth(t) * 1.3, bell(random) * 0.05 * (1 - t));
      } else if (pick < 0.88) {
        const d = unit(bell(random), bell(random) * 0.55, bell(random));
        const radius = random() ** 1.6 * 0.2;
        point = [d[0] * radius, d[1] * radius, d[2] * radius];
        scale *= 1.2;
      } else {
        const turn = random() * TAU;
        const radius = Math.sqrt(random()) * GALAXY_RADIUS;
        point = [Math.cos(turn) * radius, bell(random) * 0.04, Math.sin(turn) * radius];
        scale *= 0.7;
      }
      return { point: withinWidth(tiltGalaxy(point), 0.86), scale };
    },
    "hangar-galaxy-dust",
  );

/** Where the cores of `count` sessions float: a small ring in the bright middle. */
export function galaxyCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.055 + 0.02 * (index % 2);
    cores.push(
      tiltGalaxy([Math.cos(turn) * radius, 0.015 * Math.sin(index * 2.1), Math.sin(turn) * radius]),
    );
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Sphere: every file on one shell, folders just inside below their files, sessions at the center

export const SPHERE_RADIUS = 0.72;
const RING_TILT = 0.4;

/**
 * Hands the shell's points to the files in their depth first order by halving both: the files by
 * count, the points by their longest extent, so a folder's files fill one compact patch.
 */
export function assignPatches(points: readonly Vec3[]): number[] {
  const count = points.length;
  const ids = Array.from({ length: count }, (_, index) => index);
  const split = (lo: number, hi: number) => {
    if (hi - lo <= 1) return;
    let min: [number, number, number] = [Infinity, Infinity, Infinity];
    let max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let at = lo; at < hi; at += 1) {
      const point = points[ids[at] ?? 0] ?? [0, 0, 0];
      min = [Math.min(min[0], point[0]), Math.min(min[1], point[1]), Math.min(min[2], point[2])];
      max = [Math.max(max[0], point[0]), Math.max(max[1], point[1]), Math.max(max[2], point[2])];
    }
    const extent: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const axis =
      extent[0] >= extent[1] && extent[0] >= extent[2] ? 0 : extent[1] >= extent[2] ? 1 : 2;
    const part = ids.slice(lo, hi).sort((a, b) => {
      const pa = points[a]?.[axis] ?? 0;
      const pb = points[b]?.[axis] ?? 0;
      return pa - pb || a - b;
    });
    for (const [offset, id] of part.entries()) ids[lo + offset] = id;
    const mid = (lo + hi) >> 1;
    split(lo, mid);
    split(mid, hi);
  };
  split(0, count);
  return ids;
}

export function layoutSphere(neurons: readonly Neuron[]): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const shell = fibonacciSphere(order.files.length);
  const patches = assignPatches(shell);
  for (const [rank, file] of order.files.entries()) {
    const spot = shell[patches[rank] ?? 0] ?? [0, 1, 0];
    setPoint(positions, file, [
      spot[0] * SPHERE_RADIUS,
      spot[1] * SPHERE_RADIUS,
      spot[2] * SPHERE_RADIUS,
    ]);
  }
  // A folder lies below the middle of its files: the average of points on a shell is already
  // inside it, the more so the wider the folder spreads; a small one is pulled in a little more.
  for (let index = 1; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const from = order.first[index] ?? 0;
    const to = order.last[index] ?? 0;
    if (to <= from) {
      const parent = pointAt(positions, neurons[index]?.parent ?? 0);
      setPoint(positions, index, [parent[0] * 0.9, parent[1] * 0.9, parent[2] * 0.9]);
      continue;
    }
    let x = 0;
    let y = 0;
    let z = 0;
    for (let at = from; at < to; at += 1) {
      const point = pointAt(positions, order.files[at] ?? 0);
      x += point[0];
      y += point[1];
      z += point[2];
    }
    const n = to - from;
    setPoint(positions, index, [(x / n) * 0.82, (y / n) * 0.82, (z / n) * 0.82]);
  }
  return layout;
}

export const sphereDust: Dust = (count) =>
  specksOf(
    count,
    (random) => {
      if (random() < 0.24) {
        // The ring: a thin disc around the planet, tilted, wider than the shell.
        const turn = random() * TAU;
        const radius = 0.84 + Math.sqrt(random()) * 0.1;
        const flat: Vec3 = [Math.cos(turn) * radius, bell(random) * 0.012, Math.sin(turn) * radius];
        return { point: turnZ(flat, RING_TILT), scale: 0.5 + random() * 0.5 };
      }
      const u = random() * 2 - 1;
      const turn = random() * TAU;
      const r = Math.sqrt(1 - u * u);
      const d: Vec3 = [r * Math.cos(turn), u, r * Math.sin(turn)];
      // Latitude and longitude lines: the shell reads as a globe.
      const latitude = Math.abs(Math.sin(8 * Math.asin(u)));
      const longitude = Math.abs(Math.sin(6 * Math.atan2(d[2], d[0])));
      const onLine = latitude < 0.1 || longitude < 0.08;
      if (random() > (onLine ? 0.95 : 0.1)) return null;
      const radius = SPHERE_RADIUS * 1.02;
      return {
        point: [d[0] * radius, d[1] * radius, d[2] * radius],
        scale: 0.55 + random() * 0.7,
      };
    },
    "hangar-sphere-dust",
  );

/** Where the cores float: a small cluster in the middle of the sphere. */
export function sphereCores(count: number): Vec3[] {
  if (count <= 1) return count === 1 ? [[0, 0.13, 0]] : [];
  return fibonacciSphere(count).map((d): Vec3 => [d[0] * 0.17, d[1] * 0.17, d[2] * 0.17]);
}

// ---------------------------------------------------------------------------------------------
// Double helix: the time line, files by their last change, the oldest below, the newest above

/** The strands turn this often from bottom to top, however many files there are. */
const HELIX_TURNS = 3.2;
export const HELIX_RADIUS = 0.4;
const HELIX_HEIGHT = 0.6;

function strandPoint(strand: number, u: number, radial: number, turn: number): Vec3 {
  const angle = HELIX_TURNS * TAU * u + strand * Math.PI + turn;
  const radius = HELIX_RADIUS + radial;
  return [Math.cos(angle) * radius, -HELIX_HEIGHT + 2 * HELIX_HEIGHT * u, Math.sin(angle) * radius];
}

export function layoutHelix(
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const total = order.files.length;
  // Without a time first (the bottom), then oldest to newest; the walk's order keeps a folder's
  // files together where the time does not tell them apart.
  const ranked = order.files
    .map((index, walk) => ({ index, walk, time: neurons[index]?.time ?? -1 }))
    .sort((a, b) => a.time - b.time || a.walk - b.walk);
  const rankOf: number[] = new Array<number>(count).fill(0);
  for (const [rank, entry] of ranked.entries()) {
    rankOf[entry.index] = rank;
    const rand = randomOf(seed, neurons, entry.index);
    const u = (rank + 0.5) / total;
    setPoint(
      positions,
      entry.index,
      strandPoint(rank % 2, u, bell(rand) * 0.035, bell(rand) * 0.12),
    );
  }
  // The time line starts at the root, below the oldest file; a folder lies on the axis at the
  // median of its files' times, so its synapses run like the rungs of a ladder.
  setPoint(positions, 0, [0, -HELIX_HEIGHT - 0.04, 0]);
  for (let index = 1; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const from = order.first[index] ?? 0;
    const to = order.last[index] ?? 0;
    const rand = randomOf(seed, neurons, index);
    let u = 0;
    if (to > from) {
      const ranks = order.files
        .slice(from, to)
        .map((file) => rankOf[file] ?? 0)
        .sort((a, b) => a - b);
      u = ((ranks[Math.floor(ranks.length / 2)] ?? 0) + 0.5) / total;
    }
    const turn = index * GOLDEN;
    const radius = 0.03 + 0.05 * rand();
    setPoint(positions, index, [
      Math.cos(turn) * radius,
      -HELIX_HEIGHT + 2 * HELIX_HEIGHT * u,
      Math.sin(turn) * radius,
    ]);
  }
  relax(neurons, synapses, positions, layout.regions, 0.02);
  return layout;
}

export const helixDust: Dust = (count) =>
  specksOf(
    count,
    (random) => {
      const u = random();
      if (random() < 0.84) {
        return {
          point: strandPoint(random() < 0.5 ? 0 : 1, u, bell(random) * 0.03, bell(random) * 0.1),
          scale: 0.5 + random() * 0.8,
        };
      }
      // A rung: a point on the line between the two strands, at one of a few levels.
      const level = (Math.floor(u * 30) + 0.5) / 30;
      const a = strandPoint(0, level, 0, 0);
      const b = strandPoint(1, level, 0, 0);
      const m = random();
      return {
        point: [a[0] + (b[0] - a[0]) * m, a[1], a[2] + (b[2] - a[2]) * m],
        scale: 0.4 + random() * 0.5,
      };
    },
    "hangar-helix-dust",
  );

/** Where the cores float: at the top of the axis, the present. */
export function helixCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.05;
    cores.push([
      Math.cos(turn) * radius,
      HELIX_HEIGHT - 0.03 - index * 0.055,
      Math.sin(turn) * radius,
    ]);
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Tree: folders are branches, files leaves; the project's own files are the roots

/** The root of the project: the foot of the trunk. */
export const TREE_FOOT: Vec3 = [0, -0.2, 0];
/** What the crown may reach above the foot, sideways, and the roots below it. */
const CROWN_UP = 0.78;
const CROWN_SIDE = 0.9;
const ROOT_DOWN = 0.4;
const ROOT_SIDE = 0.78;

export function layoutTree(
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const sizes = fileCounts(neurons, order);
  const { positions } = layout;
  setPoint(positions, 0, TREE_FOOT);
  const dirs: Vec3[] = new Array<Vec3>(count).fill([0, 1, 0]);
  const roots: number[] = [];
  const crown: number[] = [];

  // Folders grow outward from their parent; a folder's children fan around its direction.
  const top = (order.children[0] ?? []).filter((index) => neurons[index]?.kind === "dir");
  top.sort((a, b) => (sizes[b] ?? 0) - (sizes[a] ?? 0) || a - b);
  const place = (index: number, parent: number, direction: Vec3, length: number) => {
    const from = pointAt(positions, parent);
    dirs[index] = direction;
    setPoint(positions, index, [
      from[0] + direction[0] * length,
      from[1] + direction[1] * length,
      from[2] + direction[2] * length,
    ]);
    crown.push(index);
  };
  for (const [rank, folder] of top.entries()) {
    const rand = randomOf(seed, neurons, folder);
    const turn = rank * GOLDEN + rand() * 0.4;
    // The first, biggest folders stand more upright, the later ones lean out.
    const lift = 0.62 + 0.55 * (1 - Math.min(1, rank / Math.max(1, top.length - 1)) ** 0.7);
    const direction = unit(
      Math.cos(turn) * Math.cos(lift),
      Math.sin(lift),
      Math.sin(turn) * Math.cos(lift),
    );
    place(
      folder,
      0,
      direction,
      0.22 + 0.16 * Math.sqrt((sizes[folder] ?? 1) / Math.max(1, sizes[0] ?? 1)),
    );
  }
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron?.kind !== "dir" || neuron.parent <= 0) continue;
    const siblings = (order.children[neuron.parent] ?? []).filter(
      (child) => neurons[child]?.kind === "dir",
    );
    const slot = siblings.indexOf(index);
    const rand = randomOf(seed, neurons, index);
    const parentDir = dirs[neuron.parent] ?? [0, 1, 0];
    const [a, b] = frameOf(parentDir);
    const angle = 0.5 + 0.4 * rand();
    const turn = slot * GOLDEN + rand();
    const spread = Math.sin(angle);
    const keep = Math.cos(angle);
    // A little upward pull, as plants grow toward the light.
    const direction = unit(
      parentDir[0] * keep + (a[0] * Math.cos(turn) + b[0] * Math.sin(turn)) * spread,
      parentDir[1] * keep + (a[1] * Math.cos(turn) + b[1] * Math.sin(turn)) * spread + 0.16,
      parentDir[2] * keep + (a[2] * Math.cos(turn) + b[2] * Math.sin(turn)) * spread,
    );
    place(index, neuron.parent, direction, Math.max(0.06, 0.2 * 0.8 ** (neuron.depth - 1)));
  }

  // Files: a sunflower head at the end of their folder's branch; the project's own files lie as
  // a dish below the foot: the roots.
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron === undefined || neuron.kind === "dir") continue;
    const parent = neuron.parent;
    const siblings = (order.children[parent] ?? []).filter(
      (child) => neurons[child]?.kind !== "dir",
    );
    const slot = siblings.indexOf(index);
    const n = Math.max(1, siblings.length);
    const rand = randomOf(seed, neurons, index);
    const headRadius = Math.min(parent === 0 ? 0.6 : 0.3, 0.05 + 0.03 * Math.sqrt(n));
    const r = headRadius * Math.sqrt((slot + 0.5) / n);
    const angle = slot * GOLDEN + rand() * 0.2;
    const facing: Vec3 = parent === 0 ? [0, -1, 0] : (dirs[parent] ?? [0, 1, 0]);
    const [a, b] = frameOf(facing);
    const base = pointAt(positions, parent);
    // The head cups forward: the rim reaches further out than the middle.
    const forward = 0.045 + ((r * r) / Math.max(0.05, headRadius)) * (parent === 0 ? 0.9 : 0.5);
    setPoint(positions, index, [
      base[0] + facing[0] * forward + (a[0] * Math.cos(angle) + b[0] * Math.sin(angle)) * r,
      base[1] + facing[1] * forward + (a[1] * Math.cos(angle) + b[1] * Math.sin(angle)) * r,
      base[2] + facing[2] * forward + (a[2] * Math.cos(angle) + b[2] * Math.sin(angle)) * r,
    ]);
    (parent === 0 ? roots : crown).push(index);
  }
  relax(neurons, synapses, positions, layout.regions, 0.03);
  growInto(positions, crown, TREE_FOOT, CROWN_SIDE, CROWN_UP, 1);
  growInto(positions, roots, TREE_FOOT, ROOT_SIDE, ROOT_DOWN, -1);
  return layout;
}

/**
 * Scales the neurons `members` about `origin` until they just reach `side` sideways and `height`
 * up (`way` 1) or down (`way` -1): a small project fills its tree, a big one is brought in.
 */
function growInto(
  positions: Float32Array,
  members: readonly number[],
  origin: Vec3,
  side: number,
  height: number,
  way: 1 | -1,
): void {
  let wide = 0;
  let tall = 0;
  for (const index of members) {
    const point = pointAt(positions, index);
    wide = Math.max(wide, Math.hypot(point[0] - origin[0], point[2] - origin[2]));
    tall = Math.max(tall, (point[1] - origin[1]) * way);
  }
  const scale = Math.min(
    wide > 1e-6 ? side / wide : Infinity,
    tall > 1e-6 ? height / tall : Infinity,
  );
  if (!Number.isFinite(scale)) return;
  for (const index of members) {
    const point = pointAt(positions, index);
    setPoint(positions, index, [
      origin[0] + (point[0] - origin[0]) * scale,
      origin[1] + (point[1] - origin[1]) * scale,
      origin[2] + (point[2] - origin[2]) * scale,
    ]);
  }
}

/** One piece of the tree's skeleton: a curve from `from` to `to` that bows toward `bow`. */
interface Limb {
  from: Vec3;
  to: Vec3;
  bow: Vec3;
  /** Half the width of the limb, in the frame's units. */
  width: number;
  /** The end of a twig: a tuft of leaves grows there. */
  tip: boolean;
}

interface Skeleton {
  trunk: Limb;
  boughs: Limb[];
  roots: Limb[];
}

function limbAt(limb: Limb, t: number): Vec3 {
  const u = 1 - t;
  return [
    u * u * limb.from[0] + 2 * u * t * limb.bow[0] + t * t * limb.to[0],
    u * u * limb.from[1] + 2 * u * t * limb.bow[1] + t * t * limb.to[1],
    u * u * limb.from[2] + 2 * u * t * limb.bow[2] + t * t * limb.to[2],
  ];
}

/**
 * The same tree for every project: a trunk, boughs that fork three times and bend toward the
 * light, and roots that fork twice and sink; the shape's dust is drawn along it.
 */
const skeleton = (): Skeleton => {
  const random = seededRandom(hashText("hangar-tree-skeleton"));
  const boughs: Limb[] = [];
  const roots: Limb[] = [];
  const grow = (
    list: Limb[],
    from: Vec3,
    direction: Vec3,
    length: number,
    depth: number,
    last: number,
    width: number,
    pull: number,
  ) => {
    const to: Vec3 = [
      from[0] + direction[0] * length,
      from[1] + direction[1] * length,
      from[2] + direction[2] * length,
    ];
    // The limb leaves along its direction and gives in to the pull (light above, the ground below).
    const bow: Vec3 = [
      from[0] + direction[0] * length * 0.6,
      from[1] + direction[1] * length * 0.6 + pull * length * 0.25,
      from[2] + direction[2] * length * 0.6,
    ];
    list.push({ from, to, bow, width, tip: depth >= last });
    if (depth >= last) return;
    const forks = 2 + (random() < 0.3 ? 1 : 0);
    const [a, b] = frameOf(direction);
    for (let fork = 0; fork < forks; fork += 1) {
      const azimuth = (fork * TAU) / forks + depth * 0.9 + random() * 0.5;
      const angle = 0.5 + random() * 0.4;
      const spread = Math.sin(angle);
      const keep = Math.cos(angle);
      const next = unit(
        direction[0] * keep + (a[0] * Math.cos(azimuth) + b[0] * Math.sin(azimuth)) * spread,
        direction[1] * keep +
          (a[1] * Math.cos(azimuth) + b[1] * Math.sin(azimuth)) * spread +
          pull * 0.14,
        direction[2] * keep + (a[2] * Math.cos(azimuth) + b[2] * Math.sin(azimuth)) * spread,
      );
      grow(list, to, next, length * 0.74, depth + 1, last, width * 0.62, pull);
    }
  };
  const top: Vec3 = [0, TREE_FOOT[1] + 0.26, 0];
  const trunk: Limb = {
    from: TREE_FOOT,
    to: top,
    bow: [0.015, TREE_FOOT[1] + 0.13, 0],
    width: 0.04,
    tip: false,
  };
  for (let bough = 0; bough < 5; bough += 1) {
    const turn = bough * GOLDEN + 0.3;
    grow(boughs, top, unit(Math.cos(turn), 0.78, Math.sin(turn)), 0.22, 0, 3, 0.028, 1);
  }
  for (let root = 0; root < 4; root += 1) {
    const turn = root * GOLDEN + 0.6;
    grow(
      roots,
      TREE_FOOT,
      unit(Math.cos(turn) * 0.7, -0.55, Math.sin(turn) * 0.7),
      0.2,
      0,
      2,
      0.026,
      -1,
    );
  }
  return { trunk, boughs, roots };
};

let tree: Skeleton | null = null;

export const treeDust: Dust = (count) => {
  tree ??= skeleton();
  const { trunk, boughs, roots } = tree;
  return specksOf(
    count,
    (random) => {
      const pick = random();
      const scale = 0.5 + random() * 0.8;
      let limb: Limb;
      let leaves = false;
      if (pick < 0.1) {
        limb = trunk;
      } else if (pick < 0.42) {
        limb = boughs[Math.floor(random() * boughs.length)] ?? trunk;
      } else if (pick < 0.7) {
        // A tuft of leaves at the end of a twig.
        const twigs = boughs.filter((entry) => entry.tip);
        limb = twigs[Math.floor(random() * twigs.length)] ?? trunk;
        leaves = true;
      } else {
        limb = roots[Math.floor(random() * roots.length)] ?? trunk;
      }
      if (leaves) {
        const d = unit(bell(random), bell(random) * 0.8, bell(random));
        const radius = 0.03 + random() * 0.08;
        return {
          point: [
            limb.to[0] + d[0] * radius,
            limb.to[1] + d[1] * radius,
            limb.to[2] + d[2] * radius,
          ],
          scale: scale * 0.75,
        };
      }
      const point = limbAt(limb, random());
      const d = unit(bell(random), bell(random), bell(random));
      const thick = limb.width * Math.sqrt(random());
      return {
        point: [point[0] + d[0] * thick, point[1] + d[1] * thick, point[2] + d[2] * thick],
        scale,
      };
    },
    "hangar-tree-dust",
  ).map(({ point, scale }) => ({ point: keepTreeDust(point), scale }));
};

/** Brings a speck of the tree back into the frame, scaled about the foot. */
function keepTreeDust(point: Vec3): Vec3 {
  const dx = point[0] - TREE_FOOT[0];
  const dy = point[1] - TREE_FOOT[1];
  const dz = point[2] - TREE_FOOT[2];
  const wide = Math.hypot(dx, dz);
  const up = dy > 0 ? dy / CROWN_UP : -dy / ROOT_DOWN;
  const scale = Math.min(1, wide > 0 ? CROWN_SIDE / wide : 1, up > 0 ? 1 / up : 1);
  return [TREE_FOOT[0] + dx * scale, TREE_FOOT[1] + dy * scale, TREE_FOOT[2] + dz * scale];
}

/** Where the cores float: up the trunk, the life of the tree. */
export function treeCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    cores.push([0, TREE_FOOT[1] + 0.07 + index * 0.06, 0]);
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Nebula: files that change together draw each other in; the rest drifts in loose clouds

const NEBULA_RADIUS = 0.92;
/** The radius that holds most of a project's neurons. */
const NEBULA_CORE = 0.62;
/** The cloud leans away from the camera's side, so its swirl shows in the first view. */
const NEBULA_TILT = -0.5;
const NEBULA_HEIGHT = 0.6;
const NEBULA_ROUNDS = 34;
/**
 * The longest step a neuron takes in one round. A folder with many files gets one tree spring per
 * file; summed, they would throw it past its files further every round until the coordinates
 * overflow. With the step held, the forces settle the same way in every project.
 */
const NEBULA_STEP = 0.12;

export function layoutNebula(
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const { positions } = layout;
  // Each folder starts at a place of its own near its parent; its files start around it. The
  // forces then only have to loosen and pull, so the same project always ends the same way.
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron === undefined) continue;
    const rand = randomOf(seed, neurons, index);
    const parent = pointAt(positions, neuron.parent);
    const reach = neuron.kind === "dir" ? 0.5 * 0.62 ** (neuron.depth - 1) : 0.1;
    const d = unit(bell(rand), bell(rand), bell(rand));
    setPoint(positions, index, [
      parent[0] + d[0] * reach * (0.4 + rand()),
      parent[1] + d[1] * reach * (0.4 + rand()),
      parent[2] + d[2] * reach * (0.4 + rand()),
    ]);
  }
  const cutoff = 0.1;
  const grid = new Map<number, number[]>();
  const cellKey = (x: number, y: number, z: number) =>
    ((Math.floor(x / cutoff) + 512) * 1024 + (Math.floor(y / cutoff) + 512)) * 1024 +
    (Math.floor(z / cutoff) + 512);
  const force = new Float32Array(count * 3);
  for (let round = 0; round < NEBULA_ROUNDS; round += 1) {
    const cooling = 1 - round / NEBULA_ROUNDS;
    force.fill(0);
    grid.clear();
    for (let index = 0; index < count; index += 1) {
      const k = cellKey(
        positions[index * 3] ?? 0,
        positions[index * 3 + 1] ?? 0,
        positions[index * 3 + 2] ?? 0,
      );
      const list = grid.get(k);
      if (list === undefined) grid.set(k, [index]);
      else list.push(index);
    }
    // Neighbors closer than the cutoff push apart.
    for (let index = 0; index < count; index += 1) {
      const x = positions[index * 3] ?? 0;
      const y = positions[index * 3 + 1] ?? 0;
      const z = positions[index * 3 + 2] ?? 0;
      const cx = Math.floor(x / cutoff);
      const cy = Math.floor(y / cutoff);
      const cz = Math.floor(z / cutoff);
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          for (let oz = -1; oz <= 1; oz += 1) {
            const list = grid.get(
              ((cx + ox + 512) * 1024 + (cy + oy + 512)) * 1024 + (cz + oz + 512),
            );
            if (list === undefined) continue;
            for (const other of list) {
              if (other <= index) continue;
              const dx = (positions[other * 3] ?? 0) - x;
              const dy = (positions[other * 3 + 1] ?? 0) - y;
              const dz = (positions[other * 3 + 2] ?? 0) - z;
              // Most pairs are too far apart: Math.hypot here cost most of the layout's time.
              const squared = dx * dx + dy * dy + dz * dz;
              if (squared >= cutoff * cutoff) continue;
              const distance = Math.sqrt(squared);
              // Two neurons on the same spot part along a direction the pair decides, so a stack
              // of them fans out instead of sliding along one axis together.
              const same = distance < 1e-6;
              const apart = same ? pairDirection(index, other) : null;
              const ux = apart === null ? dx : apart[0];
              const uy = apart === null ? dy : apart[1];
              const uz = apart === null ? dz : apart[2];
              const push = same ? 0.02 : ((cutoff - distance) / cutoff / distance) * 0.02;
              force[index * 3] = (force[index * 3] ?? 0) - ux * push;
              force[index * 3 + 1] = (force[index * 3 + 1] ?? 0) - uy * push;
              force[index * 3 + 2] = (force[index * 3 + 2] ?? 0) - uz * push;
              force[other * 3] = (force[other * 3] ?? 0) + ux * push;
              force[other * 3 + 1] = (force[other * 3 + 1] ?? 0) + uy * push;
              force[other * 3 + 2] = (force[other * 3 + 2] ?? 0) + uz * push;
            }
          }
        }
      }
    }
    // Springs: files that change together pull hardest, links less, the folder tree a little so
    // a project without history still hangs together.
    for (const synapse of synapses) {
      const { from, to } = synapse;
      const dx = (positions[to * 3] ?? 0) - (positions[from * 3] ?? 0);
      const dy = (positions[to * 3 + 1] ?? 0) - (positions[from * 3 + 1] ?? 0);
      const dz = (positions[to * 3 + 2] ?? 0) - (positions[from * 3 + 2] ?? 0);
      const distance = Math.hypot(dx, dy, dz) || 1e-6;
      const together = synapse.kind === "together";
      const rest = together ? 0.05 : synapse.kind === "link" ? 0.12 : 0.06;
      const strength = together
        ? 0.16 * Math.min(4, synapse.weight)
        : synapse.kind === "link"
          ? 0.05
          : 0.035;
      const pull = ((distance - rest) / distance) * strength;
      force[from * 3] = (force[from * 3] ?? 0) + dx * pull;
      force[from * 3 + 1] = (force[from * 3 + 1] ?? 0) + dy * pull;
      force[from * 3 + 2] = (force[from * 3 + 2] ?? 0) + dz * pull;
      force[to * 3] = (force[to * 3] ?? 0) - dx * pull;
      force[to * 3 + 1] = (force[to * 3 + 1] ?? 0) - dy * pull;
      force[to * 3 + 2] = (force[to * 3 + 2] ?? 0) - dz * pull;
    }
    // A soft pull to the middle keeps the cloud one cloud, a little stronger up and down. No
    // step is longer than NEBULA_STEP.
    for (let index = 1; index < count; index += 1) {
      const x = positions[index * 3] ?? 0;
      const y = positions[index * 3 + 1] ?? 0;
      const z = positions[index * 3 + 2] ?? 0;
      let sx = (force[index * 3] ?? 0) * 0.8 * cooling;
      let sy = (force[index * 3 + 1] ?? 0) * 0.8 * cooling;
      let sz = (force[index * 3 + 2] ?? 0) * 0.8 * cooling;
      const step = Math.hypot(sx, sy, sz);
      if (!Number.isFinite(step)) {
        sx = 0;
        sy = 0;
        sz = 0;
      } else if (step > NEBULA_STEP) {
        const hold = NEBULA_STEP / step;
        sx *= hold;
        sy *= hold;
        sz *= hold;
      }
      positions[index * 3] = x + sx - x * 0.012;
      positions[index * 3 + 1] = y + sy - y * 0.03;
      positions[index * 3 + 2] = z + sz - z * 0.012;
    }
  }
  fillCloud(positions, count);
  return layout;
}

/** A fixed direction for a pair of neurons on the same spot: the same pair always parts the same way. */
function pairDirection(a: number, b: number): Vec3 {
  const turn = ((a * 0.618034 + b * 0.414214) % 1) * TAU;
  const lift = ((a * 0.381966 + b * 0.732051) % 1) * 2 - 1;
  const flat = Math.sqrt(1 - lift * lift);
  return [Math.cos(turn) * flat, lift, Math.sin(turn) * flat];
}

/**
 * Centers the cloud on its mass, twists it like the dust and scales it to fill the frame: by the
 * radius that holds most of the neurons, so a few far ones do not shrink the rest, and the far
 * ones are drawn in softly.
 */
function fillCloud(positions: Float32Array, count: number): void {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let index = 1; index < count; index += 1) {
    cx += positions[index * 3] ?? 0;
    cy += positions[index * 3 + 1] ?? 0;
    cz += positions[index * 3 + 2] ?? 0;
  }
  const n = Math.max(1, count - 1);
  cx /= n;
  cy /= n;
  cz /= n;
  const radii: number[] = [];
  for (let index = 1; index < count; index += 1) {
    const x = (positions[index * 3] ?? 0) - cx;
    const y = ((positions[index * 3 + 1] ?? 0) - cy) * 0.9;
    const z = (positions[index * 3 + 2] ?? 0) - cz;
    positions[index * 3] = x;
    positions[index * 3 + 1] = y;
    positions[index * 3 + 2] = z;
    radii.push(Math.hypot(x, y * 1.2, z));
  }
  radii.sort((a, b) => a - b);
  const most = radii[Math.floor(radii.length * 0.9)] ?? 0;
  const scale = most > 1e-6 ? NEBULA_CORE / most : 1;
  for (let index = 1; index < count; index += 1) {
    const turned = turnZ(
      swirl(
        [
          (positions[index * 3] ?? 0) * scale,
          (positions[index * 3 + 1] ?? 0) * scale,
          (positions[index * 3 + 2] ?? 0) * scale,
        ],
        1.1,
      ),
      NEBULA_TILT,
    );
    // Beyond the core the cloud thins out: the stretch past it is only a third as long.
    const wide = Math.hypot(turned[0], turned[2]);
    const keep = wide > NEBULA_CORE ? (NEBULA_CORE + (wide - NEBULA_CORE) * 0.3) / wide : 1;
    const high = Math.abs(turned[1]) > NEBULA_HEIGHT ? NEBULA_HEIGHT / Math.abs(turned[1]) : 1;
    setPoint(positions, index, [
      turned[0] * keep,
      turned[1] * Math.min(keep, high),
      turned[2] * keep,
    ]);
  }
  // The root rests in the middle, where the cloud is densest.
  positions[0] = 0;
  positions[1] = 0;
  positions[2] = 0;
}

/** A swirl around the vertical axis: points further out lag behind, so clouds trail like smoke. */
function swirl(point: Vec3, amount: number): Vec3 {
  const radius = Math.hypot(point[0], point[2]);
  const turn = amount * radius;
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  return [point[0] * c - point[2] * s, point[1], point[0] * s + point[2] * c];
}

export const nebulaDust: Dust = (count) =>
  specksOf(
    count,
    (random) => {
      const pick = random();
      let point: Vec3;
      let scale = 0.6 + random() * 1.1;
      if (pick < 0.46) {
        // Three filaments that wind out of the middle, thin and bright near it, loose further out.
        const strand = Math.floor(random() * 3);
        const u = random() ** 0.8;
        const turn = (strand * TAU) / 3 + 3.4 * u;
        const radius = 0.05 + 0.78 * u;
        const loose = 0.03 + 0.1 * u;
        point = [
          Math.cos(turn) * radius + bell(random) * loose,
          bell(random) * loose * 1.4 + Math.sin(turn * 2) * 0.06,
          Math.sin(turn) * radius + bell(random) * loose,
        ];
      } else if (pick < 0.7) {
        // The glowing heart.
        const d = unit(bell(random), bell(random) * 0.9, bell(random));
        const radius = random() ** 1.5 * 0.3;
        point = [d[0] * radius, d[1] * radius, d[2] * radius];
        scale *= 1.25;
      } else if (pick < 0.92) {
        // Tendrils: arcs that curl out of the cloud and trail off.
        const reach = 0.4 + random() * 0.4;
        const azimuth = random() * TAU;
        const t = random();
        const curl = azimuth + 1.4 * t;
        const radius = reach * t;
        point = [
          Math.cos(curl) * radius + bell(random) * 0.03,
          (random() - 0.5) * 0.45 * t + bell(random) * 0.025,
          Math.sin(curl) * radius + bell(random) * 0.03,
        ];
        scale *= 0.8;
      } else {
        // A faint haze around it all.
        const d = unit(bell(random), bell(random) * 0.6, bell(random));
        const radius = 0.4 + random() * 0.45;
        point = [d[0] * radius, d[1] * radius, d[2] * radius];
        scale *= 1.3;
      }
      point = turnZ(point, NEBULA_TILT);
      const wide = Math.hypot(point[0], point[2]);
      const keep = wide > NEBULA_RADIUS ? NEBULA_RADIUS / wide : 1;
      return {
        point: [
          point[0] * keep,
          Math.max(-NEBULA_HEIGHT, Math.min(NEBULA_HEIGHT, point[1])),
          point[2] * keep,
        ],
        scale,
      };
    },
    "hangar-nebula-dust",
  );

/** Where the cores float: in the densest part, a loose ring around the root. */
export function nebulaCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0.0 : 0.1 + 0.03 * (index % 3);
    cores.push([Math.cos(turn) * radius, 0.05 * Math.sin(index * 1.9), Math.sin(turn) * radius]);
  }
  return cores;
}
