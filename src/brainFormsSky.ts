// Two shapes of the sky for the second brain (ADR 0040, "Shapes"): a solar system whose top level
// folders are planets on orbits round the project, the most active innermost, their files moons,
// and the dome of the sky, one constellation per folder, drawn with lines. Pure and deterministic
// (seeded by the paths); tested in brainShapes.test.ts.

import type { Neuron, Synapse } from "./brain";
import {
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
  turnZ,
  unit,
  type Dust,
  type Speck,
  type TreeOrder,
} from "./brainForms";
import { fromCloud } from "./brainFormsBuilt";
import { dustArray, lineSpecks, newestBelow, packBall, shareOut } from "./brainFormParts";
import { onDome, skyBody, skyward } from "./brainBodySky";
import { solarBody, type PlanetPlan } from "./brainBodySolar";
import { hashText, seededRandom, type BrainLayout, type Vec3 } from "./brainLayout";
import {
  circleMiddle,
  circleNeuron,
  stillMotion,
  turnWithDisc,
  type DiscSpin,
} from "./brainOrbits";

// ---------------------------------------------------------------------------------------------
// Solar system: the project is the sun, its top level folders planets, their content moons

/** The plane of the orbits leans toward the camera, so the default view looks onto it. */
const SOLAR_TILT = 0.55;
const ORBIT_INNER = 0.23;
const ORBIT_OUTER = 0.88;
/** Orbits at most; more folders share them, so each planet keeps its size. */
const MOST_ORBITS = 5;
/** What a planet and its moons take up at most, half across. */
const PLANET_ROOM = 0.15;
/** Moons are drawn smaller than files elsewhere: the planet is what counts. */
const MOON_SCALE = 0.62;
const SUN = 0.1;
const SUN_DUST = 380;
/**
 * A planet's turn in radians per second at `PLANET_AT` from the sun; others go by Kepler's third
 * law (rate by the orbit's radius to the power -1.5), so the innermost takes about a minute and a
 * quarter per orbit and the outermost about seven: alive, never hectic.
 */
const PLANET_RATE = 0.06;
const PLANET_AT = 0.3;
/** Moons turn round their planet as one slow disc: a full turn in about 50 seconds. */
const MOON_SPIN = 0.125;
/** The sun turns about itself, its files and its glow alike: a full turn in about two minutes. */
const SUN_SPIN = 0.05;

/** The axis an orbit turns about: the normal of its plane, tilted as `onOrbit` tilts the plane. */
function orbitAxis(orbit: Orbit): Vec3 {
  return turnZ([0, Math.cos(orbit.incline), Math.sin(orbit.incline)], SOLAR_TILT);
}

/** How fast a planet on an orbit of `radius` circles the sun. */
export function planetRate(radius: number): number {
  return PLANET_RATE * (PLANET_AT / Math.max(0.05, radius)) ** 1.5;
}

/** The sun's turn, shared by its files and its glow; the orbits' dotted rings stay where they are. */
const SUN_DISC: DiscSpin = {
  axis: turnZ([0, 1, 0], SOLAR_TILT),
  inner: SUN_SPIN,
  outer: 0,
  // The whole glow (out to 1.5 suns) turns as one; the first orbit starts well beyond.
  coreIn: SUN * 1.65,
  coreOut: ORBIT_INNER * 0.8,
  sway: 0,
  swayRate: 0,
  reach: 1,
};

interface Orbit {
  radius: number;
  /** A slight tilt of the orbit against the others, about the x axis. */
  incline: number;
}

function onOrbit(orbit: Orbit, angle: number, up = 0): Vec3 {
  const c = Math.cos(orbit.incline);
  const s = Math.sin(orbit.incline);
  const x = Math.cos(angle) * orbit.radius;
  const z = Math.sin(angle) * orbit.radius;
  return turnZ([x, up * c - z * s, up * s + z * c], SOLAR_TILT);
}

/** The top level folders from the most active (the newest change below it) to the least. */
function byActivity(neurons: readonly Neuron[], tops: readonly number[], sizes: readonly number[]) {
  const newest = newestBelow(neurons);
  return [...tops].sort(
    (a, b) => (newest[b] ?? -1) - (newest[a] ?? -1) || (sizes[b] ?? 0) - (sizes[a] ?? 0) || a - b,
  );
}

export function layoutSolar(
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
  motion.disc = SUN_DISC;
  layout.motion = motion;
  const scales = new Float32Array(count).fill(1);
  const sizes = neurons.map((neuron, index) =>
    neuron.kind === "dir" ? (order.last[index] ?? 0) - (order.first[index] ?? 0) : 1,
  );
  const tops = byActivity(
    neurons,
    (order.children[0] ?? []).filter((index) => neurons[index]?.kind === "dir"),
    sizes,
  );
  const largest = Math.max(1, ...tops.map((planet) => sizes[planet] ?? 0));
  const ringed = tops.reduce(
    (best, planet) => ((sizes[planet] ?? 0) > (sizes[best] ?? 0) ? planet : best),
    tops[0] ?? -1,
  );
  const moons = moonsOf(neurons, order);
  // At most MOST_ORBITS lines: with more folders than that several share one, evenly apart, and
  // the long outer orbits hold more of them than the short inner ones.
  const rings = Math.max(1, Math.min(MOST_ORBITS, tops.length));
  const gap = (ORBIT_OUTER - ORBIT_INNER) / rings;
  const radii = Array.from({ length: rings }, (_, ring) => ORBIT_INNER + gap * (ring + 0.5));
  const seats = shareOut(radii, tops.length - rings).map((more) => more + 1);
  const orbits: Orbit[] = [];
  const planets: PlanetPlan[] = [];
  let taken = 0;
  for (const [ring, radius] of radii.entries()) {
    const own = seededRandom(hashText(`${seed}\norbit ${String(ring)}`));
    const orbit = { radius, incline: bell(own) * 0.05 };
    orbits.push(orbit);
    const axis = orbitAxis(orbit);
    const rate = planetRate(radius);
    const here = tops.slice(taken, taken + (seats[ring] ?? 0));
    taken += here.length;
    for (const [seat, planet] of here.entries()) {
      // The golden angle from orbit to orbit: the planets stand all round the sun.
      const angle = 0.9 + ring * GOLDEN + (seat / here.length) * TAU;
      const at = onOrbit(orbit, angle);
      setPoint(positions, planet, at);
      circleMiddle(motion, planet, axis, rate);
      const apart = here.length > 1 ? radius * Math.sin(Math.PI / here.length) : gap;
      const room = Math.min(gap * 1.1, apart * 0.9, PLANET_ROOM);
      const share = Math.sqrt((sizes[planet] ?? 0) / largest);
      const size = room * (0.34 + 0.24 * share);
      planets.push({ at, radius: size, axis, rate, ring: planet === ringed });
      // The planet's moons: its subfolders close in, then its files, in a disc round it.
      const below = moons.get(planet) ?? [];
      const near = size * (planet === ringed ? 2.2 : 1.35);
      const far = Math.max(near * 1.12, room * (0.75 + 0.25 * share));
      for (const [slot, moon] of below.entries()) {
        const random = randomOf(seed, neurons, moon);
        const r = Math.sqrt(near ** 2 + (far ** 2 - near ** 2) * ((slot + 0.5) / below.length));
        const local = onOrbit(
          { radius: r, incline: orbit.incline },
          slot * GOLDEN,
          bell(random) * 0.006,
        );
        setPoint(positions, moon, [at[0] + local[0], at[1] + local[1], at[2] + local[2]]);
        scales[moon] = MOON_SCALE;
        // A moon travels with its planet and circles it in the plane of the planet's orbit.
        circleMiddle(motion, moon, axis, rate);
        circleNeuron(motion, moon, planet, MOON_SPIN);
      }
    }
  }
  // The sun: the project's own folder in the middle, its own files on its glowing skin.
  const own = (order.children[0] ?? []).filter((index) => neurons[index]?.kind !== "dir");
  setPoint(positions, 0, [0, 0, 0]);
  for (const [rank, d] of fibonacciSphere(own.length).entries()) {
    const file = own[rank] ?? 0;
    const point: Vec3 = [d[0] * SUN * 1.04, d[1] * SUN * 1.04, d[2] * SUN * 1.04];
    setPoint(positions, file, point);
    turnWithDisc(motion, file, SUN_DISC, point);
  }
  layout.scales = scales;
  layout.body = solarBody(
    { radius: SUN, axis: SUN_DISC.axis, rate: SUN_SPIN },
    planets,
    orbits.map((orbit) =>
      Array.from({ length: 145 }, (_, step) => onOrbit(orbit, (step / 144) * TAU)),
    ),
    seed,
  );
  layout.dust = solarDustOf(orbits, seed);
  return layout;
}

/** For every top level folder the folders below it, then the files, in one pass over the project. */
function moonsOf(neurons: readonly Neuron[], order: TreeOrder): Map<number, number[]> {
  const moons = new Map<number, number[]>();
  // Folders come before what they hold, so a folder's planet is known before it is asked for.
  const planets = new Int32Array(neurons.length);
  for (const [index, { kind, parent }] of neurons.entries()) {
    if (index === 0 || kind !== "dir") continue;
    const planet = parent <= 0 ? index : (planets[parent] ?? index);
    planets[index] = planet;
    if (planet === index) moons.set(planet, []);
    else moons.get(planet)?.push(index);
  }
  for (const [planet, below] of moons) {
    below.push(...order.files.slice(order.first[planet] ?? 0, order.last[planet] ?? 0));
  }
  return moons;
}

/** The sun as a dense glow and every planet's orbit as a dotted ring. */
function solarDustOf(orbits: readonly Orbit[], seed: string): Float32Array {
  const random = seededRandom(hashText(`${seed}\nsolar`));
  const specks: Speck[] = [];
  for (const point of packBall([0, 0, 0], SUN_DUST, SUN * 1.15)) {
    specks.push({ point, scale: 0.9 + random() * 0.8 });
  }
  const rings: readonly Orbit[] =
    orbits.length > 0
      ? orbits
      : [0, 1, 2, 3].map((ring) => ({ radius: 0.3 + ring * 0.15, incline: 0 }));
  const counts = shareOut(
    rings.map((orbit) => orbit.radius),
    DUST_COUNT - specks.length,
  );
  for (const [index, orbit] of rings.entries()) {
    const n = counts[index] ?? 0;
    for (let k = 0; k < n; k += 1) {
      specks.push({
        point: onOrbit(orbit, (k / Math.max(1, n)) * TAU),
        scale: 0.4 + random() * 0.3,
      });
    }
  }
  return dustArray(specks);
}

/** The solar system's dust when it is not drawn from a project: the sun and six orbits. */
export const solarDust: Dust = (count) => {
  const orbits: Orbit[] = Array.from({ length: 6 }, (_, ring) => ({
    radius: ORBIT_INNER + ((ORBIT_OUTER - ORBIT_INNER) * (ring + 0.5)) / 6,
    incline: 0.04 * Math.sin(ring * 2.3),
  }));
  return fromCloud(solarDustOf(orbits, "hangar-solar-dust"), count);
};

/** Where the cores float: close round the sun, inside the first orbit. */
export function solarCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = 0.175;
    cores.push(onOrbit({ radius, incline: 0 }, 0.6 + turn, 0.1 + 0.02 * Math.sin(index * 1.9)));
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Constellations: the dome of the sky, every folder with files one figure of stars and lines

/** How far down from the zenith a figure's middle may stand, as the cosine of that angle. */
const LOWEST = 0.2;
/** Stars a figure is drawn with at most; a folder's other files twinkle faintly round it. */
const FIGURE_STARS = 9;
/** Dust for the lines of the figures at most; the rest are faint background stars. */
const LINE_DUST = 1300;

interface Figure {
  folder: number;
  stars: number[];
  at: Vec3;
  reach: number;
}

/** Moves the figures apart on the dome until each has its own patch of sky, the big ones first. */
function spreadFigures(figures: readonly Figure[]): void {
  const total = figures.reduce((sum, { stars }) => sum + stars.length ** 0.6, 0);
  for (const [rank, figure] of figures.entries()) {
    const up = 1 - ((rank + 0.5) / figures.length) * (1 - LOWEST);
    figure.at = skyward(Math.acos(up), 1.1 + rank * GOLDEN);
    figure.reach = Math.min(0.5, Math.sqrt((1.15 * figure.stars.length ** 0.6) / total));
  }
  // Every pair is asked in every round, so the places lie in one plain array: of hundreds of
  // folders only the few pairs that touch cost more than a comparison.
  const places = Float64Array.from(figures.flatMap(({ at }) => at));
  const keepPlace = (figure: Figure, index: number, at: Vec3) => {
    figure.at = at;
    places.set(at, index * 3);
  };
  for (let round = 0; round < 40; round += 1) {
    for (const [index, a] of figures.entries()) {
      for (let other = index + 1; other < figures.length; other += 1) {
        const b = figures[other];
        if (b === undefined) continue;
        const x = (places[other * 3] ?? 0) - (places[index * 3] ?? 0);
        const y = (places[other * 3 + 1] ?? 0) - (places[index * 3 + 1] ?? 0);
        const z = (places[other * 3 + 2] ?? 0) - (places[index * 3 + 2] ?? 0);
        if (x * x + y * y + z * z >= (a.reach + b.reach) ** 2) continue;
        const d: Vec3 = [x, y, z];
        const distance = Math.hypot(...d) || 1e-6;
        const push = ((a.reach + b.reach - distance) * 0.25) / distance;
        if (push <= 0) continue;
        keepPlace(
          a,
          index,
          unit(a.at[0] - d[0] * push, a.at[1] - d[1] * push, a.at[2] - d[2] * push),
        );
        keepPlace(
          b,
          other,
          unit(b.at[0] + d[0] * push, b.at[1] + d[1] * push, b.at[2] + d[2] * push),
        );
      }
      // Above the hills, however the others push.
      const wide = Math.hypot(a.at[0], a.at[2]) || 1e-6;
      if (a.at[1] >= LOWEST) continue;
      const keep = Math.sqrt(1 - LOWEST ** 2) / wide;
      keepPlace(a, index, [a.at[0] * keep, LOWEST, a.at[2] * keep]);
    }
  }
}

export function layoutConstellations(
  neurons: readonly Neuron[],
  _synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const scales = new Float32Array(count).fill(1);
  const figures: Figure[] = [];
  for (let index = 0; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const stars = (order.children[index] ?? []).filter((child) => neurons[child]?.kind !== "dir");
    if (stars.length > 0) figures.push({ folder: index, stars, at: [0, 1, 0], reach: 0 });
  }
  figures.sort((a, b) => b.stars.length - a.stars.length || a.folder - b.folder);
  spreadFigures(figures);
  const places: Vec3[] = new Array<Vec3>(count).fill([0, 1, 0]);
  const put = (index: number, d: Vec3, out = 1.008) => {
    places[index] = d;
    setPoint(positions, index, onDome(d, out));
  };
  const lines: [number, number][] = [];
  for (const { folder, stars, at, reach } of figures) {
    const random = seededRandom(hashText(`${seed}\n${neurons[folder]?.path ?? ""}`));
    const [a, b] = frameOf(at);
    const beside = (x: number, y: number): Vec3 => {
      const d = unit(
        at[0] + a[0] * x + b[0] * y,
        at[1] + a[1] * x + b[1] * y,
        at[2] + a[2] * x + b[2] * y,
      );
      return d[1] < 0.06 ? unit(d[0], 0.06, d[2]) : d;
    };
    const bright = Math.min(stars.length, FIGURE_STARS - Math.floor(random() * 4));
    const start = random() * TAU;
    const [cos, sin] = [Math.cos(start) * reach, Math.sin(start) * reach];
    const figure = figureOf(bright, random);
    for (const [from, to] of figure.lines) {
      lines.push([stars[from] ?? folder, stars[to] ?? folder]);
    }
    for (const [rank, star] of stars.entries()) {
      const spot = figure.spots[rank];
      if (spot !== undefined) {
        put(star, beside(cos * spot[0] - sin * spot[1], sin * spot[0] + cos * spot[1]));
        scales[star] = 0.85 + 0.8 * random() ** 2;
        continue;
      }
      const share = (rank - bright + 0.5) / (stars.length - bright);
      const turn = rank * GOLDEN + random() * 0.6;
      const r = reach * 0.95 * Math.sqrt(share);
      put(star, beside(Math.cos(turn) * r, Math.sin(turn) * r));
      scales[star] = 0.4 + 0.35 * random();
    }
    // The folder is the figure's faint middle.
    put(folder, at, 1);
    scales[folder] = 0.75;
  }
  const drawn = new Set(figures.map(({ folder }) => folder));
  // A folder without files of its own stands between the figures below it, or with its parent.
  for (let index = count - 1; index > 0; index -= 1) {
    if (neurons[index]?.kind !== "dir" || drawn.has(index)) continue;
    const below = (order.children[index] ?? []).filter((child) => neurons[child]?.kind === "dir");
    let [x, y, z] = [0, 0.001, 0];
    for (const child of below) {
      const place = places[child] ?? [0, 0, 0];
      x += place[0];
      y += place[1];
      z += place[2];
    }
    put(
      index,
      below.length > 0 ? unit(x, y, z) : (places[neurons[index]?.parent ?? 0] ?? [0, 1, 0]),
      1,
    );
    scales[index] = 0.75;
  }
  // The project is the pole star, at the top of the dome.
  put(0, [0, 1, 0]);
  layout.scales = scales;
  layout.dust = skyDustOf(positions, lines, seed);
  layout.body = skyBody(positions, lines, seed);
  return layout;
}

/** The corners of a figure's box, from the one its tail hangs on. */
const BOX = [
  [0.2, -0.3],
  [0.75, -0.36],
  [0.82, 0.28],
  [0.26, 0.34],
] as const;

/**
 * The stars of a figure, about -1 to 1 wide, and the lines between them. Either a chain or, like
 * a dipper, a box with a tail; both run along one way, so no line crosses another.
 */
export function figureOf(
  count: number,
  random: () => number,
): { spots: [number, number][]; lines: [number, number][] } {
  if (count === 1) return { spots: [[0, 0]], lines: [] };
  const box = count > 5 && random() < 0.45 ? BOX : [];
  const spots = box.map(([x, y]): [number, number] => [
    x + 0.16 * (random() - 0.5),
    y + 0.16 * (random() - 0.5),
  ]);
  const lines = spots.map((_, index): [number, number] => [index, (index + 1) % spots.length]);
  const [from, to] = spots.length > 0 ? [-0.05, -0.88] : [0.85, -0.85];
  const rest = count - spots.length;
  const side = random() < 0.5 ? -1 : 1;
  for (let index = 0; index < rest; index += 1) {
    const share = (index + 0.3 * (random() - 0.5)) / Math.max(1, rest - 1);
    const sway = side * (index % 3 === 1 ? 0.15 + 0.4 * random() : -0.4 * random());
    const star = spots.push([from + (to - from) * share, sway]) - 1;
    if (star > 0) lines.push([index === 0 ? 0 : star - 1, star]);
  }
  return { spots, lines };
}

/** The lines of every figure as fine dots, and faint stars over the rest of the sky. */
function skyDustOf(
  positions: Float32Array,
  lines: readonly [number, number][],
  seed: string,
): Float32Array {
  const random = seededRandom(hashText(`${seed}\nsky`));
  const specks: Speck[] = [];
  const segments = lines.map(([a, b]): [Vec3, Vec3] => [
    pointAt(positions, a),
    pointAt(positions, b),
  ]);
  const counts = shareOut(
    segments.map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])),
    Math.min(LINE_DUST, segments.length * 14),
    14,
  );
  for (const [index, [a, b]] of segments.entries()) {
    specks.push(...lineSpecks(a, b, counts[index] ?? 0, 0.38, random, 0.002));
  }
  while (specks.length < DUST_COUNT) {
    const d = skyward(Math.acos(0.04 + 0.96 * random()), random() * TAU);
    specks.push({ point: onDome(d), scale: 0.3 + random() ** 3 * 1.2 });
  }
  return dustArray(specks);
}

/** The sky's own dust for a glide: a few fixed figures among faint stars. */
export const constellationsDust: Dust = (count) => {
  const random = seededRandom(hashText("hangar-constellations-dust"));
  const points: number[] = [];
  const lines: [number, number][] = [];
  for (let figure = 0; figure < 9; figure += 1) {
    const at = skyward(Math.acos(1 - ((figure + 0.5) / 9) * (1 - LOWEST)), figure * GOLDEN);
    const [a, b] = frameOf(at);
    for (let star = 0; star < 6; star += 1) {
      const turn = (star / 6) * 5 + random() * 0.4;
      const r = 0.1 + 0.14 * (star % 2);
      const [x, y] = [Math.cos(turn) * r, Math.sin(turn) * r];
      if (star > 0) lines.push([points.length / 3 - 1, points.length / 3]);
      const d = unit(
        at[0] + a[0] * x + b[0] * y,
        Math.max(0.05, at[1] + a[1] * x + b[1] * y),
        at[2] + a[2] * x + b[2] * y,
      );
      points.push(...onDome(d));
    }
  }
  return fromCloud(
    skyDustOf(Float32Array.from(points), lines, "hangar-constellations-dust"),
    count,
  );
};

/** Where the cores float: under the dome, in the middle, where somebody stands and looks up. */
export function constellationsCores(count: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const turn = (index / Math.max(1, count)) * TAU;
    const radius = count === 1 ? 0 : 0.08 + 0.016 * count;
    return [Math.cos(turn) * radius, -0.24, Math.sin(turn) * radius];
  });
}
