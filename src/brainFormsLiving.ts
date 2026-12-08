// Three living shapes of the second brain (ADR 0040, "Shapes"): a coral reef whose folders grow
// as branching colonies from the sea floor, a mycelium whose folders spread as a flat network of
// threads, and a swarm whose files fly together and part where an agent works. Pure and
// deterministic (seeded by the paths); tested in brainShapes.test.ts.

import type { Neuron, Synapse } from "./brain";
import {
  bell,
  DUST_COUNT,
  emptyLayout,
  frameOf,
  GOLDEN,
  pointAt,
  randomOf,
  setPoint,
  specksOf,
  TAU,
  treeOrder,
  turnZ,
  unit,
  type Dust,
  type Speck,
} from "./brainForms";
import { fromCloud } from "./brainFormsBuilt";
import { dustArray, shareOut, siblingSlots } from "./brainFormParts";
import { hashText, relax, seededRandom, type BrainLayout, type Vec3 } from "./brainLayout";

/** A bent piece of a branch or a thread: from `from` to `to`, bowing through `bow`. */
interface Strand {
  from: Vec3;
  to: Vec3;
  bow: Vec3;
  width: number;
}

function strandAt(strand: Strand, t: number): Vec3 {
  const u = 1 - t;
  return [
    u * u * strand.from[0] + 2 * u * t * strand.bow[0] + t * t * strand.to[0],
    u * u * strand.from[1] + 2 * u * t * strand.bow[1] + t * t * strand.to[1],
    u * u * strand.from[2] + 2 * u * t * strand.bow[2] + t * t * strand.to[2],
  ];
}

function strandLength(strand: Strand): number {
  const [a, b] = [strand.from, strand.to];
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/** Dust along strands, `budget` specks shared by length times width, each a little off its line. */
function strandSpecks(strands: readonly Strand[], budget: number, random: () => number): Speck[] {
  const counts = shareOut(
    strands.map((strand) => strandLength(strand) * (0.4 + strand.width * 30)),
    budget,
  );
  const specks: Speck[] = [];
  for (const [index, strand] of strands.entries()) {
    const n = counts[index] ?? 0;
    for (let k = 0; k < n; k += 1) {
      const point = strandAt(strand, (k + random()) / Math.max(1, n));
      const d = unit(bell(random), bell(random), bell(random));
      const off = strand.width * Math.sqrt(random());
      specks.push({
        point: [point[0] + d[0] * off, point[1] + d[1] * off, point[2] + d[2] * off],
        scale: 0.45 + random() * 0.45,
      });
    }
  }
  return specks;
}

// ---------------------------------------------------------------------------------------------
// Coral reef: every top level folder is a colony on the sea floor, its subfolders branch upward

export const SEABED = -0.46;
const REEF_RADIUS = 0.8;
const REEF_TOP = 0.46;
const SEABED_DUST = 620;

/** A direction turned away from `direction` by `angle`, at `turn` around it, pulled up a little. */
function branchOff(direction: Vec3, angle: number, turn: number, lift: number): Vec3 {
  const [a, b] = frameOf(direction);
  const spread = Math.sin(angle);
  const keep = Math.cos(angle);
  return unit(
    direction[0] * keep + (a[0] * Math.cos(turn) + b[0] * Math.sin(turn)) * spread,
    direction[1] * keep + (a[1] * Math.cos(turn) + b[1] * Math.sin(turn)) * spread + lift,
    direction[2] * keep + (a[2] * Math.cos(turn) + b[2] * Math.sin(turn)) * spread,
  );
}

export function layoutCoral(
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const sizes = neurons.map((neuron, index) =>
    neuron.kind === "dir" ? (order.last[index] ?? 0) - (order.first[index] ?? 0) : 1,
  );
  const dirs: Vec3[] = new Array<Vec3>(count).fill([0, 1, 0]);
  const strands: Strand[] = [];
  setPoint(positions, 0, [0, SEABED, 0]);
  const tops = (order.children[0] ?? [])
    .filter((index) => neurons[index]?.kind === "dir")
    .sort((a, b) => (sizes[b] ?? 0) - (sizes[a] ?? 0) || a - b);
  // The colonies stand on the floor in a sunflower, the biggest in the middle.
  for (const [rank, folder] of tops.entries()) {
    const rand = randomOf(seed, neurons, folder);
    const radius = 0.58 * Math.sqrt((rank + 0.5) / Math.max(1, tops.length));
    const turn = rank * GOLDEN + rand() * 0.3;
    const foot: Vec3 = [Math.cos(turn) * radius, SEABED, Math.sin(turn) * radius];
    const direction = unit(Math.cos(turn) * 0.25 + bell(rand) * 0.1, 1, Math.sin(turn) * 0.25);
    const length = 0.12 + 0.1 * Math.sqrt((sizes[folder] ?? 1) / Math.max(1, sizes[0] ?? 1));
    const at: Vec3 = [
      foot[0] + direction[0] * length,
      foot[1] + direction[1] * length,
      foot[2] + direction[2] * length,
    ];
    setPoint(positions, folder, at);
    dirs[folder] = direction;
    strands.push({
      from: foot,
      to: at,
      bow: mid(foot, at, [bell(rand) * 0.02, 0, 0]),
      width: 0.03,
    });
  }
  // Subfolders branch off their parent and curl upward, thinner and shorter with each level.
  const dirSlots = siblingSlots(neurons, order, (kind) => kind === "dir");
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron?.kind !== "dir" || neuron.parent <= 0) continue;
    const slot = dirSlots.slot[index] ?? 0;
    const rand = randomOf(seed, neurons, index);
    const parentDir = dirs[neuron.parent] ?? [0, 1, 0];
    const direction = branchOff(parentDir, 0.45 + 0.4 * rand(), slot * GOLDEN + rand(), 0.35);
    const length = Math.max(0.05, 0.16 * 0.8 ** (neuron.depth - 1)) * (0.8 + 0.4 * rand());
    const from = pointAt(positions, neuron.parent);
    const to: Vec3 = [
      from[0] + direction[0] * length,
      from[1] + direction[1] * length,
      from[2] + direction[2] * length,
    ];
    setPoint(positions, index, to);
    dirs[index] = direction;
    const sway = bell(rand) * 0.03;
    strands.push({
      from,
      to,
      bow: mid(from, to, [sway, 0.01, -sway]),
      width: Math.max(0.008, 0.026 * 0.75 ** (neuron.depth - 1)),
    });
  }
  // Files are polyps round the tip of their branch; the project's own files lie on the floor.
  const fileSlots = siblingSlots(neurons, order, (kind) => kind !== "dir");
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron === undefined || neuron.kind === "dir") continue;
    const slot = fileSlots.slot[index] ?? 0;
    const n = Math.max(1, fileSlots.size[neuron.parent] ?? 0);
    const rand = randomOf(seed, neurons, index);
    if (neuron.parent === 0) {
      const radius = 0.62 + 0.14 * ((slot * 0.618) % 1);
      const turn = slot * GOLDEN * 3 + rand() * 0.2;
      setPoint(positions, index, [
        Math.cos(turn) * radius,
        SEABED + 0.015,
        Math.sin(turn) * radius,
      ]);
      continue;
    }
    const facing = dirs[neuron.parent] ?? [0, 1, 0];
    const [a, b] = frameOf(facing);
    const head = Math.min(0.16, 0.03 + 0.016 * Math.sqrt(n));
    const r = head * Math.sqrt((slot + 0.5) / n);
    const angle = slot * GOLDEN + rand() * 0.3;
    const forward = 0.03 + (r * r) / Math.max(0.03, head);
    const base = pointAt(positions, neuron.parent);
    setPoint(positions, index, [
      base[0] + facing[0] * forward + (a[0] * Math.cos(angle) + b[0] * Math.sin(angle)) * r,
      base[1] + facing[1] * forward + (a[1] * Math.cos(angle) + b[1] * Math.sin(angle)) * r,
      base[2] + facing[2] * forward + (a[2] * Math.cos(angle) + b[2] * Math.sin(angle)) * r,
    ]);
  }
  relax(neurons, synapses, positions, layout.regions, 0.025);
  const scale = fitReef(positions, count);
  for (const strand of strands) {
    strand.from = reefScaled(strand.from, scale);
    strand.to = reefScaled(strand.to, scale);
    strand.bow = reefScaled(strand.bow, scale);
  }
  layout.dust = coralDustOf(strands, seed);
  return layout;
}

function mid(a: Vec3, b: Vec3, off: Vec3): Vec3 {
  return [(a[0] + b[0]) / 2 + off[0], (a[1] + b[1]) / 2 + off[1], (a[2] + b[2]) / 2 + off[2]];
}

function reefScaled(point: Vec3, scale: number): Vec3 {
  return [point[0] * scale, SEABED + (point[1] - SEABED) * scale, point[2] * scale];
}

/** Scales the reef about the middle of its floor so it fills, but never leaves, its room. */
function fitReef(positions: Float32Array, count: number): number {
  let wide = 0;
  let tall = 0;
  for (let index = 0; index < count; index += 1) {
    const point = pointAt(positions, index);
    wide = Math.max(wide, Math.hypot(point[0], point[2]));
    tall = Math.max(tall, point[1] - SEABED);
  }
  const scale = Math.min(
    1.6,
    wide > 1e-6 ? REEF_RADIUS / wide : 1.6,
    tall > 1e-6 ? (REEF_TOP - SEABED) / tall : 1.6,
  );
  for (let index = 0; index < count; index += 1) {
    const point = pointAt(positions, index);
    setPoint(positions, index, [
      point[0] * scale,
      Math.max(SEABED, SEABED + (point[1] - SEABED) * scale),
      point[2] * scale,
    ]);
  }
  return scale;
}

/** The sand of the floor, thin toward its edge, and the branches as thick strands. */
function coralDustOf(strands: readonly Strand[], seed: string): Float32Array {
  const random = seededRandom(hashText(`${seed}\ncoral`));
  const specks: Speck[] = [];
  for (let index = 0; index < SEABED_DUST; index += 1) {
    const radius = REEF_RADIUS * Math.sqrt(random()) * 1.02;
    const turn = random() * TAU;
    specks.push({
      point: [
        Math.cos(turn) * radius,
        SEABED - 0.01 + bell(random) * 0.008,
        Math.sin(turn) * radius,
      ],
      scale: 0.4 + random() * 0.5,
    });
  }
  specks.push(...strandSpecks(strands, DUST_COUNT - specks.length, random));
  return dustArray(specks);
}

/** The reef's own dust for the still picture: six colonies of a fixed reef. */
export const coralDust: Dust = (count) => {
  const random = seededRandom(hashText("hangar-coral-dust"));
  const strands: Strand[] = [];
  const grow = (from: Vec3, direction: Vec3, length: number, depth: number, width: number) => {
    const to: Vec3 = [
      from[0] + direction[0] * length,
      from[1] + direction[1] * length,
      from[2] + direction[2] * length,
    ];
    strands.push({ from, to, bow: mid(from, to, [bell(random) * 0.02, 0, 0]), width });
    if (depth >= 3) return;
    for (let fork = 0; fork < 2 + (random() < 0.4 ? 1 : 0); fork += 1) {
      grow(
        to,
        branchOff(direction, 0.5 + random() * 0.35, fork * 2.4 + random(), 0.35),
        length * 0.78,
        depth + 1,
        width * 0.7,
      );
    }
  };
  for (let colony = 0; colony < 6; colony += 1) {
    const radius = 0.55 * Math.sqrt((colony + 0.5) / 6);
    const turn = colony * GOLDEN;
    grow(
      [Math.cos(turn) * radius, SEABED, Math.sin(turn) * radius],
      unit(Math.cos(turn) * 0.25, 1, Math.sin(turn) * 0.25),
      0.2,
      0,
      0.03,
    );
  }
  return fromCloud(coralDustOf(strands, "hangar-coral-dust"), count);
};

/** Where the cores float: like fish above the middle of the reef. */
export function coralCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.12;
    cores.push([
      Math.cos(turn) * radius,
      0.36 + 0.03 * Math.sin(index * 2.1),
      Math.sin(turn) * radius,
    ]);
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Mycelium: a flat network; every folder takes a slice of the circle as large as its files

const MYCEL_RADIUS = 0.84;
/** The network leans toward the camera, so the default view looks onto it, not along it. */
const MYCEL_TILT = 0.6;
/** The network is a shallow bowl, a little higher at its rim. */
const MYCEL_BOWL = 0.1;
const HAIR_DUST = 700;

function bowl(x: number, z: number, lift: number): Vec3 {
  const r = Math.hypot(x, z) / MYCEL_RADIUS;
  return turnZ([x, -0.06 + MYCEL_BOWL * r * r + lift, z], MYCEL_TILT);
}

export function layoutMycelium(
  neurons: readonly Neuron[],
  _synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const deepest = Math.max(1, ...neurons.map((neuron) => neuron.depth));
  const radiusOf = (depth: number) => MYCEL_RADIUS * (depth / deepest) ** 0.8;
  const weight = (index: number): number =>
    neurons[index]?.kind === "dir"
      ? Math.max(1, (order.last[index] ?? 0) - (order.first[index] ?? 0))
      : 1;
  /** x and z before the bowl and the tilt, kept for the threads. */
  const flat: [number, number][] = new Array<[number, number]>(count).fill([0, 0]);
  const strands: Strand[] = [];
  // Each folder hands the slice of the circle it got on to what it holds, by weight: its files
  // in the middle of the slice, its subfolders around them.
  const spread = (folder: number, from: number, to: number) => {
    const below = order.children[folder] ?? [];
    const files = below.filter((child) => neurons[child]?.kind !== "dir");
    const folders = below.filter((child) => neurons[child]?.kind === "dir");
    const half = Math.ceil(folders.length / 2);
    const items = [...folders.slice(0, half), ...files, ...folders.slice(half)];
    const total = items.reduce((sum, item) => sum + weight(item), 0);
    let at = from;
    for (const item of items) {
      const share = ((to - from) * weight(item)) / Math.max(1, total);
      const neuron = neurons[item];
      if (neuron === undefined) continue;
      const rand = randomOf(seed, neurons, item);
      // A thread wanders: its angle drifts a little with its length.
      const angle = at + share / 2 + bell(rand) * Math.min(0.12, share * 0.3);
      const radius = radiusOf(neuron.depth) * (neuron.kind === "dir" ? 1 : 0.94 + rand() * 0.12);
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      flat[item] = [x, z];
      setPoint(positions, item, bowl(x, z, bell(rand) * 0.012));
      if (neuron.kind === "dir") {
        const [px, pz] = flat[folder] ?? [0, 0];
        const sway = bell(rand) * 0.05;
        strands.push({
          from: bowl(px, pz, 0),
          to: bowl(x, z, 0),
          bow: bowl((px + x) / 2 - (z - pz) * sway, (pz + z) / 2 + (x - px) * sway, 0),
          width: Math.max(0.004, 0.014 * 0.75 ** (neuron.depth - 1)),
        });
        spread(item, at, at + share);
      }
      at += share;
    }
  };
  const turn = seededRandom(hashText(seed))() * TAU;
  spread(0, turn, turn + TAU);
  setPoint(positions, 0, bowl(0, 0, 0));
  layout.dust = myceliumDustOf(strands, positions, order.files, seed);
  return layout;
}

/** The threads between the folders, and fine hairs round the files. */
function myceliumDustOf(
  strands: readonly Strand[],
  positions: Float32Array,
  files: readonly number[],
  seed: string,
): Float32Array {
  const random = seededRandom(hashText(`${seed}\nmycelium`));
  const specks: Speck[] = [];
  const hairs = Math.min(HAIR_DUST, files.length * 6);
  for (let index = 0; index < hairs; index += 1) {
    const file = files[index % Math.max(1, files.length)];
    if (file === undefined) break;
    const point = pointAt(positions, file);
    const d = unit(bell(random), bell(random) * 0.3, bell(random));
    const reach = 0.01 + random() * 0.035;
    specks.push({
      point: [point[0] + d[0] * reach, point[1] + d[1] * reach, point[2] + d[2] * reach],
      scale: 0.35 + random() * 0.3,
    });
  }
  specks.push(...strandSpecks(strands, DUST_COUNT - specks.length, random));
  return dustArray(specks);
}

/** The mycelium's own dust for the still picture: a fixed network spreading from the middle. */
export const myceliumDust: Dust = (count) => {
  const random = seededRandom(hashText("hangar-mycelium-dust"));
  const strands: Strand[] = [];
  const grow = (x: number, z: number, angle: number, length: number, depth: number) => {
    const nx = x + Math.cos(angle) * length;
    const nz = z + Math.sin(angle) * length;
    const sway = bell(random) * 0.1;
    strands.push({
      from: bowl(x, z, 0),
      to: bowl(nx, nz, 0),
      bow: bowl((x + nx) / 2 - (nz - z) * sway, (z + nz) / 2 + (nx - x) * sway, 0),
      width: 0.012 * 0.75 ** depth,
    });
    if (depth >= 3 || Math.hypot(nx, nz) > MYCEL_RADIUS * 0.85) return;
    for (const side of [-1, 1]) {
      grow(nx, nz, angle + side * (0.3 + random() * 0.35), length * 0.85, depth + 1);
    }
  };
  for (let thread = 0; thread < 7; thread += 1) {
    grow(0, 0, (thread / 7) * TAU + random() * 0.3, 0.2, 0);
  }
  const positions = new Float32Array(0);
  return fromCloud(myceliumDustOf(strands, positions, [], "hangar-mycelium-dust"), count);
};

/** Where the cores float: a small ring in the middle of the network, just above it. */
export function myceliumCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.09;
    cores.push(bowl(Math.cos(turn) * radius, Math.sin(turn) * radius, 0.06));
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Swarm: the files fly as one flock along a figure eight; where an agent works, it makes room

/** A point on the flock's path, `s` from 0 to 1 once round. */
function flightPath(s: number): Vec3 {
  const turn = s * TAU;
  return [0.6 * Math.sin(turn), 0.14 * Math.sin(2 * turn + 0.6), 0.32 * Math.sin(2 * turn)];
}

/** How thick the flock is at `s`: it bunches and thins like a murmuration. */
function flockWidth(s: number): number {
  return 0.05 + 0.04 * (0.5 + 0.5 * Math.sin(s * TAU * 3 + 0.8));
}

export function layoutSwarm(
  neurons: readonly Neuron[],
  _synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  // Each file takes its place on the path in the walk's order, so a folder's files fly together.
  const total = Math.max(1, order.files.length);
  for (const [rank, file] of order.files.entries()) {
    const rand = randomOf(seed, neurons, file);
    const s = (rank + 0.5) / total;
    const center = flightPath(s);
    const width = flockWidth(s);
    setPoint(positions, file, [
      center[0] + bell(rand) * width * 1.4,
      center[1] + bell(rand) * width,
      center[2] + bell(rand) * width * 1.4,
    ]);
  }
  // A folder flies in the middle of its files; one without files with its parent.
  for (let index = 1; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const from = order.first[index] ?? 0;
    const to = order.last[index] ?? 0;
    if (to <= from) {
      setPoint(positions, index, pointAt(positions, neurons[index]?.parent ?? 0));
      continue;
    }
    const s = ((from + to) / 2 + 0.5) / total;
    setPoint(positions, index, flightPath(s));
  }
  setPoint(positions, 0, [0, 0, 0]);
  return layout;
}

/** How far the swarm keeps away from an agent at work. */
export const SWARM_CLEARING = 0.2;

/**
 * The swarm making room: every point closer than `radius` to one of `avoid` moves out along the
 * line from it, the nearest the most, so a clearing opens round each working agent. A new array;
 * the same input always gives the same result.
 */
export function dodgeSwarm(
  positions: Float32Array,
  avoid: readonly Vec3[],
  radius: number = SWARM_CLEARING,
): Float32Array {
  const out = Float32Array.from(positions);
  if (avoid.length === 0) return out;
  for (let index = 0; index < out.length; index += 3) {
    let x = out[index] ?? 0;
    let y = out[index + 1] ?? 0;
    let z = out[index + 2] ?? 0;
    for (const [ax, ay, az] of avoid) {
      const dx = x - ax;
      const dy = y - ay;
      const dz = z - az;
      const distance = Math.hypot(dx, dy, dz);
      if (distance >= radius) continue;
      // Straight up when a point sits exactly on the agent: any fixed way out will do.
      const [ux, uy, uz] =
        distance < 1e-6 ? [0, 1, 0] : [dx / distance, dy / distance, dz / distance];
      const moved = distance + (radius - distance) * 0.8;
      x = ax + ux * moved;
      y = ay + uy * moved;
      z = az + uz * moved;
    }
    out[index] = x;
    out[index + 1] = y;
    out[index + 2] = z;
  }
  return out;
}

export const swarmDust: Dust = (count) =>
  specksOf(
    count,
    (random) => {
      const s = random();
      const center = flightPath(s);
      const width = flockWidth(s) * 1.3;
      return {
        point: [
          center[0] + bell(random) * width * 1.4,
          center[1] + bell(random) * width,
          center[2] + bell(random) * width * 1.4,
        ],
        scale: 0.4 + random() * 0.5,
      };
    },
    "hangar-swarm-dust",
  );

/** Where the cores float: inside the flock, apart along its path, so it parts round them. */
export function swarmCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const s = (0.15 + index * 0.6180339887) % 1;
    const point = flightPath(s);
    cores.push([point[0], point[1] + 0.03, point[2]]);
  }
  return cores;
}
