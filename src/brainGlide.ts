// How the second brain glides from one shape into another (ADR 0040, "Shapes"): the neurons, the
// dust and the arcs mixed on one curve, the same in both drawings. Pure, tested in
// brainShapes.test.ts.

import type { Synapse } from "./brain";

/** How long the neurons glide from one shape into the next. */
export const MORPH_SECONDS = 0.9;

/** How strongly a synapse bends toward the middle (negative: away from it). */
export type BendRule = (kind: Synapse["kind"] | "thought", length: number) => number;

/** The arcs of two rules mixed, `t` from 0 (the first) to 1 (the second), on the glide's curve. */
export function blendBend(from: BendRule, to: BendRule, t: number): BendRule {
  const own = ease(t);
  return (kind, length) => from(kind, length) * (1 - own) + to(kind, length) * own;
}

/** A glide's progress after `seconds` more, from 0 to 1 and never beyond. */
export function advanceMorph(t: number, seconds: number): number {
  return Math.min(1, Math.max(0, t) + Math.max(0, seconds) / MORPH_SECONDS);
}

function ease(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5 ? 4 * clamped ** 3 : 1 - (-2 * clamped + 2) ** 3 / 2;
}

/** Share of the glide by which the neurons start apart, so the cloud flows and does not slide. */
const STAGGER = 0.35;

/**
 * `out` = the positions `from` and `to` mixed at `t` (0..1), each neuron on its own slight delay
 * so the swarm flows into the new shape. `t` 0 is `from`, 1 is `to` exactly.
 */
export function blendPositions(
  from: Float32Array,
  to: Float32Array,
  t: number,
  out: Float32Array,
): void {
  const items = Math.floor(Math.min(from.length, to.length, out.length) / 3);
  for (let index = 0; index < items; index += 1) {
    const delay = ((index * 0.6180339887) % 1) * STAGGER;
    const own = ease((t - delay) / (1 - STAGGER));
    for (let axis = 0; axis < 3; axis += 1) {
      const a = from[index * 3 + axis] ?? 0;
      const b = to[index * 3 + axis] ?? 0;
      out[index * 3 + axis] = a + (b - a) * own;
    }
  }
}

/** The same for dust clouds (x, y, z, size per speck). */
export function blendDust(
  from: Float32Array,
  to: Float32Array,
  t: number,
  out: Float32Array,
): void {
  const items = Math.floor(Math.min(from.length, to.length, out.length) / 4);
  for (let index = 0; index < items; index += 1) {
    const delay = ((index * 0.7548776662) % 1) * STAGGER;
    const own = ease((t - delay) / (1 - STAGGER));
    for (let axis = 0; axis < 4; axis += 1) {
      const a = from[index * 4 + axis] ?? 0;
      const b = to[index * 4 + axis] ?? 0;
      out[index * 4 + axis] = a + (b - a) * own;
    }
  }
}
