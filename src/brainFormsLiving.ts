// Three living shapes of the second brain (ADR 0040, "Shapes"): a coral reef whose folders are
// corals on one rock, a mycelium whose folders are mushrooms joined by a web below the floor, and a
// swarm whose files are the fish of one school that parts where an agent works. Pure and
// deterministic (seeded by the paths); tested in brainShapes.test.ts. Their bodies are built in
// brainBodyCoral.ts, brainBodyMycelium.ts and brainBodySwarm.ts.

import type { Neuron, Synapse } from "./brain";
import { coralOf, reefBody, reefGround, REEF_RADIUS, SEABED, type Colony } from "./brainBodyCoral";
import {
  capSpot,
  floorAt,
  FLOOR_RADIUS,
  myceliumBody,
  WEB,
  type Joint,
  type Mushroom,
} from "./brainBodyMycelium";
import { bodySpecks, sampleNeurons } from "./brainBodyParts";
import { fishBody, flockSpecks } from "./brainBodySwarm";
import {
  emptyLayout,
  fileCounts,
  GOLDEN,
  pointAt,
  randomOf,
  setPoint,
  TAU,
  treeOrder,
  type Dust,
  type TreeOrder,
} from "./brainForms";
import { growingFolders, ownFiles } from "./brainFormsBuilt";
import type { BrainLayout, Vec3 } from "./brainLayout";
import { FLOCK_FLOATS } from "./brainMesh";
import { stillMotion } from "./brainOrbits";

// ---------------------------------------------------------------------------------------------
// Coral reef: every folder with files is a coral on one rock, its files are the coral's polyps

export function layoutCoral(
  neurons: readonly Neuron[],
  _synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  // The biggest coral on top of the rock, the others round it in a sunflower.
  const { growing, own } = standing(neurons, order);
  const most = Math.max(1, growing[0]?.files.length ?? 1);
  const room = Math.min(0.5, Math.max(0.1, 1.3 / Math.sqrt(Math.max(1, growing.length))));
  const colonies: Colony[] = [];
  for (const [rank, { folder, files }] of growing.entries()) {
    const rand = randomOf(seed, neurons, folder);
    const out = growing.length === 1 ? 0 : Math.sqrt((rank + 0.3) / growing.length);
    const turn = rank * GOLDEN + 3.1 + rand() * 0.3;
    const radius = REEF_RADIUS * 0.74 * out;
    const share = Math.sqrt(files.length / most);
    const { kind, material } = coralOf(rank);
    colonies.push({
      kind,
      material,
      x: Math.cos(turn) * radius,
      z: Math.sin(turn) * radius,
      size: room * (0.66 + 0.34 * share) * (1.04 - 0.2 * out),
      files: files.length,
    });
  }
  const { body, perches } = reefBody(colonies, seed);
  layout.body = body;
  for (const [rank, { files }] of growing.entries()) {
    for (const [slot, file] of files.entries()) {
      setPoint(positions, file, perches[rank]?.[slot] ?? [0, SEABED, 0]);
    }
  }
  const grounded = (index: number, x: number, z: number, lift: number) => {
    setPoint(positions, index, [x, Math.max(SEABED, reefGround(x, z)) + lift, z]);
  };
  // A folder lies at the foot of its coral, on the outer side; one without files on the sand.
  const stands = new Map(growing.map(({ folder }, rank) => [folder, colonies[rank]]));
  for (let index = 1; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const colony = stands.get(index);
    const rand = randomOf(seed, neurons, index);
    const turn = colony === undefined ? rand() * TAU : Math.atan2(colony.z, colony.x);
    const radius =
      colony === undefined
        ? REEF_RADIUS * 0.86
        : Math.min(REEF_RADIUS * 0.9, Math.hypot(colony.x, colony.z) + colony.size * 0.4);
    grounded(index, Math.cos(turn) * radius, Math.sin(turn) * radius, 0.022);
  }
  // The project's own files lie on the sand round the rock like shells, the project in front.
  for (const [slot, file] of own.entries()) {
    const turn = 2.2 + ((slot + 1) / (own.length + 1)) * (TAU - 0.5);
    const radius = REEF_RADIUS * (0.84 + 0.07 * ((slot * 0.618) % 1));
    grounded(file, Math.cos(turn) * radius, Math.sin(turn) * radius, 0.018);
  }
  grounded(0, -0.69, 0.27, 0.034);
  return layout;
}

/** A folder and the files it holds directly. */
interface Holding {
  folder: number;
  files: number[];
}

/**
 * What grows: every folder with files of its own, the fullest first, and the project's own files
 * apart. A project without folders grows as one, with all its files on it.
 */
function standing(
  neurons: readonly Neuron[],
  order: TreeOrder,
): { growing: Holding[]; own: number[] } {
  const growing = growingFolders(neurons, order)
    .filter((folder) => folder !== 0)
    .map((folder) => ({ folder, files: ownFiles(neurons, order, folder) }))
    .sort((a, b) => b.files.length - a.files.length || a.folder - b.folder);
  const own = ownFiles(neurons, order, 0);
  if (growing.length > 0 || own.length === 0) return { growing, own };
  return { growing: [{ folder: 0, files: own }], own: [] };
}

export const coralDust: Dust = (count) =>
  bodySpecks(layoutCoral(sampleNeurons(), [], "hangar-coral-dust"), count, "hangar-coral-dust");

/** Where the cores float: like divers round the reef, above the corals at its edge. */
export function coralCores(count: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const turn = 2.5 + index * GOLDEN;
    return [Math.cos(turn) * 0.58, 0.2 + 0.05 * Math.sin(index * 2.1), Math.sin(turn) * 0.58];
  });
}

// ---------------------------------------------------------------------------------------------
// Mycelium: every folder with files is a mushroom, its files sit on the cap; the folders
// themselves are the knots of the web below the floor, joined as the folder tree joins them

/** Cap colors in turn: fly agarics among brown ones. */
const CAPS = ["warm", "wood", "warm", "cortex"] as const;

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
  const { growing, own } = standing(neurons, order);
  const most = Math.max(1, growing[0]?.files.length ?? 1);
  const room = Math.min(0.27, Math.max(0.036, 0.6 / Math.sqrt(Math.max(1, growing.length))));
  const mushrooms: Mushroom[] = [];
  const knots = new Map<number, Vec3>([[0, WEB]]);
  for (const [rank, { folder, files }] of growing.entries()) {
    const rand = randomOf(seed, neurons, folder);
    const out = growing.length === 1 ? 0 : Math.sqrt((rank + 0.3) / growing.length);
    const turn = rank * GOLDEN + 2.2 + rand() * 0.25;
    const radius = FLOOR_RADIUS * 0.74 * out;
    const share = Math.sqrt(files.length / most);
    const cap = room * (0.6 + 0.4 * share) * (1.05 - 0.2 * out);
    const x = Math.cos(turn) * radius;
    const z = Math.sin(turn) * radius;
    const foot: Vec3 = [x, floorAt(x, z), z];
    // The middle ones stand tallest, so the caps rise like a roof and hide each other little.
    const tall = cap * (1.15 + rand() * 0.5) + 0.34 * (1 - out) * (0.5 + 0.5 * share) + 0.03;
    const knot: Vec3 = [x * 1.02, -0.36 - 0.1 * rand() - 0.05 * (1 - out), z * 1.02];
    mushrooms.push({
      foot,
      head: [x + Math.cos(turn) * tall * 0.12, foot[1] + tall, z + Math.sin(turn) * tall * 0.12],
      cap,
      dome: rank % 3 === 2 ? 0.95 + rand() * 0.2 : 0.6 + rand() * 0.16,
      material: CAPS[rank % CAPS.length] ?? "warm",
      knot,
    });
    if (folder !== 0) knots.set(folder, knot);
  }
  // A folder that holds only folders is a knot between them, a little deeper.
  for (let index = count - 1; index > 0; index -= 1) {
    if (neurons[index]?.kind !== "dir" || knots.has(index)) continue;
    const below = (order.children[index] ?? []).flatMap((child) => {
      const knot = knots.get(child);
      return knot === undefined ? [] : [knot];
    });
    const rand = randomOf(seed, neurons, index);
    const turn = rand() * TAU;
    const sum = below.reduce<Vec3>((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [0, 0, 0]);
    const many = Math.max(1, below.length);
    knots.set(
      index,
      below.length === 0
        ? [Math.cos(turn) * 0.45, -0.4 - 0.08 * rand(), Math.sin(turn) * 0.45]
        : [(sum[0] / many) * 0.8, Math.max(-0.6, sum[1] / many - 0.05), (sum[2] / many) * 0.8],
    );
  }
  const sizes = fileCounts(neurons, order);
  const joints: Joint[] = [];
  for (const [index, knot] of knots) {
    setPoint(positions, index, knot);
    if (index === 0) continue;
    const share = Math.sqrt((sizes[index] ?? 0) / Math.max(1, sizes[0] ?? 1));
    joints.push({
      from: knot,
      to: knots.get(neurons[index]?.parent ?? 0) ?? WEB,
      wide: 0.0075 + 0.009 * share,
    });
  }
  for (const [rank, { files }] of growing.entries()) {
    const mushroom = mushrooms[rank];
    if (mushroom === undefined) continue;
    for (const [slot, file] of files.entries()) {
      setPoint(positions, file, capSpot(mushroom, slot, files.length));
    }
  }
  // The project's own files are the young ends of the web.
  const ends = own.map((_, slot): Vec3 => {
    const turn = slot * GOLDEN + 0.9;
    const far = 0.2 + 0.3 * Math.sqrt((slot + 0.5) / own.length);
    return [Math.cos(turn) * far, -0.6 - 0.05 * ((slot * 0.754) % 1), Math.sin(turn) * far];
  });
  for (const [slot, file] of own.entries()) setPoint(positions, file, ends[slot] ?? WEB);
  layout.body = myceliumBody(mushrooms, joints, ends.slice(0, 60), seed);
  return layout;
}

export const myceliumDust: Dust = (count) =>
  bodySpecks(
    layoutMycelium(sampleNeurons(), [], "hangar-mycelium-dust"),
    count,
    "hangar-mycelium-dust",
  );

/** Where the cores float: like fireflies round the mushrooms, above the floor. */
export function myceliumCores(count: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const turn = 2.45 + index * GOLDEN;
    return [Math.cos(turn) * 0.66, 0.02 + 0.06 * Math.sin(index * 2.1), Math.sin(turn) * 0.66];
  });
}

// ---------------------------------------------------------------------------------------------
// Swarm: every file is a fish of one school that swims one way; where an agent works, it parts

/** Half the school's length, height and depth. */
const SCHOOL: Vec3 = [0.8, 0.62, 0.42];
/** A fish's length in a school of one fish per unit of room, and at most. */
const FISH_ROOM = 0.74;
const FISH_LONG = 0.27;
/** The way the school swims: to the right, seen from the first view's side. */
const COURSE = -1.2;
/** How far the currents carry a fish off its place and back. */
const SCHOOL_DRIFT = 0.016;

/** A place in the school (x along its course) turned into the world. */
function onCourse(x: number, y: number, z: number): Vec3 {
  const [c, s] = [Math.cos(COURSE), Math.sin(COURSE)];
  return [x * c + z * s, y, -x * s + z * c];
}

/** The school's middle line: a slow curve, so from every side some fish show their flank. */
function bendAt(x: number): { y: number; z: number; yaw: number; pitch: number } {
  return {
    y: 0.07 * Math.sin(x * 2.4),
    z: 0.13 * Math.sin(x * 2.1 + 0.4),
    yaw: -Math.atan(0.13 * 2.1 * Math.cos(x * 2.1 + 0.4)),
    pitch: Math.atan(0.07 * 2.4 * Math.cos(x * 2.4)),
  };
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
  const total = order.files.length;
  const flock = new Float32Array(count * FLOCK_FLOATS);
  // Even places in a drop, blunt in front and thin at the end: slices of equal room along its
  // length, and in each evenly up and down as well as in depth, so few fish hide others from the
  // side. In the walk's order, so a folder's files swim together.
  const long = Math.min(FISH_LONG, FISH_ROOM / Math.cbrt(Math.max(1, total)));
  const fill = Math.min(1, 0.45 + 0.07 * Math.sqrt(total));
  const widths = Array.from({ length: 101 }, (_, step) => {
    const t = step / 100;
    return Math.sqrt(Math.max(0, Math.sin(Math.PI * t ** 0.72))) * (1 - 0.25 * t) + 0.02;
  });
  const sums: number[] = [];
  widths.reduce((sum, width) => {
    sums.push(sum + width * width);
    return sum + width * width;
  }, 0);
  const all = sums[sums.length - 1] ?? 1;
  let step = 0;
  for (const [rank, file] of order.files.entries()) {
    const rand = randomOf(seed, neurons, file);
    const wanted = ((rank + 0.5) / total) * all;
    while (step < 100 && (sums[step] ?? all) < wanted) step += 1;
    const width = widths[step] ?? 0;
    const x = SCHOOL[0] * fill * (1 - (2 * step) / 100) + (rand() - 0.5) * long * 0.5;
    const high = 1.9 * ((rank * 0.6180339887 + 0.31) % 1) - 0.95;
    const deep = (2 * ((rank * 0.7548776662) % 1) - 1) * Math.sqrt(1 - high * high);
    const line = bendAt(x);
    setPoint(
      positions,
      file,
      onCourse(
        x,
        line.y + high * width * fill * SCHOOL[1],
        line.z + deep * width * fill * SCHOOL[2],
      ),
    );
    flock.set(
      [
        COURSE + line.yaw + (rand() - 0.5) * 0.22,
        line.pitch + (rand() - 0.5) * 0.12,
        long * (0.84 + rand() * 0.32),
        rand() * TAU,
      ],
      file * FLOCK_FLOATS,
    );
  }
  // A folder swims in the middle of its files; one without files with its parent.
  for (let index = 1; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const from = order.first[index] ?? 0;
    const to = order.last[index] ?? 0;
    if (to <= from) {
      setPoint(positions, index, pointAt(positions, neurons[index]?.parent ?? 0));
      continue;
    }
    const sum: [number, number, number] = [0, 0, 0];
    for (const file of order.files.slice(from, to)) {
      const at = pointAt(positions, file);
      sum[0] += at[0];
      sum[1] += at[1];
      sum[2] += at[2];
    }
    setPoint(positions, index, [sum[0] / (to - from), sum[1] / (to - from), sum[2] / (to - from)]);
  }
  setPoint(positions, 0, [0, 0, 0]);
  // The fish are what counts: a file rides on its back, smaller than elsewhere.
  layout.scales = new Float32Array(count).fill(0.75);
  const motion = stillMotion(count);
  motion.drift = SCHOOL_DRIFT;
  layout.motion = motion;
  layout.body = { ...fishBody(total), flock };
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
  flockSpecks(layoutSwarm(sampleNeurons(), [], "hangar-swarm-dust"), count, "hangar-swarm-dust");

/** Where the cores float: inside the school, apart along it, so it parts round them. */
export function swarmCores(count: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const x = SCHOOL[0] * (0.5 - ((index * 0.6180339887) % 1) * 1.05);
    const line = bendAt(x);
    return onCourse(x, line.y + 0.03, line.z);
  });
}
