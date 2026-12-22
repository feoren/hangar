// The dome of the sky of the second brain (ADR 0040, "Bodies"): a glassy vault with its fine grid
// and the Milky Way across it, standing on a ring of dark hills, and the bright lines that join
// each folder's stars into a figure. Pure and deterministic; tested in brainShapes.test.ts.

import { pointAt, TAU } from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { gasOf, MeshBuilder, type BrainBody, type Material, type Puff } from "./brainMesh";

/** The vault: half as wide as the frame, and higher than half a ball so it fills the stage. */
export const DOME = { radius: 0.9, height: 1.02, foot: -0.5 } as const;

/** The point of the vault in the direction `d` (unit, up at or above 0), pushed out by `out`. */
export function onDome(d: Vec3, out = 1): Vec3 {
  return [
    d[0] * DOME.radius * out,
    DOME.foot + Math.max(0, d[1]) * DOME.height * out,
    d[2] * DOME.radius * out,
  ];
}

/** The direction at `fall` radians from the zenith, turned by `turn`. */
export function skyward(fall: number, turn: number): Vec3 {
  return [Math.sin(fall) * Math.cos(turn), Math.cos(fall), Math.sin(fall) * Math.sin(turn)];
}

/** The line between two places of the vault, kept on it. */
function across(a: Vec3, b: Vec3, steps: number, out: number): Vec3[] {
  return Array.from({ length: steps + 1 }, (_, step) => {
    const t = step / steps;
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    const z = a[2] + (b[2] - a[2]) * t;
    const size = Math.hypot(x, y, z) || 1;
    return onDome([x / size, y / size, z / size], out);
  });
}

/** The direction a point of the vault lies in. */
function directionOf([x, y, z]: Vec3): Vec3 {
  const d: Vec3 = [x / DOME.radius, (y - DOME.foot) / DOME.height, z / DOME.radius];
  const size = Math.hypot(...d) || 1;
  return [d[0] / size, d[1] / size, d[2] / size];
}

function line(mesh: MeshBuilder, points: readonly Vec3[], radius: number, sides = 4): void {
  mesh.tube(
    points,
    points.map(() => radius),
    sides,
  );
}

export function skyBody(
  positions: Float32Array,
  lines: readonly (readonly [number, number])[],
  seed: string,
): BrainBody {
  const random = seededRandom(hashText(`${seed}\ndome`));
  const mesh = new MeshBuilder();
  mesh.part(true);
  // The grid of the sky: twelve meridians and three parallels, hair thin.
  mesh.use("scale");
  for (let hour = 0; hour < 12; hour += 1) {
    const turn = (hour / 12) * TAU;
    const points = Array.from({ length: 25 }, (_, step) =>
      onDome(skyward(0.09 + (step / 24) * (Math.PI / 2 - 0.09), turn)),
    );
    line(mesh, points, 0.0011, 3);
  }
  for (const fall of [0.09, 0.52, 1.05]) {
    const points = Array.from({ length: 97 }, (_, step) =>
      onDome(skyward(fall, (step / 96) * TAU)),
    );
    line(mesh, points, 0.0011, 3);
  }
  // The figures stand a little before the vault, so their lines lie on it and not in it.
  mesh.use("light");
  for (const [a, b] of lines) {
    const from = directionOf(pointAt(positions, a));
    const to = directionOf(pointAt(positions, b));
    const size = Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]);
    line(mesh, across(from, to, Math.max(1, Math.ceil(size / 0.12)), 1.006), 0.0032);
  }
  stars(mesh, random);
  ground(mesh, random() * 10);
  mesh.part(false).use("sea", 0.16);
  mesh.surface(26, 96, [0, DOME.foot, 0], (row, column, out) => {
    const point = onDome(skyward((row / 25) * (Math.PI / 2), (column / 96) * TAU), 0.997);
    out.set(point);
    out[3] = 0;
  });
  return mesh.build({ solid: false, ties: 0, links: 0.12, gas: milkyWay(random) });
}

/** Faint stars of the sky behind the figures, belonging to no folder. */
const STARS = 420;

/** The other stars: small flat diamonds on the vault, a few of them bright. */
function stars(mesh: MeshBuilder, random: () => number): void {
  mesh.use("light");
  for (let star = 0; star < STARS; star += 1) {
    const d = skyward(Math.acos(0.1 + 0.89 * random()), random() * TAU);
    const [x, y, z] = onDome(d);
    const size = 0.0022 + 0.0055 * random() ** 5;
    // Along the vault: one arm level, the other up the slope.
    const wide = Math.hypot(d[0], d[2]) || 1;
    const u: Vec3 = [(-d[2] / wide) * size, 0, (d[0] / wide) * size];
    const v: Vec3 = [(-d[0] * d[1] * size) / wide, wide * size, (-d[2] * d[1] * size) / wide];
    const at = (a: number, b: number) =>
      mesh.vertex(x + u[0] * a + v[0] * b, y + v[1] * b, z + u[2] * a + v[2] * b, ...d);
    const [left, low, right, high] = [at(-1, 0), at(0, -1.3), at(1, 0), at(0, 1.3)];
    mesh.triangle(left, low, right);
    mesh.triangle(left, right, high);
  }
}

/** The horizon: a round plain with a rim, hour marks on it and low hills round it. */
function ground(mesh: MeshBuilder, seed: number): void {
  const sides = 120;
  const foot = DOME.foot - 0.012;
  const ring = (radius: number, y: number, material: Material, ny: number, crease: number) => {
    mesh.use(material);
    return Array.from({ length: sides }, (_, side) => {
      const turn = (side / sides) * TAU;
      const nx = Math.cos(turn) * Math.sqrt(1 - ny * ny);
      const nz = Math.sin(turn) * Math.sqrt(1 - ny * ny);
      return mesh.vertex(Math.cos(turn) * radius, y, Math.sin(turn) * radius, nx, ny, nz, crease);
    });
  };
  const join = (a: readonly number[], b: readonly number[]) => {
    for (let side = 0; side < sides; side += 1) {
      const next = (side + 1) % sides;
      const [p = 0, q = 0, r = 0, s = 0] = [a[side], a[next], b[next], b[side]];
      mesh.triangle(p, q, r);
      mesh.triangle(p, r, s);
    }
  };
  const middle = ring(0, foot, "ground", 1, 0);
  const plain = ring(0.8, foot, "ground", 1, 0);
  join(middle, plain);
  // Hills: their crest rises and falls, dark against the sky from inside and lit from outside.
  mesh.use("leaf");
  const crest = Array.from({ length: sides }, (_, side) => {
    const turn = (side / sides) * TAU;
    const rise =
      0.035 +
      0.022 * Math.sin(turn * 5 + seed) +
      0.016 * Math.sin(turn * 11 + seed * 2.1) +
      0.009 * Math.sin(turn * 23 + seed);
    const x = Math.cos(turn);
    const z = Math.sin(turn);
    return mesh.vertex(x * 0.865, foot + Math.max(0.008, rise), z * 0.865, x * 0.6, 0.8, z * 0.6);
  });
  join(plain, crest);
  join(crest, ring(0.925, foot, "soil", 0.6, 0.4));
  join(ring(0.925, foot, "wood", 0.5, 0), ring(0.935, foot - 0.03, "wood", -0.2, 0.3));
  join(ring(0.935, foot - 0.03, "wood", -0.2, 0.3), ring(0.8, foot - 0.045, "soil", -1, 0.6));
}

/** The Milky Way: a band of faint cloud across the vault, lying on it. */
function milkyWay(random: () => number): Float32Array {
  const puffs: Puff[] = [];
  const count = 56;
  for (let index = 0; index < count; index += 1) {
    // A great circle that leans, from horizon to horizon.
    const t = ((index + 0.5) / count) * Math.PI;
    const aside = (random() - 0.5) * 0.3;
    const d: Vec3 = [Math.cos(t), Math.sin(t) * 0.8, Math.sin(t) * 0.6 + aside];
    const size = Math.hypot(...d);
    const normal: Vec3 = [d[0] / size, d[1] / size, d[2] / size];
    if (normal[1] < 0.2) continue;
    puffs.push({
      at: onDome(normal),
      radius: 0.13 + 0.06 * random(),
      material: index % 3 === 1 ? "bloom" : "gem",
      density: 0.5,
      turn: random() * TAU,
      normal,
      stretch: 1.2,
    });
  }
  return gasOf(puffs);
}
