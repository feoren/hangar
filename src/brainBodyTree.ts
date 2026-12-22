// The tree's body (ADR 0040, "Bodies"): one trunk that flares into the roots, a branch per folder
// as thick as the files it carries, a twig and a tuft of leaves per file, and a clod of earth with
// grass on it. It follows the neurons the layout placed (brainForms.ts `layoutTree`), so every
// branch leads to its folder and every fruit is a file.

import type { Neuron } from "./brain";
import {
  fileCounts,
  frameOf,
  pointAt,
  TAU,
  TREE_FOOT,
  TREE_FORK,
  treeOrder,
  unit,
} from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { MeshBuilder, type BrainBody } from "./brainMesh";

/** Leaves of the whole crown at most and per file; a small project gets the dense tufts. */
const LEAVES = 36_000;
const LEAVES_PER_FILE = 130;
/** Half the trunk's width, and a twig's. */
const TRUNK = 0.05;
const TWIG = 0.0028;
/** Of more folders than this, each branch is one of hundreds and is built of fewer faces. */
const CROWDED = 200;
/** Bare roots that hang out of the clod, beside those that carry the project's own files. */
const ROOTS = 13;

/** A curve from `a` to `b` that leaves along `lead` (a direction) and eases into its end. */
function bough(a: Vec3, b: Vec3, lead: Vec3, steps: number): Vec3[] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * 0.45;
  const mid: Vec3 = [a[0] + lead[0] * length, a[1] + lead[1] * length, a[2] + lead[2] * length];
  return Array.from({ length: steps + 1 }, (_, step): Vec3 => {
    const t = step / steps;
    const u = 1 - t;
    return [
      u * u * a[0] + 2 * u * t * mid[0] + t * t * b[0],
      u * u * a[1] + 2 * u * t * mid[1] + t * t * b[1],
      u * u * a[2] + 2 * u * t * mid[2] + t * t * b[2],
    ];
  });
}

function taper(from: number, to: number, steps: number): number[] {
  return Array.from({ length: steps + 1 }, (_, step) => from + (to - from) * (step / steps));
}

export function treeBody(
  neurons: readonly Neuron[],
  positions: Float32Array,
  seed: string,
): BrainBody {
  const foot = TREE_FOOT;
  const fork = TREE_FORK;
  const sizes = fileCounts(neurons, treeOrder(neurons));
  const random = seededRandom(hashText(`${seed}\ntree-body`));
  const mesh = new MeshBuilder();
  const all = Math.max(1, sizes[0] ?? 1);
  const thick = (index: number) =>
    Math.max(0.005, TRUNK * 0.78 * Math.min(1, ((sizes[index] ?? 0) / all) ** 0.42));

  // The trunk: a little bent, wide at the foot.
  const rise = fork[1] - foot[1];
  mesh
    .use("wood")
    .tube(
      [
        [foot[0], foot[1] - 0.03, foot[2]],
        [foot[0], foot[1] + rise * 0.06, foot[2]],
        [foot[0] + 0.006, foot[1] + rise * 0.22, foot[2] + 0.004],
        [foot[0] + 0.012, foot[1] + rise * 0.55, foot[2] - 0.006],
        fork,
        [fork[0], fork[1] + 0.05, fork[2]],
      ],
      [TRUNK * 2.1, TRUNK * 1.55, TRUNK * 1.12, TRUNK * 0.95, TRUNK * 0.85, TRUNK * 0.3],
      14,
    );

  const folders = neurons.reduce((sum, { kind }) => sum + (kind === "dir" ? 1 : 0), 0);
  const [steps, sides] = folders > CROWDED ? [4, 5] : [7, 7];
  const files: number[] = [];
  const leads: Vec3[] = new Array<Vec3>(neurons.length).fill([0, 1, 0]);
  const start: Vec3 = [foot[0], foot[1] - 0.01, foot[2]];
  for (const [index, neuron] of neurons.entries()) {
    if (index === 0) continue;
    const at = pointAt(positions, index);
    const top = neuron.parent === 0;
    if (neuron.kind !== "dir" && top) {
      // The project's own files hang on the roots.
      const out = unit(at[0] - foot[0], 0.02, at[2] - foot[2]);
      mesh.tube(bough(start, at, out, 7), taper(TRUNK * 0.5, 0.004, 7), 7);
      continue;
    }
    const from = top ? fork : pointAt(positions, neuron.parent);
    if (neuron.kind === "dir") {
      const way = unit(at[0] - from[0], at[1] - from[1], at[2] - from[2]);
      const before = leads[neuron.parent] ?? way;
      const lead = top
        ? unit(way[0], way[1] + 0.55, way[2])
        : unit(way[0] + before[0] * 0.8, way[1] + before[1] * 0.8, way[2] + before[2] * 0.8);
      leads[index] = way;
      const wide = thick(index);
      const base = top ? wide : Math.min(thick(neuron.parent), wide * 1.15);
      const round = top && folders <= CROWDED ? 9 : sides;
      mesh.tube(bough(from, at, lead, steps), taper(base, wide * 0.72, steps), round);
      continue;
    }
    const lead = leads[neuron.parent] ?? [0, 1, 0];
    mesh.tube(bough(from, at, lead, 3), taper(TWIG * 1.5, TWIG * 0.6, 3), 4);
    files.push(index);
  }
  for (let root = 0; root < ROOTS; root += 1) {
    const turn = root * 2.39996 + 0.5;
    const ring = 0.04 + 0.2 * Math.sqrt((root + 0.5) / ROOTS);
    const x = foot[0] + Math.cos(turn) * ring;
    const z = foot[2] + Math.sin(turn) * ring;
    const long = 0.13 + 0.13 * random();
    const sway = 0.02 + 0.02 * random();
    // Out of the earth, down and a little outward, in a slow wave.
    const line = Array.from({ length: 9 }, (_, step): Vec3 => {
      const t = step / 8;
      const bend = Math.sin(t * 7 + root) * sway * t;
      return [
        x + Math.cos(turn) * 0.07 * t - Math.sin(turn) * bend,
        foot[1] - 0.1 - long * t,
        z + Math.sin(turn) * 0.07 * t + Math.cos(turn) * bend,
      ];
    });
    mesh.tube(line, taper(0.014 + 0.008 * random(), 0.0015, 8), 6);
  }
  clod(mesh, foot);
  leaves(mesh, files, positions, fork, random);
  return mesh.build({ solid: true, ties: 0, links: 0.35 });
}

/** The clod of earth the tree stands on: grass on top, soil below, the roots hang out of it. */
function clod(mesh: MeshBuilder, foot: Vec3): void {
  const columns = 64;
  const rim = (turn: number) =>
    0.33 *
    (1 + 0.07 * Math.sin(turn * 3 + 1) + 0.035 * Math.sin(turn * 7) + 0.02 * Math.sin(turn * 13));
  const center: Vec3 = [foot[0], foot[1] - 0.05, foot[2]];
  mesh.use("leaf").surface(14, columns, center, (row, column, out) => {
    const turn = (column / columns) * TAU;
    const ring = row / 13;
    const bump = 0.006 * Math.sin(turn * 5 + ring * 9) * Math.sin(ring * 11);
    out[0] = foot[0] + Math.cos(turn) * rim(turn) * ring;
    // Over the edge the grass hangs down a little, in uneven tufts.
    out[1] =
      foot[1] +
      0.028 * (1 - ring ** 2) -
      0.012 +
      bump * (1 - ring) -
      (row === 13 ? 0.028 + 0.012 * Math.sin(turn * 17) : 0);
    out[2] = foot[2] + Math.sin(turn) * rim(turn) * ring;
    out[3] = 0.6 * (1 - ring) ** 3 + (row === 13 ? 0.5 : 0);
  });
  mesh.use("soil").surface(16, columns, center, (row, column, out) => {
    const turn = (column / columns) * TAU;
    const down = row / 15;
    const rough = 1 + 0.06 * Math.sin(turn * 9 + row * 1.7) + 0.05 * Math.sin(turn * 4 - row);
    const wide = rim(turn) * 0.97 * Math.sqrt(1 - down ** 1.7) * (down < 0.99 ? rough : 1);
    out[0] = foot[0] + Math.cos(turn) * wide;
    out[1] = foot[1] - 0.02 - 0.2 * down;
    out[2] = foot[2] + Math.sin(turn) * wide;
    out[3] = 0.25 + 0.3 * (0.5 + 0.5 * Math.sin(row * 2.4 + turn * 3));
  });
}

/** Tufts of leaves behind the files, seen from outside: the files stay in front like fruit. */
function leaves(
  mesh: MeshBuilder,
  files: readonly number[],
  positions: Float32Array,
  fork: Vec3,
  random: () => number,
): void {
  if (files.length === 0) return;
  let y = 0;
  for (const file of files) y += pointAt(positions, file)[1];
  const heart: Vec3 = [fork[0], (y / files.length + fork[1]) / 2, fork[2]];
  const each = Math.min(LEAVES_PER_FILE, Math.max(3, Math.floor(LEAVES / files.length)));
  const crowd = Math.min(1, 90 / files.length);
  const spread = 0.115 * crowd ** 0.25;
  const size = 0.023 * crowd ** 0.2;
  mesh.use("leaf");
  for (const file of files) {
    const at = pointAt(positions, file);
    const out = unit(at[0] - heart[0], at[1] - heart[1] + 0.05, at[2] - heart[2]);
    for (let leaf = 0; leaf < each; leaf += 1) {
      const d = unit(random() - 0.5, random() - 0.5, random() - 0.5);
      const far = spread * Math.cbrt(random());
      const sink = spread * 0.85;
      const x = at[0] + d[0] * far - out[0] * sink;
      const h = at[1] + d[1] * far * 0.8 - out[1] * sink;
      const z = at[2] + d[2] * far - out[2] * sink;
      // Lit as one round crown, a little ruffled: the normals lean away from the crown's heart.
      const n = unit(
        out[0] * 0.8 + d[0] * 0.75,
        out[1] * 0.8 + d[1] * 0.75 + 0.15,
        out[2] * 0.8 + d[2] * 0.75,
      );
      const [a, b] = frameOf(unit(n[0] + random() - 0.5, n[1], n[2] + random() - 0.5));
      const turn = random() * TAU;
      const long = size * (0.7 + random() * 0.6);
      const c = Math.cos(turn) * long;
      const s = Math.sin(turn) * long;
      // Deep in the tuft it is darker.
      const depth = d[0] * out[0] + d[1] * out[1] + d[2] * out[2];
      const shade = Math.min(1, Math.max(0, 0.36 - depth * 0.5));
      const corner = (p: number, q: number) =>
        mesh.vertex(
          x + a[0] * p + b[0] * q,
          h + a[1] * p + b[1] * q,
          z + a[2] * p + b[2] * q,
          n[0],
          n[1],
          n[2],
          shade,
        );
      // A pointed leaf: long along its middle, less than half as wide across.
      const first = corner(-c, -s);
      const left = corner(s * 0.42, -c * 0.42);
      const last = corner(c, s);
      const right = corner(-s * 0.42, c * 0.42);
      mesh.triangle(first, left, last);
      mesh.triangle(first, last, right);
    }
  }
}
