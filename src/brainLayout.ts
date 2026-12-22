// Where each neuron of the second brain sits (ADR 0040): a calm, brain shaped layout that is the
// same every time for the same project, so the person learns where things live. Pure and
// deterministic (seeded by the paths), tested in brainLayout.test.ts.
//
// The shape: two hemispheres (ellipsoids with a flat inner wall, a flatter base, a narrower front
// and folds on the surface) and a small cerebellum behind and below them. The project's root sits
// in the middle like a thalamus. Each top level folder takes a region of one hemisphere, sized by
// how many files it holds, the hemispheres balanced; its subfolders take parts of that region
// further in, and its files lie on the cortex, the outer shell. Files directly in the project's
// folder (README, manifests) live in the cerebellum. A short relaxation then keeps neighbors
// apart and pulls linked files a little together, always back into the shape.

import type { Neuron, Synapse } from "./brain";
import type { BrainBody } from "./brainMesh";
import type { ShapeMotion } from "./brainOrbits";

/** x: left to right, y: down to up, z: back to front; the brain spans about -1 to 1. */
export type Vec3 = readonly [number, number, number];

/** Where a neuron lives: the left (-1) or right (1) hemisphere, the cerebellum (0) or the core (2). */
export type Region = -1 | 0 | 1 | 2;

/** Hemisphere center offset from the middle, and its radii. */
const HEMI_X = 0.3;
const HEMI_Y = 0.05;
const HEMI_R: Vec3 = [0.42, 0.52, 0.86];
/** The inner wall is flattened to this share of the radius: the fissure between the halves. */
const MEDIAL = 0.62;
/** The base is flatter than the top. */
const BASE = 0.74;
/** The project's root: the middle, a little back. */
export const CORE: Vec3 = [0, 0, -0.06];

/** Files lie between these shares of the surface distance: the cortex. */
export const CORTEX_INNER = 1;
export const CORTEX_OUTER = 1.05;
/** Folders stay inside this share. */
const FOLDER_OUTER = 0.86;

/** What sets the brain of one drawing (brainDrawing.ts) apart from the other's. */
export interface Anatomy {
  cerebellum: { center: Vec3; radii: Vec3 };
  /** How much fuller than an ellipsoid the cerebellum is along the unit direction `d`. */
  fullness: (d: Vec3) => number;
  /** Files lie between these shares of the surface distance: the cortex. */
  cortex: { inner: number; outer: number };
}

/**
 * The brain with a body: files sit on its folds. The cerebellum is a little fuller at the sides:
 * two halves. Its fine leaves are the body's (brainBodyBrain.ts); they are too shallow to place
 * neurons by.
 */
const BODY_BRAIN: Anatomy = {
  cerebellum: { center: [0, -0.31, -0.53], radii: [0.43, 0.19, 0.27] },
  fullness: (d) => 1 + 0.05 * Math.abs(d[0]),
  cortex: { inner: CORTEX_INNER, outer: CORTEX_OUTER },
};

const RELAX_ROUNDS = 28;
/** A cap for a neuron whose folder has none (never expected; keeps the layout total). */
const FALLBACK_CAP: { dir: Vec3; angle: number } = { dir: [1, 0, 0], angle: 0.5 };
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** FNV-1a: a stable 32 bit number for a text. */
export function hashText(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32: a small seeded generator in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function normalize(x: number, y: number, z: number): Vec3 {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

/** Folds of the cortex: a gentle ripple over the surface, the same for every project. */
function folds(d: Vec3): number {
  return (
    1 +
    0.03 * Math.sin(11 * d[0] + 3 * d[2]) * Math.sin(9 * d[1] + 2.3) +
    0.022 * Math.sin(13 * d[2] + 5 * d[1]) +
    0.012 * Math.sin(23 * d[1] - 17 * d[2])
  );
}

/** The center of a region's shape. */
export function regionCenter(region: Region, anatomy: Anatomy = BODY_BRAIN): Vec3 {
  if (region === 0) return anatomy.cerebellum.center;
  if (region === 2) return CORE;
  return [HEMI_X * region, HEMI_Y, 0];
}

/** Distance from the region's center to its surface along the unit direction `d`. */
export function surfaceDistance(region: Region, d: Vec3, anatomy: Anatomy = BODY_BRAIN): number {
  if (region === 2) return 0.2;
  if (region === 0) {
    const [rx, ry, rz] = anatomy.cerebellum.radii;
    const base = 1 / Math.hypot(d[0] / rx, d[1] / ry, d[2] / rz);
    return base * anatomy.fullness(d);
  }
  const inner = d[0] * region < 0;
  const rx = HEMI_R[0] * (inner ? MEDIAL : 1) * (1 - 0.1 * Math.max(0, d[2]));
  const ry = HEMI_R[1] * (d[1] < 0 ? BASE : 1);
  const rz = HEMI_R[2];
  const base = 1 / Math.hypot(d[0] / rx, d[1] / ry, d[2] / rz);
  // Below the lateral fissure the side swells down and out: the temporal lobe.
  const lateral = Math.max(0, d[0] * region);
  const temporal = lateral * Math.max(0, -d[1]) * Math.max(0, 1 - ((d[2] - 0.1) / 0.5) ** 2);
  // The lateral fissure itself is a shallow groove.
  const groove = Math.exp(-((fissureDistance(region, d) / 0.05) ** 2));
  return base * folds(d) * (1 + 0.22 * temporal) * (1 - 0.05 * groove);
}

/**
 * How far a direction on a hemisphere lies from its lateral (Sylvian) fissure, which runs on the
 * outer side from low in front up toward the back; large where there is none.
 */
export function fissureDistance(region: Region, d: Vec3): number {
  if (region !== -1 && region !== 1) return 1;
  if (d[0] * region < 0.25 || d[2] < -0.35 || d[2] > 0.55) return 1;
  return Math.abs(d[1] - (-0.26 + (0.45 - d[2]) * 0.55));
}

/**
 * The gyri as a pattern on the surface: winding ridges where the value is high, sulci where it is
 * low. The dust gathers on the ridges, so the cortex shows its folds.
 */
export function gyri(d: Vec3): number {
  const a = 13 * d[2] + 4 * Math.sin(5 * d[1] + 1) + 3 * d[0];
  const b = 15 * d[1] + 4 * Math.sin(6 * d[2] + 2) + 7 * d[0];
  return Math.sin(a) + Math.sin(b);
}

/** Dust points that give the brain its shape: on the ridges of the cortex and the cerebellum. */
export function dustPoints(
  count: number,
  anatomy: Anatomy = BODY_BRAIN,
): { point: Vec3; scale: number }[] {
  const random = seededRandom(hashText("hangar-brain-dust"));
  const points: { point: Vec3; scale: number }[] = [];
  for (let attempt = 0; attempt < count * 30 && points.length < count; attempt += 1) {
    const region: Region = random() < 0.12 ? 0 : random() < 0.5 ? -1 : 1;
    const u = random() * 2 - 1;
    const turn = random() * Math.PI * 2;
    const r = Math.sqrt(1 - u * u);
    const d: Vec3 = [r * Math.cos(turn), u, r * Math.sin(turn)];
    // The cerebellum's halves meet under the fissure; the hemispheres keep their inner wall bare.
    if (region !== 0 && d[0] * region < -0.55) continue;
    if (fissureDistance(region, d) < 0.045) continue;
    const ridge = region === 0 ? Math.sin(38 * d[1]) : gyri(d);
    if (random() > (ridge > 0.3 ? 0.9 : 0.12)) continue;
    points.push({
      point: pointIn(region, d, 0.93 + random() * 0.08, anatomy),
      scale: 0.6 + random() * 0.8,
    });
  }
  return points;
}

/** A point in `region` along the direction `d` at `share` of the surface distance. */
export function pointIn(
  region: Region,
  d: Vec3,
  share: number,
  anatomy: Anatomy = BODY_BRAIN,
): Vec3 {
  const center = regionCenter(region, anatomy);
  const distance = surfaceDistance(region, d, anatomy) * share;
  return [center[0] + d[0] * distance, center[1] + d[1] * distance, center[2] + d[2] * distance];
}

/** How far `point` lies from its region's center, as a share of the surface distance. */
export function shareOf(region: Region, point: Vec3, anatomy: Anatomy = BODY_BRAIN): number {
  const center = regionCenter(region, anatomy);
  const dx = point[0] - center[0];
  const dy = point[1] - center[1];
  const dz = point[2] - center[2];
  const length = Math.hypot(dx, dy, dz);
  if (length === 0) return 0;
  return length / surfaceDistance(region, [dx / length, dy / length, dz / length], anatomy);
}

/** A direction inside the cap of angle `angle` around `center`, spread by `u` (0..1) and `turn`. */
function inCap(center: Vec3, angle: number, u: number, turn: number): Vec3 {
  // A frame around the center: any vector not parallel to it gives the first axis.
  const helper: Vec3 = Math.abs(center[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const a = normalize(
    helper[1] * center[2] - helper[2] * center[1],
    helper[2] * center[0] - helper[0] * center[2],
    helper[0] * center[1] - helper[1] * center[0],
  );
  const b: Vec3 = [
    center[1] * a[2] - center[2] * a[1],
    center[2] * a[0] - center[0] * a[2],
    center[0] * a[1] - center[1] * a[0],
  ];
  const tilt = angle * u;
  const s = Math.sin(tilt);
  const c = Math.cos(tilt);
  const ct = Math.cos(turn);
  const st = Math.sin(turn);
  return normalize(
    center[0] * c + (a[0] * ct + b[0] * st) * s,
    center[1] * c + (a[1] * ct + b[1] * st) * s,
    center[2] * c + (a[2] * ct + b[2] * st) * s,
  );
}

/**
 * `count` directions spread over a hemisphere's outer side (`side` -1 or 1): a golden spiral over
 * the sphere without the inner wall and the very bottom, so lobes face outward, up, front and back.
 */
export function lobeDirections(count: number, side: -1 | 1): Vec3[] {
  if (count <= 0) return [];
  const candidates: Vec3[] = [];
  const total = Math.max(8, Math.ceil(count * 2.6));
  for (let index = 0; index < total; index += 1) {
    const y = 1 - (2 * (index + 0.5)) / total;
    const radius = Math.sqrt(1 - y * y);
    const turn = index * GOLDEN;
    const d: Vec3 = [Math.cos(turn) * radius, y, Math.sin(turn) * radius];
    if (d[0] * side > -0.15 && d[1] > -0.62) candidates.push(d);
  }
  // Evenly through the candidates, so neighbors on the list are neighbors on the brain.
  const picked: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const candidate = candidates[Math.floor(((index + 0.5) * candidates.length) / count)];
    if (candidate !== undefined) picked.push(candidate);
  }
  return picked;
}

export interface BrainLayout {
  /** How much bigger or smaller than usual each neuron is drawn; left out, all alike. */
  scales?: Float32Array;
  /** How much lower than the shape's usual place the sessions' cores float. */
  coreDrop?: number;
  /** x, y, z per neuron. */
  positions: Float32Array;
  regions: Region[];
  /**
   * The shape's dust drawn from this very project (x, y, z, size per speck, `DUST_COUNT` specks),
   * for shapes whose silhouette follows the project, such as a city's buildings; without it the
   * shape's own dust (brainShapes.ts `shapeDust`) is drawn.
   */
  dust?: Float32Array;
  /**
   * The shape's body (brainMesh.ts): a mesh drawn behind and around the neurons. A shape with
   * a body draws no dust; without one the dust alone gives the shape its outline.
   */
  body?: BrainBody;
  /**
   * How the neurons (and the dust) move inside the shape while the brain moves, such as planets
   * on their orbits (brainOrbits.ts); without it the shape holds still apart from the camera.
   */
  motion?: ShapeMotion;
}

/** Files below each neuron, itself counted for a file. */
function subtreeSizes(neurons: readonly Neuron[]): number[] {
  const sizes: number[] = neurons.map((neuron) => (neuron.kind === "dir" ? 0 : 1));
  // Folders come before what they hold, so walking backwards adds children before parents.
  for (let index = neurons.length - 1; index > 0; index -= 1) {
    const parent = neurons[index]?.parent ?? -1;
    if (parent >= 0) sizes[parent] = (sizes[parent] ?? 0) + (sizes[index] ?? 0);
  }
  return sizes;
}

/**
 * Lays out the neurons (in the order brain.ts keeps: the root first, every folder before what it
 * holds). `seed` (the project's folder) makes each project's brain its own and stable.
 */
export function layoutBrain(
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
  anatomy: Anatomy = BODY_BRAIN,
): BrainLayout {
  const count = neurons.length;
  const { inner, outer } = anatomy.cortex;
  const positions = new Float32Array(count * 3);
  const regions: Region[] = new Array<Region>(count).fill(2);
  if (count === 0) return { positions, regions };
  const sizes = subtreeSizes(neurons);
  const children: number[][] = Array.from({ length: count }, () => []);
  for (let index = 1; index < count; index += 1) {
    const parent = neurons[index]?.parent ?? -1;
    if (parent >= 0) children[parent]?.push(index);
  }
  const caps: { dir: Vec3; angle: number }[] = new Array<{ dir: Vec3; angle: number }>(count);
  const random = (index: number) =>
    seededRandom(hashText(`${seed}\n${neurons[index]?.path ?? ""}`));
  const set = (index: number, point: Vec3) => {
    positions[index * 3] = point[0];
    positions[index * 3 + 1] = point[1];
    positions[index * 3 + 2] = point[2];
  };
  set(0, CORE);

  // The top level: folders to the hemispheres, balanced by their files; files to the cerebellum.
  const top = children[0] ?? [];
  const folders = top
    .filter((index) => neurons[index]?.kind === "dir")
    .sort((a, b) => (sizes[b] ?? 0) - (sizes[a] ?? 0) || a - b);
  const sides: Record<-1 | 1, number[]> = { [-1]: [], [1]: [] };
  const weight: Record<-1 | 1, number> = { [-1]: 0, [1]: 0 };
  for (const folder of folders) {
    const side: -1 | 1 = weight[-1] <= weight[1] ? -1 : 1;
    sides[side].push(folder);
    weight[side] += Math.max(1, sizes[folder] ?? 0);
  }
  for (const side of [-1, 1] as const) {
    const list = sides[side];
    const directions = lobeDirections(list.length, side);
    const total = Math.max(1, weight[side]);
    for (const [order, folder] of list.entries()) {
      const share = Math.max(1, sizes[folder] ?? 0) / total;
      const dir = directions[order] ?? [side, 0, 0];
      caps[folder] = { dir, angle: Math.min(1.6, Math.max(0.3, Math.sqrt(share) * 2.1)) };
      regions[folder] = side;
    }
  }

  // Down the tree: a folder's subfolders take parts of its cap, its files lie on the cortex.
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron === undefined) continue;
    const rand = random(index);
    if (neuron.parent === 0 && neuron.kind !== "dir") {
      regions[index] = 0;
      const d = normalize(rand() * 2 - 1, rand() * 1.6 - 0.8, rand() * 2 - 1);
      set(index, pointIn(0, d, 0.72 + rand() * 0.3, anatomy));
      continue;
    }
    const parentCap = caps[neuron.parent];
    const region = neuron.parent === 0 ? regions[index] : regions[neuron.parent];
    regions[index] = region ?? 1;
    if (neuron.kind === "dir") {
      if (neuron.parent !== 0 && parentCap !== undefined) {
        const siblings = (children[neuron.parent] ?? []).filter((i) => neurons[i]?.kind === "dir");
        const order = siblings.indexOf(index);
        const parentSize = Math.max(1, sizes[neuron.parent] ?? 1);
        const share = Math.max(1, sizes[index] ?? 1) / parentSize;
        const u = siblings.length <= 1 ? 0 : Math.sqrt((order + 0.5) / siblings.length) * 0.75;
        caps[index] = {
          dir: inCap(parentCap.dir, parentCap.angle, u, order * GOLDEN + rand() * 0.6),
          angle: Math.max(0.12, parentCap.angle * Math.sqrt(share) * 0.95),
        };
      }
      const cap = caps[index] ?? FALLBACK_CAP;
      const depthShare = Math.min(FOLDER_OUTER - 0.06, 0.34 + 0.11 * neuron.depth);
      set(index, pointIn(regions[index] ?? 1, cap.dir, depthShare + rand() * 0.06, anatomy));
      continue;
    }
    const cap = parentCap ?? FALLBACK_CAP;
    const d = inCap(cap.dir, cap.angle, Math.sqrt(rand()), rand() * Math.PI * 2);
    set(index, pointIn(regions[index] ?? 1, d, inner + rand() * (outer - inner), anatomy));
  }

  relax(neurons, synapses, positions, regions, undefined, anatomy);
  return { positions, regions };
}

/** Keeps a neuron inside its part of the shape: files in the cortex, folders further in. */
function constrain(
  kind: Neuron["kind"],
  region: Region,
  positions: Float32Array,
  index: number,
  anatomy: Anatomy,
): void {
  if (region === 2) return;
  const point: Vec3 = [
    positions[index * 3] ?? 0,
    positions[index * 3 + 1] ?? 0,
    positions[index * 3 + 2] ?? 0,
  ];
  const center = regionCenter(region, anatomy);
  const dx = point[0] - center[0];
  const dy = point[1] - center[1];
  const dz = point[2] - center[2];
  const length = Math.hypot(dx, dy, dz) || 1e-6;
  const d: Vec3 = [dx / length, dy / length, dz / length];
  const surface = surfaceDistance(region, d, anatomy);
  const share = length / surface;
  const low = kind === "dir" ? 0.2 : region === 0 ? 0.6 : anatomy.cortex.inner;
  const high = kind === "dir" ? FOLDER_OUTER : anatomy.cortex.outer;
  const clamped = Math.min(high, Math.max(low, share));
  if (clamped !== share) {
    positions[index * 3] = center[0] + d[0] * surface * clamped;
    positions[index * 3 + 1] = center[1] + d[1] * surface * clamped;
    positions[index * 3 + 2] = center[2] + d[2] * surface * clamped;
  }
  // A hemisphere's neuron never crosses the middle.
  if (region !== 0) {
    const x = positions[index * 3] ?? 0;
    if (x * region < 0.03) positions[index * 3] = 0.03 * region;
  }
}

/**
 * A few rounds of gentle forces: neighbors closer than the spacing push apart (found through a
 * grid, so the cost grows with the neurons, not their square), linked neurons pull a little
 * together, and every neuron returns into its part of the shape.
 */
export function relax(
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  positions: Float32Array,
  regions: readonly Region[],
  /** The widest spacing the neurons are pushed to; the other shapes keep it small. */
  limit = 0.09,
  anatomy: Anatomy = BODY_BRAIN,
): void {
  const count = neurons.length;
  if (count < 3) return;
  const spacing = Math.min(limit, Math.max(0.026, Math.sqrt(3.2 / count)));
  const cell = spacing;
  const pull = synapses.filter((synapse) => synapse.kind !== "tree");
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number, z: number) =>
    ((Math.floor(x / cell) + 512) * 1024 + (Math.floor(y / cell) + 512)) * 1024 +
    (Math.floor(z / cell) + 512);
  for (let round = 0; round < RELAX_ROUNDS; round += 1) {
    const strength = 0.5 * (1 - round / RELAX_ROUNDS) + 0.15;
    grid.clear();
    for (let index = 1; index < count; index += 1) {
      const k = key(
        positions[index * 3] ?? 0,
        positions[index * 3 + 1] ?? 0,
        positions[index * 3 + 2] ?? 0,
      );
      const list = grid.get(k);
      if (list === undefined) grid.set(k, [index]);
      else list.push(index);
    }
    for (let index = 1; index < count; index += 1) {
      const x = positions[index * 3] ?? 0;
      const y = positions[index * 3 + 1] ?? 0;
      const z = positions[index * 3 + 2] ?? 0;
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const cz = Math.floor(z / cell);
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
              const distance = Math.hypot(dx, dy, dz);
              if (distance >= spacing || distance === 0) continue;
              const push = ((spacing - distance) / distance) * 0.5 * strength;
              positions[index * 3] = (positions[index * 3] ?? 0) - dx * push;
              positions[index * 3 + 1] = (positions[index * 3 + 1] ?? 0) - dy * push;
              positions[index * 3 + 2] = (positions[index * 3 + 2] ?? 0) - dz * push;
              positions[other * 3] = (positions[other * 3] ?? 0) + dx * push;
              positions[other * 3 + 1] = (positions[other * 3 + 1] ?? 0) + dy * push;
              positions[other * 3 + 2] = (positions[other * 3 + 2] ?? 0) + dz * push;
            }
          }
        }
      }
    }
    for (const synapse of pull) {
      const a = synapse.from;
      const b = synapse.to;
      if (a === 0 || b === 0) continue;
      const dx = (positions[b * 3] ?? 0) - (positions[a * 3] ?? 0);
      const dy = (positions[b * 3 + 1] ?? 0) - (positions[a * 3 + 1] ?? 0);
      const dz = (positions[b * 3 + 2] ?? 0) - (positions[a * 3 + 2] ?? 0);
      const distance = Math.hypot(dx, dy, dz);
      const rest = spacing * 4;
      if (distance <= rest) continue;
      const move = ((distance - rest) / distance) * 0.02 * strength * Math.min(3, synapse.weight);
      positions[a * 3] = (positions[a * 3] ?? 0) + dx * move;
      positions[a * 3 + 1] = (positions[a * 3 + 1] ?? 0) + dy * move;
      positions[a * 3 + 2] = (positions[a * 3 + 2] ?? 0) + dz * move;
      positions[b * 3] = (positions[b * 3] ?? 0) - dx * move;
      positions[b * 3 + 1] = (positions[b * 3 + 1] ?? 0) - dy * move;
      positions[b * 3 + 2] = (positions[b * 3 + 2] ?? 0) - dz * move;
    }
    for (let index = 1; index < count; index += 1) {
      constrain(neurons[index]?.kind ?? "file", regions[index] ?? 1, positions, index, anatomy);
    }
  }
}

/** Where the cores of `count` sessions float: above the cleft between the hemispheres. */
export function corePositions(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const t = count === 1 ? 0.5 : index / (count - 1);
    const z = 0.42 - 0.74 * t;
    // Along the curve of the crown, a little above it.
    cores.push([0, HEMI_Y + HEMI_R[1] * Math.sqrt(1 - (z / HEMI_R[2]) ** 2) + 0.06, z]);
  }
  return cores;
}

/**
 * The arc of a synapse from `a` to `b`: a quadratic curve whose middle bends toward the brain's
 * center, more for long links than for a folder's short ones, so synapses run through the brain
 * like fibres instead of cutting straight across.
 */
export function curvePoint(a: Vec3, b: Vec3, bend: number, t: number): Vec3 {
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const mz = (a[2] + b[2]) / 2;
  const cx = mx * (1 - bend);
  const cy = my * (1 - bend);
  const cz = mz * (1 - bend);
  const u = 1 - t;
  return [
    u * u * a[0] + 2 * u * t * cx + t * t * b[0],
    u * u * a[1] + 2 * u * t * cy + t * t * b[1],
    u * u * a[2] + 2 * u * t * cz + t * t * b[2],
  ];
}

/** How strongly a synapse bends toward the center. */
export function bendOf(kind: Synapse["kind"] | "thought", length: number): number {
  if (kind === "tree") return 0.06;
  if (kind === "thought") return -0.12;
  return Math.min(0.55, 0.18 + length * 0.3);
}

/** A neuron's position as a vector. */
export function positionOf(positions: Float32Array, index: number): Vec3 {
  return [positions[index * 3] ?? 0, positions[index * 3 + 1] ?? 0, positions[index * 3 + 2] ?? 0];
}
