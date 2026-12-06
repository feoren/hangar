// The second brain's camera flight (ADR 0040): the search turns the camera toward the best match
// and comes a little closer, so the neuron sits in the middle of the view in front of the rest.
// The camera orbits the brain's middle (brainRender.ts `viewMatrix`), so "toward" means a yaw and
// a pitch that put the neuron on the line between the middle and the eye. Pure, tested in
// brainCamera.test.ts.

import type { Vec3 } from "./brainLayout";
import type { Camera } from "./brainRender";

/** Seconds a flight takes: long enough to follow, short enough not to wait for. */
export const FLY_SECONDS = 0.8;
/**
 * The distance a flight comes to (the view starts at 2.45): a little closer, so the match stands
 * out, yet the whole brain stays around it and the near neurons do not swell into blots.
 */
const APPROACH = 2.1;
/** A neuron this close to the middle has no direction of its own: the camera only comes closer. */
const NEAR_MIDDLE = 0.05;

const TURN = Math.PI * 2;

/**
 * The camera that looks at `point` head on: yaw and pitch such that the neuron lies between the
 * middle and the eye (`viewMatrix` maps it onto the view's axis), the pitch within `limits.pitch`,
 * the yaw the nearest turn to the current one (no lap around the brain), and the distance closer
 * (never farther than now, never nearer than `limits.min`).
 */
export function aimAt(point: Vec3, from: Camera, limits: { pitch: number; min: number }): Camera {
  const [x, y, z] = point;
  const reach = Math.hypot(x, y, z);
  const distance = Math.max(limits.min, Math.min(from.distance, APPROACH));
  if (reach < NEAR_MIDDLE) return { ...from, distance };
  const flat = Math.hypot(x, z);
  const yaw = atan2Near(-x, z, from.yaw);
  const pitch = Math.max(-limits.pitch, Math.min(limits.pitch, Math.atan2(y, flat)));
  return { yaw, pitch, distance };
}

/** `atan2(y, x)` moved by whole turns to lie within half a turn of `near`. */
function atan2Near(y: number, x: number, near: number): number {
  const angle = Math.atan2(y, x);
  return angle + TURN * Math.round((near - angle) / TURN);
}

/**
 * The distance after one wheel step of `deltaY` (out for a positive one): never nearer than
 * `limits.min`, and out to the farthest of `limits.max`, the distance that fits the whole brain
 * into the view (`limits.fitted`, beyond `max` in a narrow pane of the split view, ADR 0044) and
 * the current one. So a step out never comes closer, not even after the view got wider while the
 * camera stood far back; it simply stays, and the page scrolls on.
 */
export function wheelDistance(
  distance: number,
  deltaY: number,
  limits: { min: number; max: number; fitted: number },
): number {
  const far = Math.max(limits.max, limits.fitted, distance);
  return Math.min(far, Math.max(limits.min, distance * Math.exp(deltaY * 0.0012)));
}

/** Ease in and out: a calm start, a calm landing. */
export function ease(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5 ? 4 * clamped ** 3 : 1 - (-2 * clamped + 2) ** 3 / 2;
}

/** The camera `t` (0 to 1) of the way from `from` to `to`, eased. */
export function flyCamera(from: Camera, to: Camera, t: number): Camera {
  // The landing is exact, not a float's breadth off the aim.
  if (t >= 1) return { ...to };
  const k = ease(t);
  return {
    yaw: from.yaw + (to.yaw - from.yaw) * k,
    pitch: from.pitch + (to.pitch - from.pitch) * k,
    distance: from.distance + (to.distance - from.distance) * k,
  };
}
