// The second brain as a bonsai (ADR 0040, "Shapes"), the same in both drawings: a bent trunk in a
// shallow tray, and on its branches flat pads of leaves. The files lie on the pads, a folder's
// files side by side on one pad (a big folder takes several, small ones share one); the project's
// own files lie on the moss, where the roots run. The plan also carries what a body needs
// (brainBodyTree.ts): the pads, their branches, the trunk and the ground. Pure and deterministic
// (seeded by the project's folder); tested in brainBonsai.test.ts and brainShapes.test.ts.

import type { Neuron } from "./brain";
import { sampleNeurons } from "./brainBodyParts";
import {
  assignPatches,
  bell,
  emptyLayout,
  GOLDEN,
  randomOf,
  setPoint,
  specksOf,
  TAU,
  treeOrder,
  unit,
  type Dust,
  type Speck,
} from "./brainForms";
import { hashText, seededRandom, type BrainLayout, type Vec3 } from "./brainLayout";

/** The root of the project: the foot of the trunk. */
export const TREE_FOOT: Vec3 = [0, -0.54, 0];
/** Where the trunk ends, inside the topmost pad. */
const TRUNK_TOP = 0.44;
/** The part of the trunk the branches leave it from, from its foot (0) to its top (1). */
const LOWEST_BRANCH = 0.36;
const HIGHEST_BRANCH = 0.86;

/** The tray, half as wide and as deep as it is, and the heights of its floor and its rim. */
export const TRAY = { width: 0.42, depth: 0.29, floor: -0.69, rim: -0.575 } as const;

/**
 * Pads a bonsai has at least, however small the project, and at most, however big; `folders`: more
 * folders than this share pads, so there is room left to spread the biggest ones.
 */
export const PADS = { least: 7, folders: 9, most: 12 } as const;
/** A folder of fewer files than this stays on one pad. */
const SPLIT_FROM = 8;
/** How high a pad is for its width, and how far its leaves reach down round its edge. */
const FLAT = 0.48;
const EDGE = -0.12;

/** One flat cloud of leaves at the end of its branch. */
export interface Pad {
  /** The files on it, those of a folder one after the other. */
  files: readonly number[];
  center: Vec3;
  radius: number;
  /** Where its branch leaves the trunk (0 the foot, 1 the top); 1 for the one on the top. */
  at: number;
  /** The branch from the trunk into the pad. */
  branch: readonly Vec3[];
  /** Turns the pad's lumps, so no two look alike. */
  turn: number;
}

export interface Bonsai {
  layout: BrainLayout;
  pads: readonly Pad[];
  /** The project's own files, on the moss. */
  roots: readonly number[];
}

/** A place on the trunk's middle line: it leans out and comes back, as an old tree does. */
export function trunkAt(t: number): Vec3 {
  return [
    TREE_FOOT[0] + 0.16 * Math.sin(TAU * 0.95 * t) * (1 - 0.3 * t),
    TREE_FOOT[1] + (TRUNK_TOP - TREE_FOOT[1]) * t,
    TREE_FOOT[2] + 0.07 * Math.sin(TAU * 0.6 * t),
  ];
}

/** Half the trunk's width at `t`: stout, with a foot that spreads into the roots. */
export function trunkWidth(t: number): number {
  return 0.016 + 0.062 * Math.max(0, 1 - t) ** 0.8 + 0.06 * Math.exp(-t * 20);
}

/** The height of the moss at (x, z): a low mound that falls toward the tray's rim. */
export function mossAt(x: number, z: number): number {
  return TREE_FOOT[1] - 0.01 - 0.048 * ((x / TRAY.width) ** 2 + (z / TRAY.depth) ** 2);
}

/** A point on the tray's outline, an oblong with round corners, `share` of the way out. */
export function trayEdge(turn: number, share: number): [number, number] {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const round = (c ** 4 + s ** 4) ** -0.25;
  return [c * round * TRAY.width * share, s * round * TRAY.depth * share];
}

/** The balls of leaves round the one in the middle that make up a pad. */
const PUFFS = 6;

/** How far a pad reaches in the direction `d`: a few balls of leaves grown together, about 1. */
function cloud(d: Vec3, turn: number): number {
  let far = 0.72;
  for (let puff = 0; puff < PUFFS; puff += 1) {
    const angle = (puff * TAU) / PUFFS + turn + 0.35 * Math.sin(puff * 2.7 + turn);
    const out = 0.54 + 0.07 * Math.sin(puff * 4.1 + turn * 2);
    const up = 0.16 + 0.14 * Math.sin(puff * 1.9 + turn * 3);
    const radius = 0.41 + 0.05 * Math.cos(puff * 3.3 + turn);
    // Where the ray from the middle leaves this ball.
    const near = d[0] * Math.cos(angle) * out + d[1] * up + d[2] * Math.sin(angle) * out;
    const rest = near ** 2 - out ** 2 - up ** 2 + radius ** 2;
    if (rest > 0) far = Math.max(far, near + Math.sqrt(rest));
  }
  return far;
}

/** The skin of a pad in the direction `d`: a flat cloud of leaves; `share` goes inside or beyond. */
export function padSkin(pad: Pad, d: Vec3, share = 1): Vec3 {
  const r = pad.radius * cloud(d, pad.turn) * share;
  // Below its edge a pad is nearly flat, as the gardener cuts it.
  const high = d[1] > 0 ? FLAT * 1.2 : FLAT * 0.35;
  return [pad.center[0] + d[0] * r, pad.center[1] + d[1] * r * high, pad.center[2] + d[2] * r];
}

/** A curve from `a` to `b` that leaves along `lead` and eases into its end. */
export function bough(a: Vec3, b: Vec3, lead: Vec3, steps: number): Vec3[] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * 0.45;
  const mid: Vec3 = [a[0] + lead[0] * length, a[1] + lead[1] * length, a[2] + lead[2] * length];
  return Array.from({ length: steps + 1 }, (_, step): Vec3 => {
    const t = step / steps;
    const u = 1 - t;
    return [
      u * u * a[0] + 2 * u * t * mid[0] + t * t * b[0],
      u * u * a[1] + 2 * u * t * mid[1] + t * t * b[1],
      u * u * a[2] + 2 * u * t * mid[2] + t * t * b[2],
    ];
  });
}

/** The place `t` (0 to 1) of the way along a branch. */
function alongBough(branch: readonly Vec3[], t: number): Vec3 {
  const step = Math.min(branch.length - 2, Math.floor(t * (branch.length - 1)));
  const [a, b] = [branch[step] ?? TREE_FOOT, branch[step + 1] ?? TREE_FOOT];
  const u = t * (branch.length - 1) - step;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

/**
 * Hands the files (in depth first order, a list per top folder) to the pads: many folders share,
 * and the biggest are halved, between two of their folders where there is a border near the middle,
 * until there are enough pads and none is far fuller than the others. Lists may be empty: a small
 * project's bonsai has bare pads too.
 */
export function shareFiles(
  neurons: readonly Neuron[],
  folders: readonly (readonly number[])[],
): number[][] {
  const bySize = (a: readonly number[], b: readonly number[]) => b.length - a.length;
  const lists = folders
    .filter((files) => files.length > 0)
    .map((files) => [...files])
    .sort(bySize);
  while (lists.length > PADS.folders) {
    const least = lists.pop() ?? [];
    lists[lists.length - 1]?.push(...least);
    lists.sort(bySize);
  }
  const all = lists.reduce((sum, files) => sum + files.length, 0);
  while (lists.length < PADS.most && (lists[0]?.length ?? 0) >= SPLIT_FROM) {
    // Enough pads, and none far fuller than the others.
    if (lists.length >= PADS.least && (lists[0]?.length ?? 0) * lists.length < 2 * all) break;
    const files = lists.shift() ?? [];
    const middle = files.length / 2;
    let cut = Math.round(middle);
    let best = Infinity;
    for (let at = Math.ceil(files.length / 4); at <= files.length * 0.75; at += 1) {
      const [a, b] = [neurons[files[at - 1] ?? 0], neurons[files[at] ?? 0]];
      if (a === undefined || b === undefined || a.parent === b.parent) continue;
      const off = Math.abs(at - middle);
      if (off < best) [best, cut] = [off, at];
    }
    lists.push(files.slice(0, cut), files.slice(cut));
    lists.sort(bySize);
  }
  while (lists.length < PADS.least) lists.push([]);
  return lists;
}

/** Where the pads hang: the biggest low and far out, the smaller ones higher and closer. */
function hangPads(lists: readonly (readonly number[])[], start: number): Pad[] {
  const most = Math.max(1, lists[0]?.length ?? 1);
  const crowd = Math.min(1, Math.sqrt((PADS.least + 1) / lists.length));
  const branches = lists.length - 1;
  return lists.map((files, rank): Pad => {
    const full = 0.72 + 0.28 * Math.sqrt(files.length / most);
    // The second biggest is the crown on the trunk's top; the others take the branches in turn.
    if (rank === 1) {
      const top = trunkAt(1);
      const center: Vec3 = [top[0], top[1] + 0.03, top[2]];
      return { files, center, radius: 0.25 * full, at: 1, branch: [], turn: start };
    }
    const slot = rank === 0 ? 0 : rank - 1;
    const up = slot / Math.max(1, branches - 1);
    const at = LOWEST_BRANCH + (HIGHEST_BRANCH - LOWEST_BRANCH) * up;
    const from = trunkAt(at);
    const turn = start + slot * 2.3;
    const reach = 0.56 - 0.24 * up;
    const [x, z] = [Math.cos(turn), Math.sin(turn)];
    const center: Vec3 = [x * reach, from[1] + 0.02 - 0.04 * (1 - up), z * reach];
    const radius = (0.29 - 0.1 * up) * full * crowd;
    const end: Vec3 = [center[0], center[1] - radius * FLAT * 0.2, center[2]];
    return { files, center, radius, at, branch: bough(from, end, unit(x, 0.5, z), 8), turn };
  });
}

/** `count` directions over the top of a pad and a little round its edge, evenly. */
function padSpots(count: number, turn: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const y = 1 - (1 - EDGE) * ((index + 0.5) / count);
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const angle = index * GOLDEN + turn;
    return [Math.cos(angle) * ring, y, Math.sin(angle) * ring];
  });
}

export function growBonsai(neurons: readonly Neuron[], seed: string): Bonsai {
  const count = neurons.length;
  const layout = emptyLayout(count);
  const start = seededRandom(hashText(`${seed}\nbonsai`))() * 0.8 - 0.2;
  if (count === 0) return { layout, pads: hangPads(shareFiles(neurons, []), start), roots: [] };
  const order = treeOrder(neurons);
  const { positions } = layout;
  setPoint(positions, 0, TREE_FOOT);
  const own = order.children[0] ?? [];
  const folders = own
    .filter((index) => neurons[index]?.kind === "dir")
    .map((index) => order.files.slice(order.first[index] ?? 0, order.last[index] ?? 0));
  const pads = hangPads(shareFiles(neurons, folders), start);

  // Each file on its pad, a folder's files in one patch of it.
  const padOf = new Map<number, number>();
  const facing = new Map<number, Vec3>();
  for (const [index, pad] of pads.entries()) {
    const spots = padSpots(pad.files.length, pad.turn);
    const patches = assignPatches(spots);
    for (const [rank, file] of pad.files.entries()) {
      const d = spots[patches[rank] ?? 0] ?? [0, 1, 0];
      padOf.set(file, index);
      facing.set(file, d);
      setPoint(positions, file, padSkin(pad, d, 1.05));
    }
  }

  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron?.kind !== "dir") continue;
    const files = order.files.slice(order.first[index] ?? 0, order.last[index] ?? 0);
    const rand = randomOf(seed, neurons, index);
    setPoint(positions, index, folderSpot(neuron.depth, files, pads, padOf, facing, rand));
  }

  // The project's own files lie on the moss round the trunk.
  const roots = own.filter((index) => neurons[index]?.kind !== "dir");
  for (const [slot, index] of roots.entries()) {
    const turn = slot * GOLDEN + start;
    const out = 0.36 + 0.46 * Math.sqrt((slot + 0.5) / roots.length);
    const [x, z] = trayEdge(turn, out);
    setPoint(positions, index, [x, mossAt(x, z) + 0.012, z]);
  }
  return { layout, pads, roots };
}

/**
 * Where a folder sits: over the middle of its files on a pad; on the branch when the whole pad is
 * its own; on the trunk when its files take several pads or it has none.
 */
function folderSpot(
  depth: number,
  files: readonly number[],
  pads: readonly Pad[],
  padOf: ReadonlyMap<number, number>,
  facing: ReadonlyMap<number, Vec3>,
  random: () => number,
): Vec3 {
  // Nested folders with nothing beside them follow each other, ever closer but never on one spot.
  const nested = 1 - 1 / (depth + 1);
  const on = new Set(files.map((file) => padOf.get(file) ?? 0));
  const [first] = on;
  const pad = first === undefined ? undefined : pads[first];
  if (pad === undefined || on.size > 1) {
    let at = 0.12 + 0.12 * random();
    if (on.size > 1) {
      for (const index of on) at += ((pads[index]?.at ?? 0) * 0.8) / on.size;
    }
    const turn = random() * TAU;
    const middle = trunkAt(Math.min(0.92, at));
    const skin = trunkWidth(Math.min(0.92, at)) + 0.012;
    return [middle[0] + Math.cos(turn) * skin, middle[1], middle[2] + Math.sin(turn) * skin];
  }
  if (files.length === pad.files.length && pad.branch.length > 0) {
    const [x, y, z] = alongBough(pad.branch, 0.1 + 0.85 * nested);
    return [x, y + 0.03, z];
  }
  let sum: Vec3 = [0, 0.05, 0];
  for (const file of files) {
    const d = facing.get(file) ?? [0, 1, 0];
    sum = [sum[0] + d[0], sum[1] + d[1], sum[2] + d[2]];
  }
  return padSkin(pad, unit(...sum), 1 + 0.3 * nested);
}

/** Specks strewn along the whole bonsai: its outline where nothing but points draws it. */
export function bonsaiSpecks({ pads }: Bonsai, count: number, seed: string): Speck[] {
  const around = (random: () => number, at: Vec3, radius: number): Vec3 => {
    const d = unit(bell(random), bell(random), bell(random));
    return [at[0] + d[0] * radius, at[1] + d[1] * radius, at[2] + d[2] * radius];
  };
  const branched = pads.filter((pad) => pad.branch.length > 0);
  const area = pads.reduce((sum, pad) => sum + pad.radius ** 2, 0);
  return specksOf(
    count,
    (random) => {
      const pick = random();
      const scale = 0.5 + random() * 0.6;
      if (pick < 0.2) {
        const t = random() ** 1.2;
        return { point: around(random, trunkAt(t), trunkWidth(t)), scale: scale * 1.6 };
      }
      if (pick < 0.32) {
        const { branch } = branched[Math.floor(random() * branched.length)] ?? { branch: [] };
        const at = alongBough(branch, random());
        return { point: around(random, at, 0.012), scale: scale * 1.4 };
      }
      if (pick < 0.8) {
        let left = random() * area;
        const pad = pads.find((entry) => (left -= entry.radius ** 2) <= 0) ?? pads[0];
        if (pad === undefined) return null;
        const y = random() * 1.35 - 0.35;
        const turn = random() * TAU;
        const ring = Math.sqrt(1 - y * y);
        const d: Vec3 = [Math.cos(turn) * ring, y, Math.sin(turn) * ring];
        return { point: padSkin(pad, d, 0.94 + random() * 0.08), scale: scale * 0.8 };
      }
      const turn = random() * TAU;
      if (pick < 0.86) {
        const [x, z] = trayEdge(turn, Math.sqrt(random()) * 0.92);
        return { point: [x, mossAt(x, z), z], scale: scale * 0.7 };
      }
      // The tray: its rim, the line of its floor, and a few specks between them.
      const line = random();
      const down = line < 0.5 ? 0 : line < 0.8 ? 1 : random();
      const [x, z] = trayEdge(turn, 1 - 0.14 * down);
      return { point: [x, TRAY.rim + (TRAY.floor - TRAY.rim) * down, z], scale: scale * 1.4 };
    },
    seed,
  );
}

/** The bonsai of a made up project, for the settings' picture and the glide between two shapes. */
export const treeDust: Dust = (count) =>
  bonsaiSpecks(growBonsai(sampleNeurons(), "hangar-tree-dust"), count, "hangar-tree-dust");

/** Where the cores float: like lanterns round the trunk, below the lowest branches. */
export function treeCores(count: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const turn = 2.1 + index * GOLDEN;
    return [Math.cos(turn) * 0.3, -0.36 + 0.03 * (index % 3), Math.sin(turn) * 0.3];
  });
}
