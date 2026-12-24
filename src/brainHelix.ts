// The second brain as a double helix (ADR 0040, "Shapes"), the same in both drawings: the time
// line of the project on a strand of DNA, its files by their last change, the oldest below, the
// newest above. The measures are the molecule's own (a turn about 1.6 times as high as the helix is
// wide, about ten rungs in it), so it reads as DNA and not as a coiled spring. Pure and
// deterministic; tested in brainHelix.test.ts and brainShapes.test.ts.

import type { Neuron } from "./brain";
import {
  bell,
  emptyLayout,
  randomOf,
  setPoint,
  specksOf,
  TAU,
  treeOrder,
  unit,
  type Dust,
} from "./brainForms";
import type { BrainLayout, Vec3 } from "./brainLayout";

/** The strands turn this often from bottom to top, however many files there are. */
export const HELIX_TURNS = 1.6;
export const HELIX_RADIUS = 0.26;
/** Half the height from the lowest to the highest point of a strand. */
export const HELIX_HEIGHT = 0.65;
/** How thick a strand is, half its width. */
export const HELIX_TUBE = 0.034;
/** Rungs of the whole helix: about ten in a turn, as in the molecule. */
export const HELIX_RUNGS = 17;

/** A point of strand 0 or 1 at `u`, 0 (the oldest, below) to 1 (the newest, above). */
export function strandPoint(strand: number, u: number, radial = 0, turn = 0): Vec3 {
  const angle = HELIX_TURNS * TAU * u + strand * Math.PI + turn;
  const radius = HELIX_RADIUS + radial;
  return [Math.cos(angle) * radius, -HELIX_HEIGHT + 2 * HELIX_HEIGHT * u, Math.sin(angle) * radius];
}

/** How far up rung `rung` is, 0 to 1; the ends of the strands stay free. */
export function rungAt(rung: number): number {
  return (rung + 0.5) / HELIX_RUNGS;
}

/** A place on rung `rung`, `t` of the way from strand 0 to strand 1. */
export function onRung(rung: number, t: number): Vec3 {
  const a = strandPoint(0, rungAt(rung));
  const b = strandPoint(1, rungAt(rung));
  return [a[0] + (b[0] - a[0]) * t, a[1], a[2] + (b[2] - a[2]) * t];
}

/** A place on the skin of a strand at `u`, `side` radians round it; 0 faces outward. */
function onStrand(strand: number, u: number, side: number): Vec3 {
  const at = strandPoint(strand, u);
  const out = unit(at[0], 0, at[2]);
  const pace = HELIX_TURNS * TAU * HELIX_RADIUS;
  const along = unit(-out[2] * pace, 2 * HELIX_HEIGHT, out[0] * pace);
  const across: Vec3 = [
    along[1] * out[2] - along[2] * out[1],
    along[2] * out[0] - along[0] * out[2],
    along[0] * out[1] - along[1] * out[0],
  ];
  const skin = HELIX_TUBE * 1.12;
  const c = Math.cos(side) * skin;
  const s = Math.sin(side) * skin;
  return [
    at[0] + out[0] * c + across[0] * s,
    at[1] + out[1] * c + across[1] * s,
    at[2] + out[2] * c + across[2] * s,
  ];
}

export function layoutHelix(neurons: readonly Neuron[], seed: string): BrainLayout {
  const count = neurons.length;
  const layout = emptyLayout(count);
  if (count === 0) return layout;
  const order = treeOrder(neurons);
  const { positions } = layout;
  const total = order.files.length;
  // Without a time first (the bottom), then oldest to newest; the walk's order keeps a folder's
  // files together where the time does not tell them apart.
  const ranked = order.files
    .map((index, walk) => ({ index, walk, time: neurons[index]?.time ?? -1 }))
    .sort((a, b) => a.time - b.time || a.walk - b.walk);
  const rankOf: number[] = new Array<number>(count).fill(0);
  for (const [rank, entry] of ranked.entries()) {
    rankOf[entry.index] = rank;
    const u = 0.012 + (0.976 * (rank + 0.5)) / total;
    // Mostly on the outer side, where they are seen.
    const side = (((rank >> 1) * 0.6180339887) % 1) * 3.8 - 1.9;
    setPoint(positions, entry.index, onStrand(rank % 2, u, side));
  }
  // The time line starts at the root, below the oldest file; a folder sits on the rung at the
  // median of its files' times.
  setPoint(positions, 0, [0, -HELIX_HEIGHT - 0.04, 0]);
  for (let index = 1; index < count; index += 1) {
    if (neurons[index]?.kind !== "dir") continue;
    const from = order.first[index] ?? 0;
    const to = order.last[index] ?? 0;
    const rand = randomOf(seed, neurons, index);
    let u = 0;
    if (to > from) {
      const ranks = order.files
        .slice(from, to)
        .map((file) => rankOf[file] ?? 0)
        .sort((a, b) => a - b);
      u = ((ranks[Math.floor(ranks.length / 2)] ?? 0) + 0.5) / total;
    }
    const rung = Math.min(HELIX_RUNGS - 1, Math.floor(u * HELIX_RUNGS));
    const [x, y, z] = onRung(rung, 0.2 + 0.6 * rand());
    setPoint(positions, index, [x, y + HELIX_TUBE * 0.6, z]);
  }
  return layout;
}

/** The molecule in specks: two strands and the rungs between them. */
export const helixDust: Dust = (count) =>
  specksOf(
    count,
    (random) => {
      if (random() < 0.66) {
        const wide = HELIX_TUBE * 0.45;
        const strand = random() < 0.5 ? 0 : 1;
        return {
          point: strandPoint(strand, random(), bell(random) * wide, bell(random) * 0.07),
          scale: 0.6 + random() * 0.7,
        };
      }
      return {
        point: onRung(Math.floor(random() * HELIX_RUNGS), 0.06 + random() * 0.88),
        scale: 0.5 + random() * 0.4,
      };
    },
    "hangar-helix-dust",
  );

/** Where the cores float: in a ring above the strands' upper end, the present. */
export function helixCores(count: number): Vec3[] {
  return Array.from({ length: count }, (_, index): Vec3 => {
    const turn = (index / count) * TAU;
    const radius = count === 1 ? 0 : 0.06 + 0.014 * count;
    return [Math.cos(turn) * radius, HELIX_HEIGHT + 0.07, Math.sin(turn) * radius];
  });
}
