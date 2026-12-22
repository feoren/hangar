// The city's body (ADR 0040, "Bodies"): the ground with its streets, a paved plot per quarter and
// a building per file: houses with a gable, blocks, stepped and round towers, all with lit windows,
// and trees where a quarter has places left. Where everything stands and how tall it
// is comes from the layout (brainFormsBuilt.ts `layoutCity`); this file only builds it.

import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { MeshBuilder, type BrainBody, type Material } from "./brainMesh";

/** A quarter's piece of the ground: its corner, its width along x and its depth along z. */
export interface Plot {
  x: number;
  z: number;
  w: number;
  d: number;
}

/** A file's building. */
export interface Building {
  x: number;
  z: number;
  /** Half its width and half its depth. */
  w: number;
  d: number;
  height: number;
  /** 0 to 1: how many of its windows are lit. */
  active: number;
}

/** The whole plan: the ground's height, half its side, the streets' width and what stands there. */
export interface CityPlan {
  ground: number;
  half: number;
  street: number;
  quarters: readonly Plot[];
  buildings: readonly Building[];
  /** Places without a building: trees grow there. */
  gardens: readonly Plot[];
  /** 1 for an ordinary project, less where many buildings are small: their floors are too. */
  grain: number;
}

/** How high the pavement of a quarter lies above the street, and how thick the ground is. */
const CURB = 0.008;
const GROUND_THICK = 0.035;
/** How far the ground reaches beyond the plan: the ring road. */
const MARGIN = 0.035;
/** One floor, and how far apart windows stand, for a building of an ordinary project. */
const FLOOR = 0.034;
const BAY = 0.03;
/** Windows of the whole city at most, so a project of 1500 files still builds and draws at once. */
const WINDOWS = 20_000;

export function cityBody(plan: CityPlan, seed: string): BrainBody {
  const { ground, half, street, quarters, buildings, gardens, grain } = plan;
  const random = seededRandom(hashText(`${seed}\ncity-body`));
  const mesh = new MeshBuilder();
  const reach = half + MARGIN;
  mesh.use("ground").box(0, 0, reach, reach, ground - CURB - GROUND_THICK, ground - CURB, 0.2);
  for (const quarter of quarters) {
    const w = (quarter.w - street) / 2;
    const d = (quarter.d - street) / 2;
    if (w <= 0 || d <= 0) continue;
    mesh
      .use("path")
      .box(quarter.x + quarter.w / 2, quarter.z + quarter.d / 2, w, d, ground - CURB, ground, 0.5);
    lamps(mesh, quarter, ground - CURB + 0.001);
  }
  // The same budget of windows for every project: many buildings get bigger bays, not more work.
  const wanted = buildings.reduce((sum, building) => sum + windowsOf(building, grain), 0);
  const coarse = grain * Math.max(1, Math.sqrt(wanted / WINDOWS));
  for (const building of buildings) raise(mesh, building, ground, coarse, grain, random);
  for (const garden of gardens) plant(mesh, garden, ground, random);
  return mesh.build({ solid: true, ties: 0 });
}

/** The broken line down the middle of the streets along a quarter, lit like lamps. */
function lamps(mesh: MeshBuilder, plot: Plot, y: number): void {
  const long = 0.0075;
  const wide = 0.0018;
  mesh.use("light");
  const line = (fromX: number, fromZ: number, toX: number, toZ: number) => {
    const steps = Math.max(1, Math.round(Math.hypot(toX - fromX, toZ - fromZ) / 0.055));
    const [w, d] = fromX === toX ? [wide, long] : [long, wide];
    for (let step = 0; step < steps; step += 1) {
      const t = (step + 0.5) / steps;
      const x = fromX + (toX - fromX) * t;
      const z = fromZ + (toZ - fromZ) * t;
      mesh.face([x - w, y, z + d], [2 * w, 0, 0], [0, 0, -2 * d], [0, 1, 0]);
    }
  };
  line(plot.x, plot.z, plot.x + plot.w, plot.z);
  line(plot.x, plot.z, plot.x, plot.z + plot.d);
}

function floorsOf(height: number, coarse: number): number {
  return Math.max(1, Math.floor(height / (FLOOR * coarse)));
}

function baysOf(half: number, coarse: number): number {
  return Math.max(1, Math.floor((half * 2) / (BAY * coarse)));
}

function windowsOf({ w, d, height }: Building, grain: number): number {
  return 2 * floorsOf(height, grain) * (baysOf(w, grain) + baysOf(d, grain));
}

/** What a building looks like: low ones are houses and blocks, high ones towers of three kinds. */
type Style = "house" | "block" | "steps" | "round" | "mast";

/** Up to this height (of an ordinary project) a building may be a house, and a block. */
const HOUSE_HIGH = 0.13;
const BLOCK_HIGH = 0.24;

function styleOf({ height }: Building, grain: number, random: () => number): Style {
  const high = height / grain;
  const dice = random();
  if (high < HOUSE_HIGH) return dice < 0.65 ? "house" : "block";
  if (high < BLOCK_HIGH) return dice < 0.65 ? "block" : dice < 0.8 ? "round" : "steps";
  return dice < 0.45 ? "steps" : dice < 0.72 ? "round" : "mast";
}

/** What the walls are made of, by style: glass and stone up high, plaster and brick below. */
function wallsOf(style: Style, random: () => number): Material {
  const dice = random();
  if (style === "house") return dice < 0.7 ? "pale" : "stone";
  if (style === "block") return dice < 0.5 ? "stone" : dice < 0.75 ? "wood" : "pale";
  return dice < 0.55 ? "stone" : "scale";
}

/** A tall building steps back on its way up: how far up each tier ends, and how wide it is. */
function tiersOf({ w, d, height }: Building): readonly (readonly [number, number])[] {
  const slender = height / (Math.min(w, d) * 2);
  if (slender > 3.2) {
    return [
      [0.55, 1],
      [0.85, 0.78],
      [1, 0.54],
    ];
  }
  if (slender > 1.7) {
    return [
      [0.72, 1],
      [1, 0.74],
    ];
  }
  return [[1, 1]];
}

/** Builds one file's building; whatever its style, its highest point is its height. */
function raise(
  mesh: MeshBuilder,
  building: Building,
  ground: number,
  coarse: number,
  grain: number,
  random: () => number,
): void {
  const { x, z, w, d, height } = building;
  const style = styleOf(building, grain, random);
  const walls = wallsOf(style, random);
  const top = ground + height;
  if (style === "house") {
    const eaves = ground + height * 0.6;
    mesh.use(walls).box(x, z, w, d, ground, eaves, 0.75);
    windows(mesh, building, ground, eaves, coarse, random);
    gable(mesh, building, eaves, top);
  } else if (style === "round") {
    drum(mesh, building, walls, ground, top, coarse, random);
  } else if (style === "block") {
    // A flat roof with the hut of its lift, off the middle.
    const roof = ground + height * 0.9;
    mesh.use(walls).box(x, z, w, d, ground, roof, 0.75);
    mesh.use("path").box(x, z, w * 0.36, d * 0.42, roof, top, 0.4);
    windows(mesh, building, ground, roof, coarse, random);
  } else {
    const roof = style === "mast" ? ground + height * 0.84 : top;
    let bottom = ground;
    for (const [share, scale] of tiersOf(building)) {
      const end = ground + (roof - ground) * share;
      const tier = { ...building, w: w * scale, d: d * scale };
      mesh.use(walls).box(x, z, tier.w, tier.d, bottom, end, bottom === ground ? 0.75 : 0.35);
      windows(mesh, tier, bottom, end, coarse, random);
      bottom = end;
    }
    if (style === "mast") {
      const thin = Math.min(w, d) * 0.07;
      mesh.use("pale").box(x, z, thin, thin, roof, top, 0.2);
    }
  }
}

/** A ridged roof over the longer side of a house, a little wider than its walls. */
function gable(mesh: MeshBuilder, building: Building, eaves: number, top: number): void {
  const { x, z } = building;
  const along = building.w >= building.d;
  const long = (along ? building.w : building.d) * 1.1;
  const wide = (along ? building.d : building.w) * 1.16;
  const rise = top - eaves;
  // A place `a` along the ridge and `b` across it, and a direction the same way.
  const put = (a: number, y: number, b: number): Vec3 =>
    along ? [x + a, y, z + b] : [x + b, y, z + a];
  const way = (a: number, y: number, b: number): Vec3 => (along ? [a, y, b] : [b, y, a]);
  const steep = Math.hypot(rise, wide);
  mesh.use("warm");
  for (const side of [-1, 1]) {
    mesh.face(
      put(-long, eaves, wide * side),
      way(2 * long, 0, 0),
      way(0, rise, -wide * side),
      way(0, wide / steep, (rise / steep) * side),
      0.25,
    );
    const normal = way(side, 0, 0);
    const corners = [
      put(long * side, eaves, -wide),
      put(long * side, eaves, wide),
      put(long * side, top, 0),
    ];
    const [a = 0, b = 0, c = 0] = corners.map((corner) => mesh.vertex(...corner, ...normal, 0.2));
    mesh.triangle(a, b, c);
  }
}

/** A round tower: twelve walls with a lit pane here and there, under a flat dome. */
const DRUM_SIDES = 12;

function drum(
  mesh: MeshBuilder,
  building: Building,
  walls: Material,
  ground: number,
  top: number,
  coarse: number,
  random: () => number,
): void {
  const { x, z } = building;
  const radius = Math.min(building.w, building.d);
  const roof = top - Math.min(radius * 0.5, (top - ground) * 0.2);
  const rings: readonly (readonly [number, number, number])[] = [
    [radius, ground, 0.75],
    [radius, roof, 0],
    [radius * 0.72, roof + (top - roof) * 0.7, 0],
    [radius * 0.02, top, 0],
  ];
  mesh.use(walls).tube(
    rings.map(([, y]): Vec3 => [x, y, z]),
    rings.map(([own]) => own),
    DRUM_SIDES,
  );
  const lit = 0.3 + 0.6 * building.active;
  const floors = floorsOf(roof - ground, coarse);
  const rise = (roof - ground) / floors;
  const wide = radius * 0.3;
  const out = radius * 1.012;
  mesh.use("light");
  for (let floor = 0; floor < floors; floor += 1) {
    for (let side = 0; side < DRUM_SIDES; side += 2) {
      if (random() > lit) continue;
      const turn = ((side + 0.5 * (floor % 2)) / DRUM_SIDES) * Math.PI * 2;
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      mesh.face(
        [x + c * out + s * wide * 0.5, ground + rise * (floor + 0.3), z + s * out - c * wide * 0.5],
        [-s * wide, 0, c * wide],
        [0, rise * 0.42, 0],
        [c, 0, s],
      );
    }
  }
}

/** A few round trees on an empty place. */
function plant(mesh: MeshBuilder, plot: Plot, ground: number, random: () => number): void {
  const room = Math.min(plot.w, plot.d);
  mesh.use("leaf").box(plot.x, plot.z, plot.w * 0.42, plot.d * 0.42, ground, ground + 0.002, 0.3);
  const trees = 2 + Math.floor(random() * 3);
  for (let tree = 0; tree < trees; tree += 1) {
    const x = plot.x + (random() - 0.5) * plot.w * 0.55;
    const z = plot.z + (random() - 0.5) * plot.d * 0.55;
    const size = room * (0.11 + 0.08 * random());
    const middle: Vec3 = [x, ground + size * 2.1, z];
    mesh.use("wood").box(x, z, size * 0.16, size * 0.16, ground, middle[1], 0.5);
    mesh.use("leaf").surface(6, 9, middle, (row, column, out) => {
      const fall = (row / 5) * Math.PI;
      const turn = (column / 9) * Math.PI * 2;
      out[0] = middle[0] + Math.sin(fall) * Math.cos(turn) * size;
      out[1] = middle[1] + Math.cos(fall) * size * 1.2;
      out[2] = middle[2] + Math.sin(fall) * Math.sin(turn) * size;
      out[3] = (row / 5) * 0.45;
    });
  }
}

/** The windows of one tier on its four walls; a busy file's house is lit up, an old one dark. */
function windows(
  mesh: MeshBuilder,
  building: Building,
  bottom: number,
  top: number,
  coarse: number,
  random: () => number,
): void {
  const { x, z, w, d } = building;
  const floors = floorsOf(top - bottom, coarse);
  const rise = (top - bottom) / floors;
  const lit = 0.3 + 0.6 * building.active;
  // A hair's breadth off the wall, so the two never flicker through each other.
  const lift = 0.0012;
  mesh.use("light");
  const wall = (cornerX: number, cornerZ: number, along: Vec3, half: number, normal: Vec3) => {
    const bays = baysOf(half, coarse);
    const step = (half * 2) / bays;
    const wide = step * 0.5;
    const tall = Math.min(rise * 0.5, FLOOR * coarse * 0.55, wide * 1.4);
    for (let floor = 0; floor < floors; floor += 1) {
      for (let bay = 0; bay < bays; bay += 1) {
        if (random() > lit) continue;
        const at = step * bay + (step - wide) / 2;
        mesh.face(
          [
            cornerX + along[0] * at + normal[0] * lift,
            bottom + rise * floor + (rise - tall) * 0.55,
            cornerZ + along[2] * at + normal[2] * lift,
          ],
          [along[0] * wide, 0, along[2] * wide],
          [0, tall, 0],
          normal,
        );
      }
    }
  };
  wall(x - w, z + d, [1, 0, 0], w, [0, 0, 1]);
  wall(x + w, z - d, [-1, 0, 0], w, [0, 0, -1]);
  wall(x + w, z + d, [0, 0, -1], d, [1, 0, 0]);
  wall(x - w, z - d, [0, 0, 1], d, [-1, 0, 0]);
}
