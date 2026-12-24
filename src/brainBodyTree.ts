// The bonsai's body (ADR 0040, "Bodies"): a stout trunk that bends and flares into its roots, a
// branch into every pad with twigs that carry it, pads of small leaves over a lumpy cushion, moss,
// and a glazed tray on four feet. It follows the plan the neurons were laid out by
// (brainBonsai.ts), so the files lie on the leaves and a root runs to each of the project's own.

import {
  bough,
  mossAt,
  padSkin,
  TRAY,
  trayEdge,
  TREE_FOOT,
  trunkAt,
  trunkWidth,
  type Bonsai,
  type Pad,
} from "./brainBonsai";
import { frameOf, GOLDEN, pointAt, TAU, unit } from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { MeshBuilder, type BrainBody } from "./brainMesh";

/** Leaves of the whole bonsai, handed to the pads by their area. */
const LEAVES = 28_000;
const LEAF = 0.02;
/** Steps along the trunk. */
const TRUNK_STEPS = 40;
/** Twigs that spread below a pad. */
const TWIGS = 6;
/** The strong roots round the foot, and the thin ones to files at most. */
const STRONG_ROOTS = 7;
const FILE_ROOTS = 60;

function taper(from: number, to: number, steps: number): number[] {
  return Array.from({ length: steps + 1 }, (_, step) => from + (to - from) * (step / steps));
}

export function treeBody({ layout, pads, roots }: Bonsai, seed: string): BrainBody {
  const random = seededRandom(hashText(`${seed}\ntree-body`));
  const mesh = new MeshBuilder();
  trunk(mesh);
  const area = pads.reduce((sum, pad) => sum + pad.radius ** 2, 0);
  for (const pad of pads) {
    limb(mesh, pad);
    cushion(mesh, pad);
    leaves(mesh, pad, Math.round((LEAVES * pad.radius ** 2) / area), random);
  }
  ground(mesh);
  mesh.use("wood");
  for (let root = 0; root < STRONG_ROOTS; root += 1) {
    const turn = (root * TAU) / STRONG_ROOTS + 0.5 * random();
    crawl(mesh, trayEdge(turn, 0.42 + 0.26 * random()), 0.034, 0.004, random);
  }
  for (const file of roots.slice(0, FILE_ROOTS)) {
    const [x, , z] = pointAt(layout.positions, file);
    crawl(mesh, [x, z], 0.014, 0.003, random);
  }
  tray(mesh);
  return mesh.build({ solid: true, ties: 0, links: 0.35 });
}

function trunk(mesh: MeshBuilder): void {
  const line = Array.from({ length: TRUNK_STEPS + 1 }, (_, step) => trunkAt(step / TRUNK_STEPS));
  const foot: Vec3 = [TREE_FOOT[0], TREE_FOOT[1] - 0.03, TREE_FOOT[2]];
  // Old wood is not a pipe: it swells and narrows a little on its way.
  const widths = line.map((_, step) => {
    const t = step / TRUNK_STEPS;
    return trunkWidth(t) * (1 + 0.07 * Math.sin(t * 31) * (1 - t));
  });
  mesh.use("wood").tube([foot, ...line], [trunkWidth(0) * 1.12, ...widths], 16);
}

/** The branch into a pad, and the twigs that spread below its leaves. */
function limb(mesh: MeshBuilder, pad: Pad): void {
  mesh.use("wood");
  const thick = trunkWidth(pad.at) * 0.62;
  const steps = pad.branch.length - 1;
  if (steps > 0) mesh.tube(pad.branch, taper(thick, thick * 0.4, steps), 9);
  const from = pad.branch[Math.max(0, steps - 2)] ?? trunkAt(0.94);
  for (let twig = 0; twig < TWIGS; twig += 1) {
    const turn = (twig * TAU) / TWIGS + pad.turn;
    const out: Vec3 = [Math.cos(turn), -0.1, Math.sin(turn)];
    const line = bough(from, padSkin(pad, unit(...out), 0.72), unit(out[0], 0.1, out[2]), 5);
    mesh.tube(line, taper(thick * 0.4, 0.003, 5), 5);
  }
}

/** The dense inside of a pad, so nobody looks through its leaves. */
function cushion(mesh: MeshBuilder, pad: Pad): void {
  const [rows, columns] = [16, 36];
  mesh.use("leaf").surface(rows, columns, pad.center, (row, column, out) => {
    const down = (row / (rows - 1)) * Math.PI;
    const turn = (column / columns) * TAU;
    const d: Vec3 = [
      Math.cos(turn) * Math.sin(down),
      Math.cos(down),
      Math.sin(turn) * Math.sin(down),
    ];
    const [x, y, z] = padSkin(pad, d, 0.9);
    out.set([x, y, z, d[1] < 0 ? 0.75 : 0.45]);
  });
}

/** Small pointed leaves over the top of a pad and round its edge, lit as one soft cloud. */
function leaves(mesh: MeshBuilder, pad: Pad, count: number, random: () => number): void {
  mesh.use("leaf");
  for (let leaf = 0; leaf < count; leaf += 1) {
    const y = 1 - 1.4 * ((leaf + random()) / count);
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const around = leaf * GOLDEN + random() * 0.4;
    const d: Vec3 = [Math.cos(around) * ring, y, Math.sin(around) * ring];
    const deep = random();
    const at = padSkin(pad, d, 0.9 + 0.13 * deep);
    // The skin is flat, so its normal leans up more than the direction does.
    const n = unit(d[0] + (random() - 0.5) * 0.5, d[1] * 2.1 + 0.1, d[2] + (random() - 0.5) * 0.5);
    const [a, b] = frameOf(unit(n[0] + random() - 0.5, n[1], n[2] + random() - 0.5));
    const turn = random() * TAU;
    const long = LEAF * (0.7 + random() * 0.6);
    const [c, s] = [Math.cos(turn) * long, Math.sin(turn) * long];
    const shade = Math.min(1, Math.max(0, 0.42 - 0.34 * deep - 0.2 * y));
    const corner = (p: number, q: number) =>
      mesh.vertex(
        at[0] + a[0] * p + b[0] * q,
        at[1] + a[1] * p + b[1] * q,
        at[2] + a[2] * p + b[2] * q,
        n[0],
        n[1],
        n[2],
        shade,
      );
    // Long along its middle, less than half as wide across.
    const first = corner(-c, -s);
    const left = corner(s * 0.42, -c * 0.42);
    const last = corner(c, s);
    const right = corner(-s * 0.42, c * 0.42);
    mesh.triangle(first, left, last);
    mesh.triangle(first, last, right);
  }
}

/** A root that crawls from the foot over the moss to (x, z) and sinks in at its end. */
function crawl(
  mesh: MeshBuilder,
  [x, z]: readonly [number, number],
  from: number,
  to: number,
  random: () => number,
): void {
  const steps = 9;
  const sway = (random() - 0.5) * 0.09;
  const line = Array.from({ length: steps + 1 }, (_, step): Vec3 => {
    const t = step / steps;
    const off = Math.sin(t * Math.PI * 1.5) * sway * t;
    const [px, pz] = [x * (0.08 + 0.92 * t) - z * off, z * (0.08 + 0.92 * t) + x * off];
    return [px, mossAt(px, pz) + from * (0.75 * (1 - t) ** 1.5 + 0.12), pz];
  });
  mesh.tube(line, taper(from, to, steps), 7);
}

/** The mound of moss in the tray. */
function ground(mesh: MeshBuilder): void {
  const [rows, columns] = [12, 72];
  const middle: Vec3 = [0, TRAY.floor, 0];
  mesh.use("soil").surface(rows, columns, middle, (row, column, out) => {
    const turn = (column / columns) * TAU;
    const ring = row / (rows - 1);
    const [x, z] = trayEdge(turn, ring * 0.95);
    const bump = 0.005 * Math.sin(turn * 5 + ring * 9) * Math.sin(ring * 11);
    out.set([x, mossAt(x, z) + bump, z, 0.5 * (1 - ring) ** 3 + (row === rows - 1 ? 0.5 : 0)]);
  });
}

/** The tray's outline from the middle of its floor over the rim and down inside: share, height. */
const PROFILE: readonly (readonly [number, number, number])[] = [
  [0, 0, 0.6],
  [0.8, 0, 0.6],
  [0.86, 0.06, 0.3],
  [0.9, 0.35, 0.1],
  [0.94, 0.78, 0.2],
  [0.95, 0.8, 0.35],
  [1.02, 0.82, 0],
  [1.03, 0.9, 0],
  [1.02, 1, 0],
  [0.97, 1, 0],
  [0.95, 0.9, 0.4],
  [0.94, 0.6, 0.7],
];

function tray(mesh: MeshBuilder): void {
  const columns = 96;
  const high = TRAY.rim - TRAY.floor;
  const middle: Vec3 = [0, (TRAY.rim + TRAY.floor) / 2, 0];
  mesh.use("gem").surface(PROFILE.length, columns, middle, (row, column, out) => {
    const [share, up, crease] = PROFILE[row] ?? [0, 0, 0];
    const [x, z] = trayEdge((column / columns) * TAU, share);
    out.set([x, TRAY.floor + high * up, z, crease]);
  });
  for (const [x, z] of [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ] as const) {
    const [w, d] = [TRAY.width, TRAY.depth];
    mesh.box(x * w * 0.62, z * d * 0.6, 0.055, 0.035, TRAY.floor - 0.035, TRAY.floor + 0.01, 0.3);
  }
}
