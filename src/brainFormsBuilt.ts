// Three built shapes of the second brain (ADR 0040, "Shapes"): a city whose folders are quarters
// and whose files are buildings, a crystal whose folders are columns out of one core with the
// files at their tips, and an atom whose folders and files circle on shells by their depth. Pure
// and deterministic (seeded by the paths); tested in brainShapes.test.ts. Each also draws its dust
// from the project itself (`BrainLayout.dust`): the buildings, the columns, the orbits.

import type { Neuron, Synapse } from "./brain";
import {
  ancestorBelowRoot,
  assignPatches,
  bell,
  DUST_COUNT,
  emptyLayout,
  fibonacciSphere,
  frameOf,
  GOLDEN,
  pointAt,
  randomOf,
  setPoint,
  TAU,
  treeOrder,
  unit,
  type Dust,
  type Speck,
} from "./brainForms";
import { activity, circlePoint, dustArray, lineSpecks, packBall, shareOut } from "./brainFormParts";
import { hashText, seededRandom, type BrainLayout, type Vec3 } from "./brainLayout";
import { circleMiddle, stillMotion } from "./brainOrbits";

// ---------------------------------------------------------------------------------------------
// City: the folders are quarters on a grid, the files buildings as tall as they are active

/** The ground the city stands on, and the half side of its square. */
export const CITY_GROUND = -0.3;
const CITY_HALF = 0.6;
/** The tallest building above the ground, and the lowest. */
const CITY_TOWER = 0.62;
const CITY_LOW = 0.05;
/** The street between two quarters. */
const STREET = 0.04;
/** Dust for the streets; the rest makes the buildings. */
const STREET_DUST = 520;
/** Specks one building takes at most, so a small project's towers stay light. */
const BUILDING_DUST = 48;

/** An axis aligned piece of the ground: its corner, its width along x and its depth along z. */
export interface Lot {
  x: number;
  z: number;
  w: number;
  d: number;
}

/**
 * Cuts `rect` into one piece per weight, each as large as its share: the weights are halved by
 * their sum and the piece along its longer side, again and again. The order of the weights is
 * kept, so the same project always gets the same plan.
 */
export function cutLots(weights: readonly number[], rect: Lot): Lot[] {
  const lots = new Array<Lot>(weights.length);
  const cut = (lo: number, hi: number, piece: Lot) => {
    if (hi <= lo) return;
    if (hi - lo === 1) {
      lots[lo] = piece;
      return;
    }
    let total = 0;
    for (let index = lo; index < hi; index += 1) total += Math.max(1e-6, weights[index] ?? 0);
    let mid = hi - 1;
    let before = 0;
    for (let index = lo; index < hi - 1; index += 1) {
      before += Math.max(1e-6, weights[index] ?? 0);
      if (before >= total / 2) {
        mid = index + 1;
        break;
      }
    }
    let share = 0;
    for (let index = lo; index < mid; index += 1) share += Math.max(1e-6, weights[index] ?? 0);
    share /= total;
    if (piece.w >= piece.d) {
      const w = piece.w * share;
      cut(lo, mid, { ...piece, w });
      cut(mid, hi, { ...piece, x: piece.x + w, w: piece.w - w });
    } else {
      const d = piece.d * share;
      cut(lo, mid, { ...piece, d });
      cut(mid, hi, { ...piece, z: piece.z + d, d: piece.d - d });
    }
  };
  cut(0, weights.length, rect);
  return lots;
}

/** A building: where it stands, how wide and how tall. */
interface Building {
  x: number;
  z: number;
  half: number;
  height: number;
}

export function layoutCity(
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const active = activity(neurons, synapses);

  // The quarters: every top level folder with files, and the project's own files as the old town.
  const quarters: { folder: number; files: number[] }[] = [];
  const own = (order.children[0] ?? []).filter((index) => neurons[index]?.kind !== "dir");
  if (own.length > 0) quarters.push({ folder: 0, files: own });
  for (const folder of order.children[0] ?? []) {
    if (neurons[folder]?.kind !== "dir") continue;
    const files = order.files.slice(order.first[folder] ?? 0, order.last[folder] ?? 0);
    quarters.push({ folder, files });
  }
  // The biggest quarters first, so they take the middle of the plan's first cuts.
  quarters.sort((a, b) => b.files.length - a.files.length || a.folder - b.folder);
  const lots = cutLots(
    quarters.map((quarter) => Math.max(1, quarter.files.length)),
    { x: -CITY_HALF, z: -CITY_HALF, w: CITY_HALF * 2, d: CITY_HALF * 2 },
  );

  const buildings: Building[] = [];
  const builtAt: number[] = new Array<number>(count).fill(-1);
  for (const [rank, quarter] of quarters.entries()) {
    const lot = lots[rank];
    if (lot === undefined) continue;
    const inner = {
      x: lot.x + STREET / 2,
      z: lot.z + STREET / 2,
      w: Math.max(0.01, lot.w - STREET),
      d: Math.max(0.01, lot.d - STREET),
    };
    if (quarter.folder !== 0) {
      setPoint(positions, quarter.folder, [
        inner.x + inner.w / 2,
        CITY_GROUND,
        inner.z + inner.d / 2,
      ]);
    }
    const n = quarter.files.length;
    if (n === 0) continue;
    const columns = Math.max(1, Math.round(Math.sqrt((n * inner.w) / inner.d)));
    const rows = Math.ceil(n / columns);
    const cellW = inner.w / columns;
    const cellD = inner.d / rows;
    for (const [slot, file] of quarter.files.entries()) {
      const rand = randomOf(seed, neurons, file);
      const column = slot % columns;
      const row = Math.floor(slot / columns);
      const x = inner.x + (column + 0.5 + (rand() - 0.5) * 0.3) * cellW;
      const z = inner.z + (row + 0.5 + (rand() - 0.5) * 0.3) * cellD;
      // Most buildings stay low, the most active stand out as towers.
      const height =
        (CITY_LOW + (CITY_TOWER - CITY_LOW) * (active[file] ?? 0) ** 1.4) * (0.94 + rand() * 0.12);
      setPoint(positions, file, [x, CITY_GROUND + height, z]);
      builtAt[file] = buildings.length;
      buildings.push({ x, z, half: Math.min(0.022, Math.min(cellW, cellD) * 0.3), height });
    }
  }
  // Deeper folders stand in the middle of their files, at the foot of the buildings.
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron?.kind !== "dir" || neuron.parent === 0) continue;
    const from = order.first[index] ?? 0;
    const to = order.last[index] ?? 0;
    if (to <= from) {
      const parent = pointAt(positions, neuron.parent);
      setPoint(positions, index, [parent[0], CITY_GROUND, parent[2]]);
      continue;
    }
    let x = 0;
    let z = 0;
    for (let at = from; at < to; at += 1) {
      const point = pointAt(positions, order.files[at] ?? 0);
      x += point[0];
      z += point[2];
    }
    setPoint(positions, index, [x / (to - from), CITY_GROUND, z / (to - from)]);
  }
  // A top level folder without files stands at the edge of the plan, where nothing else is.
  for (const folder of order.children[0] ?? []) {
    const neuron = neurons[folder];
    if (neuron?.kind !== "dir" || (order.last[folder] ?? 0) > (order.first[folder] ?? 0)) continue;
    const rand = randomOf(seed, neurons, folder);
    const turn = rand() * TAU;
    setPoint(positions, folder, [
      Math.cos(turn) * CITY_HALF * 0.5,
      CITY_GROUND,
      Math.sin(turn) * CITY_HALF * 0.5,
    ]);
  }
  setPoint(positions, 0, [0, CITY_GROUND, 0]);
  layout.dust = cityDustOf(lots, buildings, seed);
  return layout;
}

/** The streets around each quarter and a column of light under every building's roof. */
function cityDustOf(lots: readonly Lot[], buildings: readonly Building[], seed: string) {
  const random = seededRandom(hashText(`${seed}\ncity`));
  const specks: Speck[] = [];
  // The streets: the outline of every quarter, spaced by its length.
  const edges: [Vec3, Vec3][] = [];
  for (const lot of lots) {
    const a: Vec3 = [lot.x, CITY_GROUND, lot.z];
    const b: Vec3 = [lot.x + lot.w, CITY_GROUND, lot.z];
    const c: Vec3 = [lot.x + lot.w, CITY_GROUND, lot.z + lot.d];
    const d: Vec3 = [lot.x, CITY_GROUND, lot.z + lot.d];
    edges.push([a, b], [b, c], [c, d], [d, a]);
  }
  if (edges.length === 0) {
    const h = CITY_HALF;
    edges.push(
      [
        [-h, CITY_GROUND, -h],
        [h, CITY_GROUND, -h],
      ],
      [
        [h, CITY_GROUND, -h],
        [h, CITY_GROUND, h],
      ],
      [
        [h, CITY_GROUND, h],
        [-h, CITY_GROUND, h],
      ],
      [
        [-h, CITY_GROUND, h],
        [-h, CITY_GROUND, -h],
      ],
    );
  }
  const heights = buildings.map((building) => building.height);
  const perBuilding = shareOut(heights, DUST_COUNT - STREET_DUST, BUILDING_DUST);
  const used = perBuilding.reduce((sum, value) => sum + value, 0);
  const streets = shareOut(
    edges.map(([a, b]) => Math.hypot(b[0] - a[0], b[2] - a[2])),
    DUST_COUNT - used,
  );
  for (const [index, [a, b]] of edges.entries()) {
    specks.push(...lineSpecks(a, b, streets[index] ?? 0, 0.5, random, 0.006));
  }
  for (const [index, building] of buildings.entries()) {
    const m = perBuilding[index] ?? 0;
    for (let k = 0; k < m; k += 1) {
      // Up the four edges of the building in turn, like lit windows.
      const corner = k % 4;
      const sx = corner === 0 || corner === 3 ? -1 : 1;
      const sz = corner < 2 ? -1 : 1;
      specks.push({
        point: [
          building.x + sx * building.half,
          CITY_GROUND + building.height * ((k + 0.5) / m),
          building.z + sz * building.half,
        ],
        scale: 0.5 + random() * 0.25,
      });
    }
  }
  return dustArray(specks);
}

/** The city's own dust for the still picture: a skyline on a grid of eight by eight lots. */
export const cityDust: Dust = (count) => {
  const random = seededRandom(hashText("hangar-city-dust"));
  const lots = cutLots(
    Array.from({ length: 9 }, (_, index) => 9 - index),
    { x: -CITY_HALF, z: -CITY_HALF, w: CITY_HALF * 2, d: CITY_HALF * 2 },
  );
  const buildings: Building[] = [];
  for (const lot of lots) {
    for (let k = 0; k < 7; k += 1) {
      const height = CITY_LOW + (CITY_TOWER - CITY_LOW) * random() ** 2.2;
      buildings.push({
        x: lot.x + STREET + random() * Math.max(0.01, lot.w - 2 * STREET),
        z: lot.z + STREET + random() * Math.max(0.01, lot.d - 2 * STREET),
        half: 0.018,
        height,
      });
    }
  }
  return fromCloud(cityDustOf(lots, buildings, "hangar-city-dust"), count);
};

/** Where the cores float: a small ring of airships above the middle of the city. */
export function cityCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.1 + 0.025 * (index % 2);
    cores.push([
      Math.cos(turn) * radius,
      0.42 + 0.03 * Math.sin(index * 1.7),
      Math.sin(turn) * radius,
    ]);
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Crystal: every folder with files is a column out of the core, its files the column's tip

/** The column's longest reach from the core, and how much flatter the cluster is than wide. */
const CRYSTAL_REACH = 0.74;
const CRYSTAL_FLAT = 0.82;
/** Where a column leaves the core. */
const CRYSTAL_BASE = 0.1;
const CORE_DUST = 320;

interface Column {
  direction: Vec3;
  length: number;
  width: number;
}

function squash(point: Vec3): Vec3 {
  return [point[0], point[1] * CRYSTAL_FLAT, point[2]];
}

/** The place `along` the column's axis and `radial` off it, at `angle` around it. */
function columnPoint(column: Column, along: number, radial: number, angle: number): Vec3 {
  const [a, b] = frameOf(column.direction);
  return squash(
    circlePoint(
      [column.direction[0] * along, column.direction[1] * along, column.direction[2] * along],
      a,
      b,
      radial,
      angle,
    ),
  );
}

export function layoutCrystal(
  neurons: readonly Neuron[],
  _synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  // Folders that hold files directly grow a column, in the walk's order so neighbors in the
  // tree point in neighboring directions (the same halving as the sphere's patches).
  const growing: number[] = [];
  const direct: number[] = new Array<number>(count).fill(0);
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron !== undefined && neuron.kind !== "dir") {
      direct[neuron.parent] = (direct[neuron.parent] ?? 0) + 1;
    }
  }
  const walk: number[] = [];
  const visit = (folder: number) => {
    walk.push(folder);
    for (const child of order.children[folder] ?? []) {
      if (neurons[child]?.kind === "dir") visit(child);
    }
  };
  for (const child of order.children[0] ?? []) if (neurons[child]?.kind === "dir") visit(child);
  if ((direct[0] ?? 0) > 0) walk.unshift(0);
  for (const folder of walk) if ((direct[folder] ?? 0) > 0) growing.push(folder);
  // Directions from a spiral that leans upward, so the cluster stands on its core like a druse.
  const spread = fibonacciSphere(Math.max(1, growing.length)).map((d) =>
    unit(d[0], d[1] * 0.7 + 0.28, d[2]),
  );
  const patches = assignPatches(spread);
  const most = Math.max(1, ...growing.map((folder) => direct[folder] ?? 0));
  const columns = new Map<number, Column>();
  for (const [rank, folder] of growing.entries()) {
    const rand = randomOf(seed, neurons, folder);
    const base = spread[patches[rank] ?? 0] ?? [0, 1, 0];
    const direction = unit(
      base[0] + bell(rand) * 0.08,
      base[1] + bell(rand) * 0.08,
      base[2] + bell(rand) * 0.08,
    );
    const share = Math.sqrt((direct[folder] ?? 0) / most);
    columns.set(folder, {
      direction,
      length: 0.32 + (CRYSTAL_REACH - 0.32) * share,
      width: 0.018 + 0.026 * share,
    });
  }
  // A folder sits where its column leaves the core; one without a column beside its parent's.
  for (let index = 1; index < count; index += 1) {
    const neuron = neurons[index];
    if (neuron?.kind !== "dir") continue;
    const column = columns.get(index);
    if (column !== undefined) {
      setPoint(positions, index, columnPoint(column, CRYSTAL_BASE + 0.05, 0, 0));
      continue;
    }
    const rand = randomOf(seed, neurons, index);
    const d = unit(bell(rand), bell(rand) + 0.3, bell(rand));
    setPoint(positions, index, squash([d[0] * 0.07, d[1] * 0.07, d[2] * 0.07]));
  }
  // The files of a column make its pointed tip: the first at the apex, then rings of six that
  // widen toward the column's body.
  for (const [folder, column] of columns) {
    const files = (order.children[folder] ?? []).filter((child) => neurons[child]?.kind !== "dir");
    let ring = 0;
    let inRing = 0;
    let ringSize = 1;
    const step = Math.min(
      0.03,
      (column.length - CRYSTAL_BASE - 0.08) / Math.max(1, Math.sqrt(files.length) * 1.4),
    );
    for (const file of files) {
      const radial = ring === 0 ? 0 : Math.min(column.width, (ring * column.width) / 3);
      const angle = (inRing / ringSize) * TAU + ring * 0.5;
      setPoint(positions, file, columnPoint(column, column.length - ring * step, radial, angle));
      inRing += 1;
      if (inRing >= ringSize) {
        ring += 1;
        inRing = 0;
        ringSize = 6 * ring;
      }
    }
  }
  setPoint(positions, 0, [0, 0, 0]);
  layout.dust = crystalDustOf([...columns.values()], seed);
  return layout;
}

/** The core's rock and the six edges of every column, its point included. */
function crystalDustOf(columns: readonly Column[], seed: string): Float32Array {
  const random = seededRandom(hashText(`${seed}\ncrystal`));
  const specks: Speck[] = [];
  for (let index = 0; index < CORE_DUST; index += 1) {
    const d = unit(bell(random), bell(random) * 0.8, bell(random));
    const r = CRYSTAL_BASE * (0.75 + random() * 0.45);
    specks.push({
      point: squash([d[0] * r, d[1] * r - 0.02, d[2] * r]),
      scale: 0.7 + random() * 0.6,
    });
  }
  const edges: [Vec3, Vec3][] = [];
  for (const column of columns) {
    const shoulder = column.length - Math.max(0.05, column.width * 2.4);
    const apex = columnPoint(column, column.length + 0.02, 0, 0);
    for (let side = 0; side < 6; side += 1) {
      const angle = (side / 6) * TAU;
      const foot = columnPoint(column, CRYSTAL_BASE * 0.8, column.width, angle);
      const top = columnPoint(column, shoulder, column.width, angle);
      edges.push([foot, top], [top, apex]);
    }
  }
  const counts = shareOut(
    edges.map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])),
    DUST_COUNT - specks.length,
  );
  for (const [index, [a, b]] of edges.entries()) {
    specks.push(...lineSpecks(a, b, counts[index] ?? 0, 0.55, random, 0.004));
  }
  return dustArray(specks);
}

/** The crystal's own dust for the still picture: eleven columns of a fixed cluster. */
export const crystalDust: Dust = (count) => {
  const random = seededRandom(hashText("hangar-crystal-dust"));
  const columns: Column[] = fibonacciSphere(11).map((d, index) => ({
    direction: unit(d[0], d[1] * 0.7 + 0.28, d[2]),
    length: 0.36 + 0.36 * ((index * 0.618) % 1),
    width: 0.02 + 0.02 * random(),
  }));
  return fromCloud(crystalDustOf(columns, "hangar-crystal-dust"), count);
};

/** Where the cores float: a small ring round the core, just outside its rock. */
export function crystalCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.17;
    cores.push(
      squash([
        Math.cos(turn) * radius,
        count === 1 ? 0.16 : -0.02 + 0.03 * (index % 2),
        Math.sin(turn) * radius,
      ]),
    );
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Atom: the project's own files are the nucleus, the rest circle on shells by their depth

/** The innermost and the outermost shell. */
const SHELL_INNER = 0.24;
const SHELL_OUTER = 0.7;
/** Shells counted at most; deeper neurons share the outermost. */
const SHELLS = 5;
const NUCLEUS = 0.09;
const ATOM_FLAT = 0.92;
const NUCLEUS_DUST = 260;
/**
 * An electron's turn in radians per second on the innermost shell (a full orbit in about 45
 * seconds); outer shells turn slower by their radius. Each orbit plane has its own pace and every
 * second one runs the other way, so the planes read apart. The nucleus holds still: a tremble
 * there would be noise, not life.
 */
const ELECTRON_RATE = 0.14;

/** How fast the neurons of `orbit` (its rank) on a shell of `radius` circle the nucleus. */
export function electronRate(orbit: number, radius: number, seed: string): number {
  const pace = 0.8 + 0.4 * seededRandom(hashText(`${seed}\norbit ${String(orbit)}`))();
  const sense = orbit % 2 === 0 ? 1 : -1;
  return sense * pace * ELECTRON_RATE * (SHELL_INNER / Math.max(SHELL_INNER, radius));
}

function shellRadius(depth: number, deepest: number): number {
  if (deepest <= 1) return (SHELL_INNER + SHELL_OUTER) / 2;
  const level = Math.min(depth, deepest) - 1;
  return SHELL_INNER + ((SHELL_OUTER - SHELL_INNER) * level) / (deepest - 1);
}

/** The plane of each orbit: tilted apart, none edge on to the default view. */
function orbitNormal(orbit: number, orbits: number): Vec3 {
  const spread = fibonacciSphere(Math.max(2, orbits * 2));
  const d = spread[orbit] ?? [0, 1, 0];
  // The upper half only (a plane and its flip are the same orbit), leaning toward the camera.
  return unit(d[0] + 0.25, Math.abs(d[1]) + 0.35, d[2]);
}

interface Orbit {
  normal: Vec3;
  radius: number;
}

export function layoutAtom(
  neurons: readonly Neuron[],
  _synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const motion = stillMotion(count);
  // The orbits are laid out as circles and squashed in height after; they turn as circles.
  motion.flat = ATOM_FLAT;
  layout.motion = motion;
  const tops = (order.children[0] ?? []).filter((index) => neurons[index]?.kind === "dir");
  const orbitOf = new Map<number, number>(tops.map((folder, rank) => [folder, rank]));
  const deepest = Math.min(
    SHELLS,
    Math.max(1, ...neurons.map((neuron, index) => (index === 0 ? 0 : neuron.depth))),
  );
  // Neurons of one orbit and shell, in the walk's order: folders first, then files. A top level
  // folder takes the first shell of its own orbit.
  const groups = new Map<string, number[]>(
    tops.map((folder, rank) => [`${String(rank)}:1`, [folder]]),
  );
  const add = (index: number) => {
    const neuron = neurons[index];
    if (neuron === undefined || neuron.parent === 0) return;
    const orbit = orbitOf.get(ancestorBelowRoot(neurons, index)) ?? 0;
    const key = `${String(orbit)}:${String(Math.min(neuron.depth, deepest))}`;
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [index]);
    else list.push(index);
  };
  for (let index = 1; index < count; index += 1) if (neurons[index]?.kind === "dir") add(index);
  for (const file of order.files) add(file);
  const orbits: Orbit[] = [];
  for (const [key, members] of groups) {
    const [orbitText, depthText] = key.split(":");
    const orbit = Number(orbitText);
    const depth = Number(depthText);
    const normal = orbitNormal(orbit, tops.length);
    const [a, b] = frameOf(normal);
    const radius = shellRadius(depth, deepest);
    orbits.push({ normal, radius });
    const phase = seededRandom(hashText(`${seed}\n${key}`))() * TAU;
    const rate = electronRate(orbit, radius, seed);
    for (const [slot, index] of members.entries()) {
      circleMiddle(motion, index, normal, rate);
      const rand = randomOf(seed, neurons, index);
      const angle = phase + ((slot + 0.5) / members.length) * TAU;
      const point = circlePoint([0, 0, 0], a, b, radius + bell(rand) * 0.02, angle);
      setPoint(positions, index, [point[0], point[1] * ATOM_FLAT, point[2]]);
    }
  }
  // The nucleus: the root in the middle and the project's own files packed round it.
  const own = (order.children[0] ?? []).filter((index) => neurons[index]?.kind !== "dir");
  const ball = packBall([0, 0, 0], own.length + 1, NUCLEUS);
  setPoint(positions, 0, [0, 0, 0]);
  for (const [rank, file] of own.entries()) setPoint(positions, file, ball[rank + 1] ?? [0, 0, 0]);
  layout.dust = atomDustOf(orbits, seed);
  return layout;
}

/** The nucleus as a dense glow and every orbit as a dotted ring. */
function atomDustOf(orbits: readonly Orbit[], seed: string): Float32Array {
  const random = seededRandom(hashText(`${seed}\natom`));
  const specks: Speck[] = [];
  for (const point of packBall([0, 0, 0], NUCLEUS_DUST, NUCLEUS * 1.25)) {
    specks.push({ point, scale: 0.8 + random() * 0.7 });
  }
  const rings = orbits.length > 0 ? orbits : [{ normal: unit(0.3, 1, 0.2), radius: 0.5 }];
  const counts = shareOut(
    rings.map((orbit) => orbit.radius),
    DUST_COUNT - specks.length,
  );
  for (const [index, orbit] of rings.entries()) {
    const [a, b] = frameOf(orbit.normal);
    const n = counts[index] ?? 0;
    for (let k = 0; k < n; k += 1) {
      const point = circlePoint([0, 0, 0], a, b, orbit.radius, (k / Math.max(1, n)) * TAU);
      specks.push({
        point: [point[0], point[1] * ATOM_FLAT, point[2]],
        scale: 0.45 + random() * 0.3,
      });
    }
  }
  return dustArray(specks);
}

/** The atom's own dust for the still picture: three orbits round a nucleus, as it is drawn. */
export const atomDust: Dust = (count) => {
  const orbits: Orbit[] = [0, 1, 2].map((orbit) => ({
    normal: orbitNormal(orbit, 3),
    radius: 0.62,
  }));
  return fromCloud(atomDustOf(orbits, "hangar-atom-dust"), count);
};

/** Where the cores float: close round the nucleus. */
export function atomCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.14;
    cores.push([
      Math.cos(turn) * radius,
      count === 1 ? 0.14 : 0.03 * Math.sin(index * 2.3),
      Math.sin(turn) * radius,
    ]);
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------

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
