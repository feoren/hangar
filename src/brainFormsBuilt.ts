// Three built shapes of the second brain (ADR 0040, "Shapes"): a city whose folders are quarters
// and whose files are buildings, a crystal whose folders are the crystals of one group with the
// files on their edges, and an atom whose folders are orbits and whose files circle on them. Pure
// and deterministic (seeded by the paths); tested in brainShapes.test.ts. Their bodies are built
// in brainBodyCity.ts, brainBodyCrystal.ts and brainBodyAtom.ts.

import type { Neuron, Synapse } from "./brain";
import {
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
  type TreeOrder,
} from "./brainForms";
import { activity, circlePoint, dustArray, lineSpecks, shareOut } from "./brainFormParts";
import { hashText, seededRandom, type BrainLayout, type Vec3 } from "./brainLayout";
import { atomBody, type Ring } from "./brainBodyAtom";
import { cityBody, type Building, type Plot } from "./brainBodyCity";
import {
  apexOf,
  crystalBody,
  cutEdges,
  edgePoint,
  ROCK,
  rockTop,
  type Crystal,
} from "./brainBodyCrystal";
import { bodySpecks, sampleNeurons } from "./brainBodyParts";
import { circleMiddle, stillMotion } from "./brainOrbits";

// ---------------------------------------------------------------------------------------------
// City: the folders are quarters on a grid, the files buildings as tall as they are active

/** The ground the city stands on, and the half side of its square. */
const CITY_GROUND = -0.3;
const CITY_HALF = 0.6;
/** The tallest building above the ground, and the lowest. */
const CITY_TOWER = 0.62;
const CITY_LOW = 0.06;
/** How slender the tallest building is at most: in a big project a tower, not a needle. */
const CITY_SLENDER = 10;
/** The street between two quarters. */
const STREET = 0.055;
/** Dust for the streets; the rest makes the buildings. */
const STREET_DUST = 520;
/** Specks one building takes at most, so a small project's towers stay light. */
const BUILDING_DUST = 48;

/**
 * Cuts `rect` into one piece per weight, each as large as its share: the weights are halved by
 * their sum and the piece along its longer side, again and again. The order of the weights is
 * kept, so the same project always gets the same plan.
 */
export function cutLots(weights: readonly number[], rect: Plot): Plot[] {
  const lots = new Array<Plot>(weights.length);
  const cut = (lo: number, hi: number, piece: Plot) => {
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

/** Half a building's width at most, and the share of its place it takes: the rest is its yard. */
const HOUSE = 0.062;
const HOUSE_SHARE = 0.37;
/** How high a file floats above its roof, like a beacon, and how small it is there. */
const BEACON = 0.014;
const BEACON_SCALE = 0.62;

/** Gardens at most, on the places a quarter's buildings leave free. */
const GARDENS = 40;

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

  // Many files stand on small places, so their buildings are lower as well as narrower.
  const place = (CITY_HALF * 2) / Math.sqrt(Math.max(1, order.files.length));
  const tower = Math.min(CITY_TOWER, place * HOUSE_SHARE * 2 * CITY_SLENDER);
  const grain = tower / CITY_TOWER;
  const low = CITY_LOW * Math.sqrt(grain);
  const buildings: Building[] = [];
  const gardens: Plot[] = [];
  const scales = new Float32Array(count).fill(1);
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
    for (let slot = n; slot < columns * rows && gardens.length < GARDENS; slot += 1) {
      gardens.push({
        x: inner.x + ((slot % columns) + 0.5) * cellW,
        z: inner.z + (rows - 0.5) * cellD,
        w: cellW,
        d: cellD,
      });
    }
    for (const [slot, file] of quarter.files.entries()) {
      const rand = randomOf(seed, neurons, file);
      const column = slot % columns;
      const row = Math.floor(slot / columns);
      const x = inner.x + (column + 0.5 + (rand() - 0.5) * 0.14) * cellW;
      const z = inner.z + (row + 0.5 + (rand() - 0.5) * 0.14) * cellD;
      // Most buildings stay low, the most active stand out as towers.
      const height = (low + (tower - low) * (active[file] ?? 0) ** 2) * (0.94 + rand() * 0.12);
      scales[file] = BEACON_SCALE;
      setPoint(positions, file, [x, CITY_GROUND + height + BEACON * Math.sqrt(grain), z]);
      buildings.push({
        x,
        z,
        w: Math.min(HOUSE, cellW * HOUSE_SHARE) * (0.72 + rand() * 0.38),
        d: Math.min(HOUSE, cellD * HOUSE_SHARE) * (0.72 + rand() * 0.38),
        height,
        active: active[file] ?? 0,
      });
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
  // The airships float close above the highest roof near the middle, where they circle.
  const roof = buildings.reduce(
    (top, { x, z, height }) =>
      Math.hypot(x, z) < CORE_AIR ? Math.max(top, CITY_GROUND + height) : top,
    CITY_GROUND,
  );
  layout.coreDrop = Math.max(0, CORE_HEIGHT - (roof + CORE_ABOVE));
  layout.scales = scales;
  layout.body = cityBody(
    {
      ground: CITY_GROUND,
      half: CITY_HALF,
      street: STREET,
      quarters: lots,
      buildings,
      gardens,
      grain,
    },
    seed,
  );
  return layout;
}

/** The streets around each quarter and a column of light under every building's roof. */
function cityDustOf(lots: readonly Plot[], buildings: readonly Building[], seed: string) {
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
          building.x + sx * building.w,
          CITY_GROUND + building.height * ((k + 0.5) / m),
          building.z + sz * building.d,
        ],
        scale: 0.5 + random() * 0.25,
      });
    }
  }
  return dustArray(specks);
}

/** The city's dust when it is not drawn from a project: a skyline on a grid of eight by eight lots. */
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
        w: 0.018,
        d: 0.018,
        height,
        active: 0,
      });
    }
  }
  return fromCloud(cityDustOf(lots, buildings, "hangar-city-dust"), count);
};

/** How high the cores float over a city of few, high towers, and how close above the roofs. */
const CORE_HEIGHT = 0.42;
const CORE_ABOVE = 0.12;
/** The roofs this near the middle count for that. */
const CORE_AIR = 0.3;

/** Where the cores float: a small ring of airships above the middle of the city. */
export function cityCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.17 + 0.025 * (index % 2);
    cores.push([
      Math.cos(turn) * radius,
      CORE_HEIGHT + 0.03 * Math.sin(index * 1.7),
      Math.sin(turn) * radius,
    ]);
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Crystal: every folder with files is a crystal on one rock, its files sit on the edges and the tip

/** How far from the middle of the rock the outermost crystal stands. */
const DRUSE = 0.33;
/** The longest crystal, and how many times as long as wide one is at most. */
const CRYSTAL_LONG = 1.0;
const CRYSTAL_SLENDER = 13;
/** From this many crystals on, the middle ones tower fully over the many small ones round them. */
const CRYSTAL_CROWD = 60;
/** How far off its edge a file sits, so it stays in front of the crystal. */
const CRYSTAL_OFF = 0.006;

/** Folders that hold files directly, the project's own first, then in the walk's order. */
export function growingFolders(neurons: readonly Neuron[], order: TreeOrder): number[] {
  const growing: number[] = [];
  const stack = [0];
  while (stack.length > 0) {
    const folder = stack.pop() ?? 0;
    const below = order.children[folder] ?? [];
    if (below.some((child) => neurons[child]?.kind !== "dir")) growing.push(folder);
    const folders = below.filter((child) => neurons[child]?.kind === "dir");
    for (const child of folders.reverse()) stack.push(child);
  }
  return growing;
}

/** The files and notes a folder holds directly. */
export function ownFiles(neurons: readonly Neuron[], order: TreeOrder, folder: number): number[] {
  return (order.children[folder] ?? []).filter((child) => neurons[child]?.kind !== "dir");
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
  // The biggest folder in the middle, the others round it, shorter and leaning further out.
  const growing = growingFolders(neurons, order)
    .map((folder) => ({ folder, files: ownFiles(neurons, order, folder) }))
    .sort((a, b) => b.files.length - a.files.length || a.folder - b.folder);
  const most = Math.max(1, growing[0]?.files.length ?? 1);
  const full = Math.min(0.105, Math.max(0.026, 0.27 / Math.sqrt(Math.max(1, growing.length))));
  const crowd = Math.min(1, growing.length / CRYSTAL_CROWD);
  const crystals = new Map<number, Crystal>();
  for (const [rank, { folder, files }] of growing.entries()) {
    const rand = randomOf(seed, neurons, folder);
    const out = rank === 0 ? 0 : Math.sqrt((rank + 0.35) / growing.length);
    const turn = rank * GOLDEN + 0.8 + rand() * 0.3;
    const share = Math.sqrt(files.length / most);
    const lean = out * 0.82 + (rand() - 0.5) * 0.16 + (rank === 0 ? 0.08 : 0);
    const width = full * (0.72 + 0.28 * share) * (1 - 0.18 * out) * (1 + crowd * (1 - 1.15 * out));
    const radius = DRUSE * out;
    crystals.set(folder, {
      foot: [Math.cos(turn) * radius, rockTop(radius) - 0.07, Math.sin(turn) * radius],
      direction: unit(
        Math.cos(turn) * Math.sin(lean),
        Math.cos(lean),
        Math.sin(turn) * Math.sin(lean),
      ),
      length: Math.min(
        width * CRYSTAL_SLENDER * (1 + 0.35 * crowd),
        CRYSTAL_LONG * (1 - 0.42 * out) * (0.62 + 0.38 * share) * (0.88 + rand() * 0.2),
      ),
      width,
      edges: cutEdges(rand),
    });
  }
  // A folder lies on the rock at the foot of its crystal, on the outer side; one without a crystal
  // further out, where nothing else stands.
  for (let index = 1; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const crystal = crystals.get(index);
    const rand = randomOf(seed, neurons, index);
    const turn =
      crystal === undefined ? rand() * TAU : Math.atan2(crystal.foot[2], crystal.foot[0]);
    const radius =
      crystal === undefined
        ? ROCK.radii[0] * 0.9
        : Math.hypot(crystal.foot[0], crystal.foot[2]) + crystal.width * 1.25 + 0.015;
    setPoint(positions, index, [
      Math.cos(turn) * radius,
      rockTop(radius) + 0.02,
      Math.sin(turn) * radius,
    ]);
  }
  for (const { folder, files } of growing) {
    const crystal = crystals.get(folder);
    if (crystal === undefined) continue;
    const perEdge = Math.ceil(Math.max(1, files.length - 1) / 6);
    for (const [slot, file] of files.entries()) {
      if (slot === 0) {
        setPoint(positions, file, apexOf(crystal, CRYSTAL_OFF));
        continue;
      }
      // Round the shoulder first, then down the edges; every second edge half a step lower.
      const edge = ((slot - 1) * 5) % 6;
      const down = (Math.floor((slot - 1) / 6) + (edge % 2) * 0.5) / Math.max(1.6, perEdge);
      setPoint(positions, file, edgePoint(crystal, edge, 1 - 0.68 * down, CRYSTAL_OFF));
    }
  }
  // The project itself lies at the front of the rock, toward the first view.
  setPoint(positions, 0, [-0.5, ROCK.middle[1] + 0.07, 0.19]);
  layout.body = crystalBody([...crystals.values()], seed);
  return layout;
}

export const crystalDust: Dust = (count) =>
  bodySpecks(
    layoutCrystal(sampleNeurons(), [], "hangar-crystal-dust"),
    count,
    "hangar-crystal-dust",
  );

/** Where the cores float: a wide ring round the crystals, above the rock. */
export function crystalCores(count: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const turn = 2.35 + index * GOLDEN;
    return [Math.cos(turn) * 0.56, 0.02 + 0.12 * Math.sin(index * 1.9), Math.sin(turn) * 0.56];
  });
}

// ---------------------------------------------------------------------------------------------
// Atom: the project's own files sit on the nucleus, every folder has an orbit for what it holds

/** The outermost orbit, and the innermost of a folder with folders below it. */
const ORBIT_OUTER = 0.8;
const ORBIT_INNER = 0.48;
/** Orbits of one folder counted at most; deeper neurons share its outermost. */
const SHELLS = 4;
/** Planes at most, so each orbit stays a clear line; more folders share them. */
const PLANES = 7;
/** Electrons on one tube at most; a fuller orbit runs on two tubes side by side. */
const ELECTRONS = 130;
const TUBE_APART = 0.024;
const NUCLEUS = 0.19;
const ATOM_FLAT = 0.9;
/**
 * An electron's turn in radians per second on the innermost shell (a full orbit in about 45
 * seconds); outer shells turn slower by their radius. Each orbit plane has its own pace and every
 * second one runs the other way, so the planes read apart. The nucleus holds still: a tremble
 * there would be noise, not life.
 */
const ELECTRON_RATE = 0.14;

/** How fast the neurons of the plane `orbit` at `radius` circle the nucleus. */
export function electronRate(orbit: number, radius: number, seed: string): number {
  const pace = 0.8 + 0.4 * seededRandom(hashText(`${seed}\norbit ${String(orbit)}`))();
  const sense = orbit % 2 === 0 ? 1 : -1;
  return sense * pace * ELECTRON_RATE * (ORBIT_INNER / Math.max(ORBIT_INNER, radius));
}

/**
 * The plane of each orbit: steep, turned evenly round the vertical, as an atom is drawn. A folder's
 * `level`s each lean a little further, so seen edge on they never pile up into one thick rod.
 */
function orbitNormal(orbit: number, orbits: number, level: number): Vec3 {
  const turn = (orbit / Math.max(3, orbits)) * TAU + 0.35 + 0.16 * level;
  const tilt = (orbit % 2 === 0 ? 1.08 : 0.82) - 0.16 * level;
  return unit(Math.cos(turn) * Math.sin(tilt), Math.cos(tilt), Math.sin(turn) * Math.sin(tilt));
}

/** The radius of a plane's orbit `level` (from 0) of `levels`. */
function orbitRadius(plane: number, level: number, levels: number): number {
  const outer = ORBIT_OUTER - 0.035 * (plane % 3);
  if (levels <= 1) return outer;
  return ORBIT_INNER + ((outer - ORBIT_INNER) * level) / (levels - 1);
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
  const planes = Math.max(3, Math.min(PLANES, tops.length));
  // Per plane and level its neurons in the walk's order: a folder and the files it holds share one
  // orbit, the folders below it take the next one out.
  const members: number[][][] = Array.from({ length: planes }, () => [[]]);
  for (const [rank, top] of tops.entries()) {
    const levels = members[rank % planes];
    if (levels === undefined) continue;
    const stack = [{ folder: top, level: 0 }];
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === undefined) break;
      const list = (levels[next.level] ??= []);
      list.push(next.folder, ...ownFiles(neurons, order, next.folder));
      for (const child of [...(order.children[next.folder] ?? [])].reverse()) {
        if (neurons[child]?.kind !== "dir") continue;
        stack.push({ folder: child, level: Math.min(SHELLS - 1, next.level + 1) });
      }
    }
  }
  const rings: Ring[] = [];
  for (const [plane, levels] of members.entries()) {
    for (const [level, list] of levels.entries()) {
      const normal = orbitNormal(plane, planes, level);
      const [a, b] = frameOf(normal);
      const wide = orbitRadius(plane, level, levels.length);
      const tubes = Math.max(1, Math.ceil(list.length / ELECTRONS));
      const phase = seededRandom(hashText(`${seed}\n${String(plane)}:${String(level)}`))() * TAU;
      for (let tube = 0; tube < tubes; tube += 1) {
        const radius = wide - tube * TUBE_APART;
        rings.push({ normal, radius });
        // One rate for all tubes of an orbit, so a folder's electrons stay together.
        const rate = electronRate(plane, wide, seed);
        const own = list.filter((_, slot) => slot % tubes === tube);
        for (const [slot, index] of own.entries()) {
          circleMiddle(motion, index, normal, rate);
          const angle = phase + ((slot + tube / tubes) / own.length) * TAU;
          const point = circlePoint([0, 0, 0], a, b, radius, angle);
          setPoint(positions, index, [point[0], point[1] * ATOM_FLAT, point[2]]);
        }
      }
    }
  }
  // The nucleus: the project's own files on its nucleons, the project itself on top.
  const own = ownFiles(neurons, order, 0);
  const nucleus = NUCLEUS + Math.min(0.2, 0.006 * Math.sqrt(own.length));
  setPoint(positions, 0, [0, nucleus * 1.2, 0]);
  const spots = fibonacciSphere(own.length + 2);
  for (const [rank, file] of own.entries()) {
    const d = spots[rank + 1] ?? [0, -1, 0];
    const far = nucleus * 1.06;
    setPoint(positions, file, [d[0] * far, d[1] * far, d[2] * far]);
  }
  layout.body = atomBody(nucleus, rings, ATOM_FLAT, seed);
  return layout;
}

export const atomDust: Dust = (count) =>
  bodySpecks(layoutAtom(sampleNeurons(), [], "hangar-atom-dust"), count, "hangar-atom-dust");

/** Where the cores float: a ring close round the nucleus, inside the orbits. */
export function atomCores(count: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const turn = 2.2 + index * GOLDEN;
    return [Math.cos(turn) * 0.32, 0.1 * Math.sin(index * 2.3 + 0.4), Math.sin(turn) * 0.32];
  });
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
