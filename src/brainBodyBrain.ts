// The brain's body (ADR 0040, "Bodies"): a folded, half see-through cortex of two halves, the
// cerebellum with its fine leaves and the stem. It wraps the surface the neurons are laid out on
// (brainLayout.ts `surfaceDistance`), so files sit on the folds. The same for every project: built
// once, then shared.

import {
  fissureDistance,
  hashText,
  regionCenter,
  seededRandom,
  surfaceDistance,
  type Vec3,
} from "./brainLayout";
import { MeshBuilder, type BrainBody } from "./brainMesh";

/** The grid over one half, from front to back and around. */
const ROWS = 188;
const COLUMNS = 208;
/** How deep the furrows between the folds cut, and the fissure above the temporal lobe. */
const FURROW = 0.045;
const FISSURE = 0.08;
/** How closely the folds wind: the wave number of the pattern, in brain units. */
const WINDING = 37;
/** The halves never touch: the cleft between them stays open by twice this. */
const CLEFT = 0.012;

const WAVES: readonly (readonly [number, number, number, number])[] = (() => {
  const random = seededRandom(hashText("hangar-brain-folds"));
  return Array.from({ length: 8 }, (_, index) => {
    const y = 1 - (2 * (index + 0.5)) / 8;
    const ring = Math.sqrt(1 - y * y);
    const turn = index * 2.39996 + random() * 0.6;
    return [Math.cos(turn) * ring, y, Math.sin(turn) * ring, random() * Math.PI * 2] as const;
  });
})();

/**
 * Winding folds: waves of one length in many directions add up to a labyrinth, and the furrows run
 * where their sum is zero. Returns 1 at the bottom of a furrow, falling to 0 on a fold's back.
 */
export function furrow(x: number, y: number, z: number): number {
  let sum = 0;
  for (const [dx, dy, dz, phase] of WAVES) {
    sum += Math.cos((dx * x + dy * y + dz * z) * WINDING + phase);
  }
  return Math.exp(-((sum / 1.75) ** 2));
}

/** The direction of a grid place: the poles lie in front and at the back, where folds are few. */
function direction(row: number, rows: number, column: number, columns: number): Vec3 {
  const along = (row / (rows - 1)) * Math.PI;
  const around = (column / columns) * Math.PI * 2;
  const ring = Math.sin(along);
  return [Math.cos(around) * ring, Math.sin(around) * ring, Math.cos(along)];
}

let shared: BrainBody | null = null;

export function brainBody(): BrainBody {
  shared ??= build();
  return shared;
}

function build(): BrainBody {
  const mesh = new MeshBuilder();
  mesh.use("cortex", 0.84);
  for (const side of [-1, 1] as const) {
    const center = regionCenter(side);
    mesh.surface(ROWS, COLUMNS, center, (row, column, out) => {
      const d = direction(row, ROWS, column, COLUMNS);
      const reach = surfaceDistance(side, d);
      // The halves mirror each other roughly, not exactly, like a real pair.
      const depth = furrow(
        (center[0] + d[0] * reach) * side + (side > 0 ? 0.04 : 0),
        center[1] + d[1] * reach,
        center[2] + d[2] * reach,
      );
      const cleft = Math.exp(-((fissureDistance(side, d) / 0.055) ** 2));
      const share = reach - depth * FURROW - cleft * FISSURE;
      const x = center[0] + d[0] * share;
      out[0] = x * side < CLEFT ? CLEFT * side : x;
      out[1] = center[1] + d[1] * share;
      out[2] = center[2] + d[2] * share;
      out[3] = Math.min(1, depth * 0.9 + cleft);
    });
  }
  const back = regionCenter(0);
  const rows = 240;
  const columns = 84;
  mesh.surface(rows, columns, back, (row, column, out) => {
    // Its leaves lie level, so its poles stand up and down.
    const [a, b, c] = direction(row, rows, column, columns);
    const d: Vec3 = [a, c, b];
    // Fine furrows close to each other that sag toward the sides, a few of them deeper.
    const level = d[1] + 0.16 * d[0] * d[0] + 0.012 * Math.sin(d[0] * 9 + d[1] * 5);
    const fine = Math.max(0, Math.cos(level * 78)) ** 2;
    const deep = Math.max(0, Math.cos(level * 13 + 0.7)) ** 24;
    const leaf = Math.min(1, fine * 0.55 + deep);
    const worm = Math.exp(-((d[0] / 0.1) ** 2));
    const share = surfaceDistance(0, d) * (1 - 0.018 * fine - 0.045 * deep - 0.08 * worm);
    out[0] = back[0] + d[0] * share;
    out[1] = back[1] + d[1] * share;
    out[2] = back[2] + d[2] * share;
    out[3] = Math.min(1, leaf * 0.85 + worm * 0.3);
  });
  mesh.tube(
    [
      [0, -0.2, -0.2],
      [0, -0.34, -0.24],
      [0, -0.46, -0.29],
      [0, -0.58, -0.35],
      [0, -0.68, -0.39],
    ],
    [0.13, 0.125, 0.1, 0.075, 0.066],
    22,
    0.12,
  );
  return mesh.build({ solid: false, ties: 0.35 });
}
