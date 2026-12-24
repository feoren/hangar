// The brain and the globe of the points of light (ADR 0040, "Two drawings"): the shapes as they
// were before each had a body, so files fill them where a body now stands. The galaxy and the
// nebula (brainForms.ts), the bonsai and the double helix are the same in both drawings.
// Pure and deterministic (seeded by the paths); tested in brainPointsShapes.test.ts.

import type { Neuron } from "./brain";
import {
  assignPatches,
  emptyLayout,
  fibonacciSphere,
  pointAt,
  setPoint,
  SPHERE_RADIUS,
  treeOrder,
} from "./brainForms";
import { type Anatomy, type BrainLayout, type Vec3 } from "./brainLayout";

/** The brain that is only points: its files lie in the thickness of the cortex, not on its folds. */
export const POINTS_BRAIN: Anatomy = {
  cerebellum: { center: [0, -0.34, -0.56], radii: [0.4, 0.17, 0.25] },
  // Fine horizontal folds (folia).
  fullness: (d) => 1 + 0.05 * Math.sin(38 * d[1]),
  cortex: { inner: 0.8, outer: 1.02 },
};

/** Where the cores of `count` sessions float: along the middle between the hemispheres. */
export function brainCores(count: number): Vec3[] {
  const cores: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const t = count === 1 ? 0.5 : index / (count - 1);
    cores.push([0, 0.2 + 0.05 * Math.sin(index * 1.7), 0.34 - 0.62 * t]);
  }
  return cores;
}

// ---------------------------------------------------------------------------------------------
// Sphere: every file on one shell, folders just inside below their files, sessions at the center

export function layoutSphere(neurons: readonly Neuron[]): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const shell = fibonacciSphere(order.files.length);
  const patches = assignPatches(shell);
  for (const [rank, file] of order.files.entries()) {
    const spot = shell[patches[rank] ?? 0] ?? [0, 1, 0];
    setPoint(positions, file, [
      spot[0] * SPHERE_RADIUS,
      spot[1] * SPHERE_RADIUS,
      spot[2] * SPHERE_RADIUS,
    ]);
  }
  // A folder lies below the middle of its files: the average of points on a shell is already
  // inside it, the more so the wider the folder spreads; a small one is pulled in a little more.
  for (let index = 1; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const from = order.first[index] ?? 0;
    const to = order.last[index] ?? 0;
    if (to <= from) {
      const parent = pointAt(positions, neurons[index]?.parent ?? 0);
      setPoint(positions, index, [parent[0] * 0.9, parent[1] * 0.9, parent[2] * 0.9]);
      continue;
    }
    let x = 0;
    let y = 0;
    let z = 0;
    for (let at = from; at < to; at += 1) {
      const point = pointAt(positions, order.files[at] ?? 0);
      x += point[0];
      y += point[1];
      z += point[2];
    }
    const n = to - from;
    setPoint(positions, index, [(x / n) * 0.82, (y / n) * 0.82, (z / n) * 0.82]);
  }
  return layout;
}

/** Where the cores float: a small cluster in the middle of the sphere. */
export function sphereCores(count: number): Vec3[] {
  if (count <= 1) return count === 1 ? [[0, 0.13, 0]] : [];
  return fibonacciSphere(count).map((d): Vec3 => [d[0] * 0.17, d[1] * 0.17, d[2] * 0.17]);
}
