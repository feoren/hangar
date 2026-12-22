// Pieces the bodies of the second brain share (ADR 0040, "Bodies"): a flat facet, a ball, a rough
// boulder, a tapering thread, specks strewn over a finished body for its dust, and the made up
// project that dust and the settings' pictures show. Pure, tested in brainBodyParts.test.ts.

import type { Neuron } from "./brain";
import { GOLDEN, TAU, unit, type Speck } from "./brainForms";
import { hashText, seededRandom, type BrainLayout, type Vec3 } from "./brainLayout";
import { BODY_FLOATS, type MeshBuilder } from "./brainMesh";

/** `a` moved by `far` along `d`. */
export function along(a: Vec3, d: Vec3, far: number): Vec3 {
  return [a[0] + d[0] * far, a[1] + d[1] * far, a[2] + d[2] * far];
}

export function mix(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** A flat triangle that faces away from `inside`, with the crease of each corner. */
export function facet(
  mesh: MeshBuilder,
  [a, b, c]: readonly [Vec3, Vec3, Vec3],
  inside: Vec3,
  [ca, cb, cc]: readonly [number, number, number] = [0, 0, 0],
): void {
  const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  let size = Math.hypot(nx, ny, nz);
  if (size < 1e-12) return;
  if (nx * (a[0] - inside[0]) + ny * (a[1] - inside[1]) + nz * (a[2] - inside[2]) < 0) {
    size = -size;
  }
  nx /= size;
  ny /= size;
  nz /= size;
  mesh.triangle(
    mesh.vertex(a[0], a[1], a[2], nx, ny, nz, ca),
    mesh.vertex(b[0], b[1], b[2], nx, ny, nz, cb),
    mesh.vertex(c[0], c[1], c[2], nx, ny, nz, cc),
  );
}

/** A smooth ball, `flat` times as high as wide; `crease` may darken it by direction. */
export function ball(
  mesh: MeshBuilder,
  center: Vec3,
  radius: number,
  rows: number,
  columns: number,
  flat = 1,
  crease: (direction: Vec3) => number = () => 0,
): void {
  const first: number[] = [];
  for (let row = 0; row <= rows; row += 1) {
    const down = (row / rows) * Math.PI;
    for (let column = 0; column < columns; column += 1) {
      const turn = (column / columns) * TAU;
      const d: Vec3 = [
        Math.cos(turn) * Math.sin(down),
        Math.cos(down),
        Math.sin(turn) * Math.sin(down),
      ];
      const n = flat === 1 ? d : unit(d[0] * flat, d[1], d[2] * flat);
      first.push(
        mesh.vertex(
          center[0] + d[0] * radius,
          center[1] + d[1] * radius * flat,
          center[2] + d[2] * radius,
          n[0],
          n[1],
          n[2],
          crease(d),
        ),
      );
    }
  }
  const start = first[0] ?? 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const next = (column + 1) % columns;
      const [a, b] = [start + row * columns + column, start + row * columns + next];
      if (row > 0) mesh.triangle(a, b, b + columns);
      if (row < rows - 1) mesh.triangle(a, b + columns, a + columns);
    }
  }
}

/** A boulder of flat facets: a lying ellipsoid whose corners stand in and out. */
export function boulder(
  mesh: MeshBuilder,
  center: Vec3,
  [rx, ry, rz]: Vec3,
  rows: number,
  columns: number,
  random: () => number,
): void {
  const grid: Vec3[][] = [];
  for (let row = 0; row <= rows; row += 1) {
    const ring: Vec3[] = [];
    const pole = row === 0 || row === rows;
    const down = (row / rows) * Math.PI;
    const off = pole ? 1 : 0;
    const same = 0.94 + random() * 0.1;
    for (let column = 0; column < columns; column += 1) {
      const turn = ((column + (row % 2) * 0.5 + (random() - 0.5) * 0.5) / columns) * TAU;
      const rough = off === 1 ? same : 0.88 + random() * 0.24;
      const ringed = Math.sin(down) ** 0.6 * rough;
      ring.push([
        center[0] + Math.cos(turn) * ringed * rx,
        center[1] + Math.cos(down) * ry * (off === 1 ? same : 0.9 + random() * 0.2),
        center[2] + Math.sin(turn) * ringed * rz,
      ]);
    }
    grid.push(ring);
  }
  const crease = (p: Vec3) => Math.min(0.75, Math.max(0, 0.35 - ((p[1] - center[1]) / ry) * 0.35));
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const next = (column + 1) % columns;
      const a = grid[row]?.[column];
      const b = grid[row]?.[next];
      const c = grid[row + 1]?.[next];
      const d = grid[row + 1]?.[column];
      if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
      const halves: [Vec3, Vec3, Vec3][] =
        row % 2 === 0
          ? [
              [a, b, d],
              [b, c, d],
            ]
          : [
              [a, b, c],
              [a, c, d],
            ];
      for (const half of halves) {
        facet(mesh, half, center, [crease(half[0]), crease(half[1]), crease(half[2])]);
      }
    }
  }
}

/** A thread from `a` to `b` that wanders up to `sway` off the straight line and tapers. */
export function thread(
  mesh: MeshBuilder,
  a: Vec3,
  b: Vec3,
  [from, to]: readonly [number, number],
  sway: number,
  random: () => number,
  { steps = 8, sides = 6, sag = 0 }: { steps?: number; sides?: number; sag?: number } = {},
): Vec3[] {
  const [p, q, r] = [random() * TAU, random() * TAU, 2 + random() * 3];
  const points: Vec3[] = [];
  const radii: number[] = [];
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const swing = Math.sin(t * Math.PI) * sway;
    const at = mix(a, b, t);
    points.push([
      at[0] + (Math.sin(t * r + p) - Math.sin(p) * (1 - t)) * swing,
      at[1] + Math.sin(t * r * 1.3 + q) * swing * 0.6 - Math.sin(t * Math.PI) * sag,
      at[2] + (Math.cos(t * r + q) - Math.cos(q) * (1 - t)) * swing,
    ]);
    radii.push(from + (to - from) * t ** 0.7);
  }
  mesh.tube(points, radii, sides);
  return points;
}

/** A tube with a round end at its last point: a finger, not a cut pipe. */
export function finger(
  mesh: MeshBuilder,
  points: readonly Vec3[],
  radii: readonly number[],
  sides: number,
): void {
  const last = points[points.length - 1];
  const before = points[points.length - 2];
  const radius = radii[radii.length - 1];
  if (last === undefined || before === undefined || radius === undefined) return;
  const way = unit(last[0] - before[0], last[1] - before[1], last[2] - before[2]);
  mesh.tube(
    [...points, along(last, way, radius * 0.6), along(last, way, radius * 0.95)],
    [...radii, radius * 0.75, radius * 0.08],
    sides,
  );
}

/** `count` places on a round head seen from above, the first on top, evenly down to `low`. */
export function headSpot(slot: number, count: number, low: number): { down: number; turn: number } {
  return {
    down: count <= 1 ? low * 0.25 : low * Math.sqrt((slot + 0.25) / count),
    turn: slot * GOLDEN,
  };
}

/**
 * `count` specks strewn evenly over the body of `layout`: the dust that carries a shape's outline
 * while one shape glides into the next.
 */
export function bodySpecks(layout: BrainLayout, count: number, seed: string): Speck[] {
  const { body } = layout;
  if (body === undefined) return [];
  const random = seededRandom(hashText(seed));
  const { vertices, indices } = body;
  const corner = (index: number): Vec3 => {
    const at = (indices[index] ?? 0) * BODY_FLOATS;
    return [vertices[at] ?? 0, vertices[at + 1] ?? 0, vertices[at + 2] ?? 0];
  };
  const triangles = Math.floor(indices.length / 3);
  const sums = new Float64Array(triangles);
  let sum = 0;
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const [a, b, c] = [corner(triangle * 3), corner(triangle * 3 + 1), corner(triangle * 3 + 2)];
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    sums[triangle] = sum;
  }
  const specks: Speck[] = [];
  let wide = 1;
  for (let index = 0; index < count; index += 1) {
    const wanted = random() * sum;
    let [low, high] = [0, triangles - 1];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((sums[middle] ?? 0) < wanted) low = middle + 1;
      else high = middle;
    }
    let [s, t] = [random(), random()];
    if (s + t > 1) [s, t] = [1 - s, 1 - t];
    const [a, b, c] = [corner(low * 3), corner(low * 3 + 1), corner(low * 3 + 2)];
    const point: Vec3 = [
      a[0] + (b[0] - a[0]) * s + (c[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * s + (c[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * s + (c[2] - a[2]) * t,
    ];
    wide = Math.max(wide, Math.hypot(point[0], point[2]) / 0.94, Math.abs(point[1]) / 0.74);
    specks.push({ point, scale: 0.5 + random() * 0.4 });
  }
  return specks.map(({ point, scale }) => ({
    point: [point[0] / wide, point[1] / wide, point[2] / wide],
    scale,
  }));
}

/**
 * A made up project of an ordinary size, for the settings' pictures and the dust that is the same
 * in every project: seven folders, two with a folder inside, and a few files of its own.
 */
export function sampleNeurons(): Neuron[] {
  const neurons: Neuron[] = [
    { path: "", kind: "dir", name: "project", depth: 0, parent: -1, time: null },
  ];
  const add = (name: string, parent: number, kind: Neuron["kind"], age: number) => {
    const above = neurons[parent];
    neurons.push({
      path: above === undefined || above.path === "" ? name : `${above.path}/${name}`,
      kind,
      name,
      depth: (above?.depth ?? 0) + 1,
      parent,
      time: kind === "dir" ? null : 1_700_000_000 - age * 86_400,
    });
    return neurons.length - 1;
  };
  for (const [rank, files] of [15, 11, 9, 7, 5, 4, 3].entries()) {
    const folder = add(`part-${String(rank)}`, 0, "dir", 0);
    const inner = rank < 2 ? add("inner", folder, "dir", 0) : folder;
    for (let file = 0; file < files; file += 1) {
      add(
        `${String(file)}.ts`,
        file % 3 === 0 ? inner : folder,
        "file",
        (file * 7 + rank * 3) % 90,
      );
    }
  }
  for (let file = 0; file < 4; file += 1) add(`own-${String(file)}.md`, 0, "note", file * 9);
  return neurons;
}
