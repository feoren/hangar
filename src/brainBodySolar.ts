// The solar system of the second brain (ADR 0040, "Bodies"): a sun with a corona, every top folder
// a planet with a face of its own that circles it and turns about itself, the biggest with a ring,
// and a fine line for each orbit. Pure and deterministic; tested in brainShapes.test.ts.

import { TAU, unit } from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { gasOf, MATERIALS, MeshBuilder, type BrainBody, type Material } from "./brainMesh";

export interface PlanetPlan {
  at: Vec3;
  radius: number;
  /** The axis it circles the sun about, and how fast, in radians per second. */
  axis: Vec3;
  rate: number;
  ring: boolean;
}

/** The finest ball of a planet: up to about fifty planets, every one of them gets it. */
const FINEST = { rows: 30, columns: 48 } as const;
/** Triangles all planets share, and the fewest each gets of them, however many there are. */
const PLANET_TRIANGLES = 150_000;
const FEWEST = 64;
/** The biggest planets turn about themselves; the smaller ones of an orbit are one part. */
const SPINNING = 40;

/** A day on a planet takes about half a minute. */
const PLANET_SPIN = 0.2;

type Face = (d: Vec3, rough: number) => readonly [material: Material, crease: number, up: number];

/** The kinds of planets: ocean and land, banded gas, craters, ice, desert, violet storms. */
const FACES: readonly Face[] = [
  (d, rough) => {
    if (Math.abs(d[1]) > 0.86 + rough * 0.06) return ["pale", 0, 0.01];
    return rough > 0.08 ? ["leaf", 0, 0.03] : ["sea", rough < -0.45 ? 0.15 : 0, 0];
  },
  (d, rough) => {
    const band = Math.sin(d[1] * 13 + rough * 0.9);
    if (band > 0.45) return ["pale", 0, 0];
    return band > -0.35 ? ["warm", 0, 0] : ["wood", 0.1, 0];
  },
  (_, rough) => (rough < -0.35 ? ["soil", 0.5, -0.05] : ["stone", 0, 0.02 * rough]),
  (d, rough) =>
    Math.abs(d[1]) > 0.6 + rough * 0.2 ? ["pale", 0, 0] : ["gem", rough < -0.3 ? 0.3 : 0, 0],
  (_, rough) => (rough > 0.1 ? ["pale", 0, 0.02] : ["wood", rough < -0.4 ? 0.3 : 0, 0]),
  (d, rough) => (Math.sin(d[1] * 9 + rough * 2) > 0.2 ? ["bloom", 0, 0] : ["gem", 0, 0]),
];

/** Lumpy noise on a ball, about -1 to 1, another one for every `seed`. */
export function lumps(d: Vec3, seed: number, rate = 1): number {
  const [x, y, z] = [d[0] * rate, d[1] * rate, d[2] * rate];
  return (
    0.5 * Math.sin(3.1 * x + 2.3 * Math.sin(2.1 * y + seed) + seed * 1.7) +
    0.3 * Math.sin(5.3 * z + 2.1 * Math.sin(3.7 * x - seed) + seed) +
    0.25 * Math.sin(9.1 * y + 3.3 * Math.sin(4.9 * z + seed * 2.3))
  );
}

/** A ball whose points `shape` pushes in or out, by the direction from its middle. */
export function ball(
  mesh: MeshBuilder,
  at: Vec3,
  rows: number,
  columns: number,
  shape: (d: Vec3) => readonly [radius: number, crease: number, material: Material],
): void {
  mesh.surface(rows, columns, at, (row, column, out) => {
    const fall = (row / (rows - 1)) * Math.PI;
    const turn = (column / columns) * TAU;
    const d: Vec3 = [
      Math.sin(fall) * Math.cos(turn),
      Math.cos(fall),
      Math.sin(fall) * Math.sin(turn),
    ];
    const [radius, crease, material] = shape(d);
    out[0] = at[0] + d[0] * radius;
    out[1] = at[1] + d[1] * radius;
    out[2] = at[2] + d[2] * radius;
    out[3] = crease;
    out[4] = MATERIALS.indexOf(material);
  });
}

/** A flat ring round `at`, from `inner` to `outer`, in the plane across `axis`. */
function flatRing(mesh: MeshBuilder, at: Vec3, axis: Vec3, inner: number, outer: number): void {
  const a = unit(axis[1], -axis[0], 0);
  const b: Vec3 = [
    axis[1] * a[2] - axis[2] * a[1],
    axis[2] * a[0] - axis[0] * a[2],
    axis[0] * a[1] - axis[1] * a[0],
  ];
  const sides = 72;
  const bands = [
    [inner, inner + (outer - inner) * 0.55, "pale"],
    [inner + (outer - inner) * 0.64, outer, "scale"],
  ] as const;
  for (const [from, to, material] of bands) {
    mesh.use(material);
    const point = (radius: number, side: number) => {
      const turn = (side / sides) * TAU;
      const c = Math.cos(turn) * radius;
      const s = Math.sin(turn) * radius;
      return mesh.vertex(
        at[0] + a[0] * c + b[0] * s,
        at[1] + a[1] * c + b[1] * s,
        at[2] + a[2] * c + b[2] * s,
        axis[0],
        axis[1],
        axis[2],
      );
    };
    for (let side = 0; side < sides; side += 1) {
      const p = point(from, side);
      const q = point(to, side);
      const r = point(to, side + 1);
      const s = point(from, side + 1);
      mesh.triangle(p, q, r);
      mesh.triangle(p, r, s);
    }
  }
}

/** How finely each planet is drawn: the bigger ones finer, all of them within their triangles. */
function detailOf(planets: readonly PlanetPlan[]): { rows: number; columns: number }[] {
  const finest = 2 * (FINEST.rows - 1) * FINEST.columns;
  if (planets.length * finest <= PLANET_TRIANGLES) return planets.map(() => FINEST);
  const area = planets.reduce((sum, { radius }) => sum + radius ** 2, 0);
  const free = Math.max(0, PLANET_TRIANGLES - planets.length * FEWEST);
  return planets.map(({ radius }) => {
    const own = Math.min(finest, FEWEST + (free * radius ** 2) / area);
    // A ball has about 2 * rows * columns triangles, and 1.6 times as many columns as rows.
    const rows = Math.min(FINEST.rows, Math.max(5, Math.floor(Math.sqrt(own / 3.2))));
    return { rows, columns: Math.floor(rows * 1.6) };
  });
}

export function solarBody(
  sun: { radius: number; axis: Vec3; rate: number },
  planets: readonly PlanetPlan[],
  orbits: readonly (readonly Vec3[])[],
  seed: string,
): BrainBody {
  const random = seededRandom(hashText(`${seed}\nplanets`));
  const mesh = new MeshBuilder();
  mesh.part(true).use("scale");
  for (const line of orbits) {
    mesh.tube(
      line,
      line.map(() => 0.0024),
      4,
    );
  }
  const { axis, rate: own } = sun;
  mesh.part(true, { axis, rate: own, pivot: [0, 0, 0], spinAxis: axis, spin: 0 });
  ball(mesh, [0, 0, 0], 44, 72, (d) => {
    const grain = lumps(d, 2.4, 3);
    return [sun.radius, Math.max(0, grain * 0.7 - 0.1), "sun"];
  });
  const details = detailOf(planets);
  const bySize = [...planets].sort((a, b) => b.radius - a.radius);
  const spinning = new Set(bySize.slice(0, SPINNING));
  const build = (planet: PlanetPlan, rank: number, alone: boolean) => {
    const face = FACES[rank % FACES.length] ?? FACES[0];
    const { rows, columns } = details[rank] ?? FINEST;
    if (face === undefined) return;
    const look = random() * 40;
    const lean = planet.ring ? 0.42 : (random() - 0.5) * 0.5;
    const spinAxis = unit(planet.axis[0] + lean, planet.axis[1], planet.axis[2] + lean * 0.4);
    const { at: pivot, axis: around, rate } = planet;
    if (alone) mesh.part(true, { axis: around, rate, pivot, spinAxis, spin: PLANET_SPIN });
    ball(mesh, pivot, rows, columns, (d) => {
      const [material, crease, up] = face(d, lumps(d, look, 1.3));
      return [planet.radius * (1 + up), crease, material];
    });
    if (planet.ring) {
      flatRing(mesh, pivot, spinAxis, planet.radius * 1.35, planet.radius * 2.1);
    }
  };
  for (const [rank, planet] of planets.entries()) {
    if (spinning.has(planet)) build(planet, rank, true);
  }
  // The others circle the sun with their orbit, without a turn of their own: at their size nobody
  // sees it, and hundreds of parts would each cost a draw call.
  const orbiting = new Map<number, [PlanetPlan, number][]>();
  for (const [rank, planet] of planets.entries()) {
    if (spinning.has(planet)) continue;
    const orbit = orbiting.get(planet.rate) ?? [];
    orbit.push([planet, rank]);
    orbiting.set(planet.rate, orbit);
  }
  for (const [first, ...rest] of orbiting.values()) {
    if (first === undefined) continue;
    const { axis: around, rate } = first[0];
    mesh.part(true, { axis: around, rate, pivot: [0, 0, 0], spinAxis: around, spin: 0 });
    for (const [planet, rank] of [first, ...rest]) build(planet, rank, false);
  }
  const gas = gasOf([
    { at: [0, 0, 0], radius: sun.radius * 4.2, material: "warm", density: 0.4, turn: 0.4 },
    { at: [0, 0, 0], radius: sun.radius * 2.9, material: "sun", density: 0.75, turn: 2.1 },
  ]);
  return mesh.build({ solid: true, ties: 0, links: 0.45, gas });
}
