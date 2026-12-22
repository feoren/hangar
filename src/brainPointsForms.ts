// The brain, the globe, the double helix and the tree of the points of light (ADR 0040, "Two
// drawings"): the shapes as they were before each had a body, so files fill them where a body now
// stands. The galaxy and the nebula are the same in both drawings (brainForms.ts), as are the
// helpers. Pure and deterministic (seeded by the paths); tested in brainPointsShapes.test.ts.

import type { Neuron, Synapse } from "./brain";
import {
  assignPatches,
  bell,
  emptyLayout,
  fibonacciSphere,
  fileCounts,
  frameOf,
  GOLDEN,
  pointAt,
  randomOf,
  setPoint,
  specksOf,
  SPHERE_RADIUS,
  TAU,
  treeOrder,
  unit,
  type Dust,
} from "./brainForms";
import {
  hashText,
  relax,
  seededRandom,
  type Anatomy,
  type BrainLayout,
  type Vec3,
} from "./brainLayout";

/** The brain that is only points: its files lie in the thickness of the cortex, not on its folds. */
export const POINTS_BRAIN: Anatomy = {
  cerebellum: { center: [0, -0.34, -0.56], radii: [0.4, 0.17, 0.25] },
  // Fine horizontal folds (folia).
  fullness: (d) => 1 + 0.05 * Math.sin(38 * d[1]),
  cortex: { inner: 0.8, outer: 1.02 },
};

/** Where the cores of `count` sessions float: along the middle between the hemispheres. */
export function brainCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const t = count === 1 ? 0.5 : index / (count - 1);
    cores.push([0, 0.2 + 0.05 * Math.sin(index * 1.7), 0.34 - 0.62 * t]);
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Sphere: every file on one shell, folders just inside below their files, sessions at the center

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
