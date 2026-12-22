// The swarm's body (ADR 0040, "Bodies"): one fish, drawn once per file at the place of its neuron
// (`BrainBody.flock`), so the school drifts, parts round an agent and glides with its neurons. The
// fish hangs just below its neuron, which rides on its back like a lamp: nose along +x, back up,
// one unit long.

import { bodySpecks } from "./brainBodyParts";
import { TAU, unit, type Speck } from "./brainForms";
import { hashText, seededRandom, type BrainLayout, type Vec3 } from "./brainLayout";
import { FLOCK_FLOATS, MeshBuilder, type BrainBody } from "./brainMesh";

/** From nose to tail root: how far along, half as high, half as thick, and the middle's height. */
type Station = readonly [x: number, high: number, thick: number, middle: number];
const FINE: readonly Station[] = [
  [0.5, 0.004, 0.004, -0.01],
  [0.47, 0.045, 0.03, -0.006],
  [0.4, 0.092, 0.058, 0],
  [0.29, 0.137, 0.08, 0.004],
  [0.15, 0.163, 0.088, 0.004],
  [0, 0.158, 0.08, 0],
  [-0.14, 0.122, 0.06, 0],
  [-0.25, 0.076, 0.036, 0],
  [-0.33, 0.044, 0.02, 0],
  [-0.38, 0.036, 0.012, 0],
];
const COARSE = FINE.filter((_, index) => index % 2 === 0 || index === FINE.length - 1);
/** Schools bigger than this get the fish of fewer faces. */
const MANY = 260;
/** How far below its neuron the fish's middle line lies. */
const HANG = -0.225;

const shared = new Map<boolean, BrainBody>();

/** The fish for a school of `count`; each of the two is built once. */
export function fishBody(count: number): BrainBody {
  const fine = count <= MANY;
  let body = shared.get(fine);
  if (body === undefined) {
    body = build(fine);
    shared.set(fine, body);
  }
  // Its own vertices: bringing a layout into the frame scales them in place.
  return { ...body, vertices: body.vertices.slice() };
}

function build(fine: boolean): BrainBody {
  const mesh = new MeshBuilder();
  const stations = fine ? FINE : COARSE;
  const sides = fine ? 12 : 6;
  const rings = stations.map((own, station) => {
    const [x, high, thick, middle] = own;
    const before = stations[station - 1] ?? own;
    const after = stations[station + 1] ?? own;
    // How the body narrows toward the nose and the tail tilts its normals there.
    const slope = (before[1] - after[1]) / Math.max(1e-6, before[0] - after[0]);
    return Array.from({ length: sides }, (_, side) => {
      const turn = (side / sides) * TAU;
      const [up, out] = [Math.cos(turn), Math.sin(turn)];
      // The normal of an ellipse leans toward its flat side: a flank, not a pipe.
      const flank = unit(0, up / Math.max(high, 0.004), out / Math.max(thick, 0.004));
      const n = unit(-slope, flank[1], flank[2]);
      // A dark back, a pale belly, as every fish of the open sea.
      mesh.use(up < -0.3 ? "pale" : "scale");
      return mesh.vertex(x, HANG + middle + up * high, out * thick, ...n, up > 0.75 ? 0.4 : 0);
    });
  });
  for (let station = 0; station + 1 < rings.length; station += 1) {
    for (let side = 0; side < sides; side += 1) {
      const next = (side + 1) % sides;
      const [a, b] = [rings[station]?.[side], rings[station]?.[next]];
      const [c, d] = [rings[station + 1]?.[next], rings[station + 1]?.[side]];
      if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
      mesh.triangle(a, b, c);
      mesh.triangle(a, c, d);
    }
  }
  const fin = (points: readonly Vec3[], normal: Vec3, crease: number) => {
    const corners = points.map(([x, y, z], index) =>
      mesh.vertex(x, HANG + y, z, ...normal, index === 0 ? crease : 0),
    );
    for (let index = 1; index + 1 < corners.length; index += 1) {
      mesh.triangle(corners[0] ?? 0, corners[index] ?? 0, corners[index + 1] ?? 0);
    }
  };
  mesh.use("warm");
  // The forked tail, the long fin on the back, the one below and the two at the breast.
  const flat: readonly (readonly [number, number])[][] = [
    [
      [-0.35, 0.005],
      [-0.36, 0.034],
      [-0.56, 0.17],
      [-0.46, 0.002],
    ],
    [
      [-0.35, -0.005],
      [-0.36, -0.034],
      [-0.56, -0.17],
      [-0.46, -0.002],
    ],
    [
      [0.06, 0.14],
      [-0.03, 0.25],
      [-0.2, 0.165],
      [-0.19, 0.09],
    ],
    [
      [-0.06, -0.13],
      [-0.15, -0.22],
      [-0.23, -0.13],
      [-0.2, -0.08],
    ],
  ];
  for (const outline of flat) {
    fin(
      outline.map(([x, y]): Vec3 => [x, y, 0]),
      [0, 0, 1],
      0.45,
    );
  }
  for (const side of [-1, 1]) {
    const breast: Vec3[] = [
      [0.2, -0.05, 0.078 * side],
      [0.07, -0.02, 0.13 * side],
      [0.04, -0.11, 0.15 * side],
    ];
    fin(breast, unit(0.2, 0.5, side), 0.3);
  }
  // The eyes: a pale ring with a dark middle, as flat discs on the cheeks.
  const corners = fine ? 10 : 5;
  const disc = (side: number, radius: number, off: number) => {
    const outline = Array.from({ length: corners }, (_, step): Vec3 => {
      const turn = (step / corners) * TAU;
      return [0.365 + Math.cos(turn) * radius, 0.03 + Math.sin(turn) * radius, off * side];
    });
    fin(outline, unit(0.3, 0.1, side), 0);
  };
  for (const side of [-1, 1]) {
    if (fine) {
      mesh.use("pale");
      disc(side, 0.032, 0.0705);
    }
    mesh.use("soil");
    disc(side, fine ? 0.019 : 0.026, 0.0745);
  }
  return mesh.build({ solid: true, ties: 0, links: 0.55 });
}

/** A point of the mesh on the fish at `place` (yaw, pitch, size), before it moves to its neuron. */
export function turnFish(point: Vec3, [yaw, pitch, size]: Vec3): Vec3 {
  const [x, y, z] = [point[0] * size, point[1] * size, point[2] * size];
  const ahead = x * Math.cos(pitch) - y * Math.sin(pitch);
  const up = x * Math.sin(pitch) + y * Math.cos(pitch);
  return [
    ahead * Math.cos(yaw) + z * Math.sin(yaw),
    up,
    -ahead * Math.sin(yaw) + z * Math.cos(yaw),
  ];
}

/** The dust of a school: each speck on one of its fish, placed as the big view does. */
export function flockSpecks(layout: BrainLayout, count: number, seed: string): Speck[] {
  const flock = layout.body?.flock;
  if (flock === undefined) return [];
  const random = seededRandom(hashText(`${seed}\nflock`));
  const of = (fish: number, value: number) => flock[fish * FLOCK_FLOATS + value] ?? 0;
  const school: number[] = [];
  for (let fish = 0; fish < flock.length / FLOCK_FLOATS; fish += 1) {
    if (of(fish, 2) > 0) school.push(fish);
  }
  return bodySpecks(layout, count, seed).map(({ point, scale }) => {
    const fish = school[Math.floor(random() * school.length)] ?? 0;
    const turned = turnFish(point, [of(fish, 0), of(fish, 1), of(fish, 2)]);
    const at = (axis: number) => (layout.positions[fish * 3 + axis] ?? 0) + (turned[axis] ?? 0);
    return { point: [at(0), at(1), at(2)], scale: scale * 0.8 };
  });
}
