// Two shapes of the sky for the second brain (ADR 0040, "Shapes"): a solar system whose top level
// folders are planets on orbits round the project, the most active innermost, their files moons,
// and a flat sky of constellations, one per folder, drawn with lines. Pure and deterministic
// (seeded by the paths); tested in brainShapes.test.ts.

import type { Neuron, Synapse } from "./brain";
import {
  bell,
  DUST_COUNT,
  emptyLayout,
  GOLDEN,
  pointAt,
  randomOf,
  setPoint,
  TAU,
  treeOrder,
  turnZ,
  type Dust,
  type Speck,
} from "./brainForms";
import { fromCloud } from "./brainFormsBuilt";
import { dustArray, lineSpecks, newestBelow, packBall, shareOut } from "./brainFormParts";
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
const ORBIT_INNER = 0.22;
const ORBIT_OUTER = 0.8;
const SUN = 0.08;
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
  const sizes = neurons.map((neuron, index) =>
    neuron.kind === "dir" ? (order.last[index] ?? 0) - (order.first[index] ?? 0) : 1,
  );
  const tops = byActivity(
    neurons,
    (order.children[0] ?? []).filter((index) => neurons[index]?.kind === "dir"),
    sizes,
  );
  const orbits: Orbit[] = [];
  const gap = (ORBIT_OUTER - ORBIT_INNER) / Math.max(1, tops.length);
  for (const [rank, planet] of tops.entries()) {
    const rand = randomOf(seed, neurons, planet);
    const orbit = {
      radius: ORBIT_INNER + gap * (rank + 0.5),
      incline: bell(rand) * 0.08,
    };
    orbits.push(orbit);
    const angle = rank * GOLDEN * 1.7 + rand() * 0.4;
    const at = onOrbit(orbit, angle);
    setPoint(positions, planet, at);
    const axis = orbitAxis(orbit);
    const rate = planetRate(orbit.radius);
    circleMiddle(motion, planet, axis, rate);
    // The planet's moons: its subfolders close in, then its files, in a disc round it.
    const below: number[] = [];
    for (let index = planet + 1; index < count; index += 1) {
      if (neurons[index]?.kind === "dir" && isBelow(neurons, index, planet)) below.push(index);
    }
    below.push(...order.files.slice(order.first[planet] ?? 0, order.last[planet] ?? 0));
    const reach = Math.max(0.02, Math.min(gap * 0.45, 0.025 + 0.012 * Math.sqrt(below.length)));
    for (const [slot, moon] of below.entries()) {
      const own = randomOf(seed, neurons, moon);
      const r = reach * Math.sqrt((slot + 0.5) / below.length);
      const turn = slot * GOLDEN;
      const local = onOrbit({ radius: r, incline: orbit.incline }, turn, bell(own) * 0.008);
      setPoint(positions, moon, [at[0] + local[0], at[1] + local[1], at[2] + local[2]]);
      // A moon travels with its planet and circles it in the plane of the planet's orbit.
      circleMiddle(motion, moon, axis, rate);
      circleNeuron(motion, moon, planet, MOON_SPIN);
    }
  }
  // The sun: the project's own folder in the middle, its own files packed round it.
  const own = (order.children[0] ?? []).filter((index) => neurons[index]?.kind !== "dir");
  const ball = packBall([0, 0, 0], own.length + 1, SUN);
  setPoint(positions, 0, [0, 0, 0]);
  for (const [rank, file] of own.entries()) {
    const point = ball[rank + 1] ?? [0, 0, 0];
    setPoint(positions, file, point);
    turnWithDisc(motion, file, SUN_DISC, point);
  }
  layout.dust = solarDustOf(orbits, seed);
  return layout;
}

function isBelow(neurons: readonly Neuron[], index: number, folder: number): boolean {
  let at = neurons[index]?.parent ?? -1;
  for (let guard = 0; guard < 64 && at > 0; guard += 1) {
    if (at === folder) return true;
    at = neurons[at]?.parent ?? -1;
  }
  return at === folder;
}

/** The sun as a dense glow and every planet's orbit as a dotted ring. */
function solarDustOf(orbits: readonly Orbit[], seed: string): Float32Array {
  const random = seededRandom(hashText(`${seed}\nsolar`));
  const specks: Speck[] = [];
  for (const point of packBall([0, 0, 0], SUN_DUST, SUN * 1.5)) {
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

/** The solar system's own dust for the still picture: the sun and six orbits. */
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
    const radius = count === 1 ? 0 : 0.14;
    cores.push(
      onOrbit({ radius, incline: 0 }, turn, count === 1 ? 0.13 : 0.03 * Math.sin(index * 1.9)),
    );
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Constellations: a flat sky, every folder with files one constellation of stars and lines

/** The sky leans toward the camera like the galaxy's disc. */
const SKY_TILT = 0.62;
const SKY_RADIUS = 0.84;
/** The sky is a shallow dome: its middle this much above its rim. */
const SKY_DOME = 0.1;
/** Dust for the lines of the figures at most; the rest are faint background stars. */
const LINE_DUST = 1300;

function sky(x: number, z: number, lift = 0): Vec3 {
  const r = Math.min(1, Math.hypot(x, z) / SKY_RADIUS);
  return turnZ([x, SKY_DOME * (1 - r * r) - 0.05 + lift, z], SKY_TILT);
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
  // The figures: every folder with files of its own, the biggest in the middle of the sky.
  const figures: { folder: number; stars: number[] }[] = [];
  for (let index = 0; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const stars = (order.children[index] ?? []).filter((child) => neurons[child]?.kind !== "dir");
    if (stars.length > 0) figures.push({ folder: index, stars });
  }
  figures.sort((a, b) => b.stars.length - a.stars.length || a.folder - b.folder);
  const flat: [number, number][] = new Array<[number, number]>(count).fill([0, 0]);
  const lines: [number, number][] = [];
  const room = (SKY_RADIUS * 0.78) / Math.sqrt(Math.max(1, figures.length));
  for (const [rank, figure] of figures.entries()) {
    const random = seededRandom(hashText(`${seed}\n${neurons[figure.folder]?.path ?? ""}`));
    const r = SKY_RADIUS * 0.74 * Math.sqrt((rank + 0.5) / figures.length);
    const turn = rank * GOLDEN + random() * 0.2;
    const cx = Math.cos(turn) * r;
    const cz = Math.sin(turn) * r;
    const reach = Math.max(
      0.03,
      Math.min(0.22, room * 0.7, 0.04 + 0.022 * Math.sqrt(figure.stars.length)),
    );
    // A figure is a walk of stars that turns now and then and stays within its own patch of sky.
    let x = cx + bell(random) * reach * 0.3;
    let z = cz + bell(random) * reach * 0.3;
    let heading = random() * TAU;
    let previous = -1;
    for (const star of figure.stars) {
      if (previous >= 0) {
        heading += (random() - 0.5) * 2.2;
        const step = reach * (0.35 + random() * 0.4);
        let nx = x + Math.cos(heading) * step;
        let nz = z + Math.sin(heading) * step;
        if (Math.hypot(nx - cx, nz - cz) > reach) {
          heading = Math.atan2(cz - z, cx - x) + (random() - 0.5) * 0.9;
          nx = x + Math.cos(heading) * step;
          nz = z + Math.sin(heading) * step;
        }
        x = nx;
        z = nz;
        lines.push([previous, star]);
      }
      flat[star] = [x, z];
      setPoint(positions, star, sky(x, z, bell(random) * 0.01));
      previous = star;
    }
    // The folder is the figure's faint middle.
    flat[figure.folder] = [cx, cz];
    setPoint(positions, figure.folder, sky(cx, cz, -0.012));
  }
  // A folder without files of its own sits between the figures below it, or beside its parent.
  for (let index = count - 1; index > 0; index -= 1) {
    if (neurons[index]?.kind !== "dir" || figures.some((figure) => figure.folder === index))
      continue;
    const below = (order.children[index] ?? []).filter((child) => neurons[child]?.kind === "dir");
    if (below.length === 0) {
      const parent = flat[neurons[index]?.parent ?? 0] ?? [0, 0];
      flat[index] = parent;
      setPoint(positions, index, sky(parent[0], parent[1], -0.012));
      continue;
    }
    let x = 0;
    let z = 0;
    for (const child of below) {
      x += flat[child]?.[0] ?? 0;
      z += flat[child]?.[1] ?? 0;
    }
    flat[index] = [x / below.length, z / below.length];
    setPoint(positions, index, sky(x / below.length, z / below.length, -0.012));
  }
  if (!figures.some((figure) => figure.folder === 0)) setPoint(positions, 0, sky(0, 0, -0.012));
  layout.dust = skyDustOf(positions, lines, seed);
  return layout;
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
    const r = SKY_RADIUS * Math.sqrt(random()) * 0.98;
    const turn = random() * TAU;
    specks.push({
      point: sky(Math.cos(turn) * r, Math.sin(turn) * r, bell(random) * 0.02),
      scale: 0.3 + random() ** 3 * 1.2,
    });
  }
  return dustArray(specks);
}

/** The sky's own dust for the still picture: a few fixed figures among faint stars. */
export const constellationsDust: Dust = (count) => {
  const random = seededRandom(hashText("hangar-constellations-dust"));
  const points: number[] = [];
  const lines: [number, number][] = [];
  for (let figure = 0; figure < 7; figure += 1) {
    const r = SKY_RADIUS * 0.7 * Math.sqrt((figure + 0.5) / 7);
    const turn = figure * GOLDEN;
    let x = Math.cos(turn) * r;
    let z = Math.sin(turn) * r;
    let heading = random() * TAU;
    for (let star = 0; star < 6; star += 1) {
      if (star > 0) {
        heading += (random() - 0.5) * 2;
        x += Math.cos(heading) * 0.08;
        z += Math.sin(heading) * 0.08;
        lines.push([points.length / 3 - 1, points.length / 3]);
      }
      points.push(...sky(x, z));
    }
  }
  return fromCloud(
    skyDustOf(Float32Array.from(points), lines, "hangar-constellations-dust"),
    count,
  );
};

/** Where the cores float: a small ring just above the middle of the sky. */
export function constellationsCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const turn = index * GOLDEN;
    const radius = count === 1 ? 0 : 0.07;
    cores.push(sky(Math.cos(turn) * radius, Math.sin(turn) * radius, 0.06));
  }
  return cores;
}
