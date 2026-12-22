// How the second brain's camera frames a shape (ADR 0040): what the shape reaches with its
// neurons, its body and the sessions' cores, how far from above it is first seen, and the distance
// from which it fills the stage from every side without leaving it. Pure, tested in
// brainFit.test.ts and, for every shape, in brainShapes.test.ts.

import type { BrainLayout, Vec3 } from "./brainLayout";
import { bodyReach, FLOCK_FLOATS } from "./brainMesh";
import { moveInto } from "./brainOrbits";
import { FOV } from "./brainRender";
import type { BrainShape } from "./brainShape";

/** A ring round the vertical axis: while the shape turns, its points sweep such rings. */
export interface Ring {
  y: number;
  radius: number;
}

/** What a shape reaches: the widest ring at every height, and its lowest and highest point. */
export interface Extent {
  rings: readonly Ring[];
  bottom: number;
  top: number;
}

/**
 * How far the camera may stand back to fit a shape, apart from how far the person may zoom out: a
 * narrow pane of the split view (ADR 0044, about 0.42 wide to high in three columns) needs it.
 */
export const FIT_MAX = 12;
/** The share of the stage a shape fills at most, so names and cards keep some room at the edge. */
export const FILL = 0.94;
/** Even a project of one neuron counts as this big, so the camera stays outside it. */
const SMALLEST = { radius: 0.4, half: 0.25 } as const;
/** Heights told apart; enough that a tree's crown does not count at its foot. */
const BANDS = 32;

/** How far from above a shape is first seen, where it differs from the others. */
const PITCH: Partial<Record<BrainShape, number>> = {
  brain: 0.3,
  city: 0.46,
  tree: 0.1,
  galaxy: 0.24,
  solar: 0.2,
  sphere: 0.2,
  constellations: 0.14,
  helix: 0.08,
  nebula: 0.12,
  crystal: 0.22,
  coral: 0.3,
  mycelium: 0.12,
  atom: 0.16,
  swarm: 0.1,
};
const DEFAULT_PITCH = 0.16;

export function homePitch(shape: BrainShape): number {
  return PITCH[shape] ?? DEFAULT_PITCH;
}

/**
 * The side a shape is first seen from. The flat shapes lean toward the usual one; the brain turns
 * until both halves, the cleft between them and the cerebellum show.
 */
export function homeYaw(shape: BrainShape): number {
  return shape === "brain" ? 2.2 : 1.2;
}

/** The lowest pitch a shape may be seen from: nobody looks at a city from below its ground. */
export function lowestPitch(shape: BrainShape, limit: number): number {
  return shape === "city" ? 0.06 : -limit;
}

/** Moments of a shape's own motion (brainOrbits.ts) that are measured, and seconds between them. */
const MOMENTS = 24;
const MOMENT_SECONDS = 13.7;

/**
 * What `layout` reaches with its body, the `cores` that float in it and the `dust` that is drawn
 * for it; a shape with a motion of its own as far as its neurons get on their way.
 */
export function extentOf(
  layout: BrainLayout,
  cores: readonly Vec3[],
  dust: Float32Array | null = null,
): Extent {
  const sources: (readonly [values: ArrayLike<number>, stride: number])[] = [
    [layout.positions, 3],
    ...cores.map((core) => [core, 3] as const),
  ];
  if (layout.body !== undefined) sources.push(...bodyReach(layout.body));
  const flock = layout.body?.flock;
  if (flock !== undefined) sources.push([flockReach(layout.positions, flock), 3]);
  if (dust !== null) sources.push([dust, 4]);
  if (layout.motion !== undefined) {
    for (let moment = 1; moment <= MOMENTS; moment += 1) {
      const moved = new Float32Array(layout.positions.length);
      moveInto(layout.motion, layout.positions, moment * MOMENT_SECONDS, moved);
      sources.push([moved, 3]);
    }
  }
  let bottom = Infinity;
  let top = -Infinity;
  for (const [values, stride] of sources) {
    for (let at = 1; at < values.length; at += stride) {
      const y = values[at] ?? 0;
      if (y < bottom) bottom = y;
      if (y > top) top = y;
    }
  }
  if (bottom > top) [bottom, top] = [0, 0];
  const band = Math.max(1e-6, (top - bottom) / BANDS);
  const widest = new Float64Array(BANDS).fill(-1);
  for (const [values, stride] of sources) {
    for (let at = 0; at + 2 < values.length; at += stride) {
      const own = Math.min(BANDS - 1, Math.floor(((values[at + 1] ?? 0) - bottom) / band));
      const radius = Math.hypot(values[at] ?? 0, values[at + 2] ?? 0);
      if (radius > (widest[own] ?? 0)) widest[own] = radius;
    }
  }
  const middle = (bottom + top) / 2;
  const rings: Ring[] = [
    { y: middle - SMALLEST.half, radius: SMALLEST.radius },
    { y: middle + SMALLEST.half, radius: SMALLEST.radius },
  ];
  for (const [index, radius] of widest.entries()) {
    if (radius < 0) continue;
    rings.push({ y: bottom + band * index, radius }, { y: bottom + band * (index + 1), radius });
  }
  return { rings, bottom, top };
}

/** The places the animals of a flock reach round their neurons, while they turn and swim. */
function flockReach(positions: Float32Array, flock: Float32Array): Float32Array {
  const edges: number[] = [];
  for (let index = 0; index * 3 < positions.length; index += 1) {
    const size = flock[index * FLOCK_FLOATS + 2] ?? 0;
    if (size <= 0) continue;
    const x = positions[index * 3] ?? 0;
    const y = positions[index * 3 + 1] ?? 0;
    const z = positions[index * 3 + 2] ?? 0;
    const wide = Math.hypot(x, z) || 1;
    const out = (wide + 0.6 * size) / wide;
    edges.push(x * out, y + 0.3 * size, z * out, x * out, y - 0.3 * size, z * out);
  }
  return Float32Array.from(edges);
}

/** Where the camera looks (a height on the vertical axis) and from how far. */
export interface Framing {
  middle: number;
  distance: number;
}

/**
 * The framing in which a shape just fills `fill` of a view of `aspect` (width to height), seen from
 * `pitch` above; the same from every side, so it holds while the shape turns. The eye sees near
 * things bigger, so the height is moved until as much room is left above the shape as below it.
 */
export function frameExtent(extent: Extent, aspect: number, pitch: number, fill = FILL): Framing {
  let middle = (extent.bottom + extent.top) / 2;
  let distance = distanceFor(extent, middle, aspect, pitch, fill).distance;
  for (let round = 0; round < 6; round += 1) {
    const { above, below } = distanceFor(extent, middle, aspect, pitch, fill, distance);
    middle += (((above - below) / 2) * distance) / Math.cos(pitch);
    distance = distanceFor(extent, middle, aspect, pitch, fill).distance;
  }
  return { middle, distance };
}

/**
 * The distance that holds every ring when the camera looks at `middle`, and how far the shape
 * reaches above and below the view's axis (as a slope) from `seen`.
 */
function distanceFor(
  extent: Extent,
  middle: number,
  aspect: number,
  pitch: number,
  fill: number,
  seen = 0,
): { distance: number; above: number; below: number } {
  const focal = 1 / Math.tan(FOV / 2) / fill;
  const across = focal / Math.max(0.05, aspect);
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  let distance = 0;
  let above = 0;
  let below = 0;
  for (const ring of extent.rings) {
    const y = ring.y - middle;
    for (let step = 0; step < 48; step += 1) {
      const turn = (step / 48) * Math.PI * 2;
      const z = Math.sin(turn) * ring.radius;
      // The point in the view (brainRender.ts `viewMatrix`) before the camera steps back.
      const right = Math.abs(Math.cos(turn)) * ring.radius;
      const up = c * y - s * z;
      const near = s * y + c * z;
      distance = Math.max(distance, near + right * across, near + Math.abs(up) * focal);
      const slope = up / Math.max(0.1, seen - near);
      above = Math.max(above, slope);
      below = Math.max(below, -slope);
    }
  }
  return { distance: Math.min(FIT_MAX, distance), above, below };
}
