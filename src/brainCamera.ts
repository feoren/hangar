// The second brain's camera (ADR 0040): the search's flight toward the best match, which turns
// the camera and comes a little closer so the neuron sits in the middle of the view in front of
// the rest; the wheel's zoom; the shift of the whole brain with the right button or two fingers
// (`panCamera`, within `PAN_LIMIT` so the brain never leaves the view); and the way back to the
// first view (`homeCamera`). The camera orbits the brain's middle moved by its `pan`
// (brainRender.ts `viewMatrix`), so "toward" means a yaw and a pitch that put the neuron on the
// line between the middle and the eye, with the shift undone on the way. Pure, tested in
// brainCamera.test.ts.

import type { Vec3 } from "./brainLayout";
import { FOV, type Camera } from "./brainRender";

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
 * middle and the eye (`viewMatrix` maps it onto the view's axis), the pitch within `limits.pitch`
 * (and not below `limits.lowest`),
 * the yaw the nearest turn to the current one (no lap around the brain), and the distance closer
 * (never farther than now, never nearer than `limits.min`).
 */
export function aimAt(
  point: Vec3,
  from: Camera,
  limits: { pitch: number; lowest?: number; min: number },
): Camera {
  const [x, y, z] = point;
  const reach = Math.hypot(x, y, z);
  const distance = Math.max(limits.min, Math.min(from.distance, APPROACH));
  // A shifted view comes back to the middle on the way, so the neuron lands in front.
  const centered = from.pan === undefined ? {} : { pan: ORIGIN };
  if (reach < NEAR_MIDDLE) return { ...from, distance, ...centered };
  const flat = Math.hypot(x, z);
  const yaw = atan2Near(-x, z, from.yaw);
  const pitch = Math.max(
    limits.lowest ?? -limits.pitch,
    Math.min(limits.pitch, Math.atan2(y, flat)),
  );
  return { yaw, pitch, distance, ...centered };
}

const ORIGIN: Vec3 = [0, 0, 0];

/**
 * The way back to the first view of a shape (brainFit.ts): its own side, the nearest turn to the
 * current yaw (no lap round the brain), the distance that fits the shape, its own pitch, and the
 * height of its middle in the middle of the view.
 */
export function homeCamera(
  from: Camera,
  {
    yaw,
    distance,
    pitch,
    middle,
  }: { yaw: number; distance: number; pitch: number; middle: number },
): Camera {
  return {
    yaw: yaw + TURN * Math.round((from.yaw - yaw) / TURN),
    pitch,
    distance,
    pan: [0, middle, 0],
  };
}

/**
 * How far the middle may be shifted, in brain units: every shape reaches about 0.95 from its
 * middle, so at this distance part of it always stays in the view.
 */
export const PAN_LIMIT = 0.75;

/**
 * The camera after the brain was dragged `dx`, `dy` CSS pixels on a view `height` pixels tall:
 * the brain follows the pointer (the part under it stays under it at the middle's depth), and the
 * shift stays within `PAN_LIMIT`, so the brain never leaves the view.
 */
export function panCamera(camera: Camera, dx: number, dy: number, height: number): Camera {
  const perPixel = (2 * camera.distance * Math.tan(FOV / 2)) / Math.max(1, height);
  const cy = Math.cos(camera.yaw);
  const sy = Math.sin(camera.yaw);
  const cp = Math.cos(camera.pitch);
  const sp = Math.sin(camera.pitch);
  // The view's right and up in the brain's space: the first two rows of `viewMatrix`.
  const right: Vec3 = [cy, 0, sy];
  const up: Vec3 = [sp * sy, cp, -sp * cy];
  const [px, py, pz] = camera.pan ?? ORIGIN;
  // Dragging right moves the brain right: the point the camera orbits moves left.
  const next: Vec3 = [
    px - (right[0] * dx - up[0] * dy) * perPixel,
    py - (right[1] * dx - up[1] * dy) * perPixel,
    pz - (right[2] * dx - up[2] * dy) * perPixel,
  ];
  return { ...camera, pan: clampPan(next) };
}

/** A shift brought back within `PAN_LIMIT` of the middle. */
export function clampPan(pan: Vec3): Vec3 {
  const length = Math.hypot(pan[0], pan[1], pan[2]);
  if (length <= PAN_LIMIT) return pan;
  const scale = PAN_LIMIT / length;
  return [pan[0] * scale, pan[1] * scale, pan[2] * scale];
}

/** What a wheel event asks for: zoom (the mouse wheel, a pinch) or shift (two fingers). */
export type WheelIntent = "zoom" | "pan";

/** Events closer than this belong to one gesture, which keeps the intent it started with. */
const GESTURE_GAP_MS = 160;

/**
 * Whether a wheel event zooms or shifts the brain. A pinch on a touchpad arrives with Ctrl held
 * and always zooms. Two fingers on a touchpad scroll sideways as well as up and down, which a
 * mouse wheel never does: a gesture that starts with a sideways part shifts the brain; a mouse
 * wheel, or two fingers straight up and down, zoom as before. Within one gesture the intent stays,
 * so a shift does not turn into a zoom half way.
 */
export function wheelIntent(
  event: { ctrlKey: boolean; deltaX: number; deltaMode: number },
  last: { intent: WheelIntent; at: number } | null,
  now: number,
): WheelIntent {
  if (event.ctrlKey) return "zoom";
  if (last !== null && now - last.at < GESTURE_GAP_MS) return last.intent;
  return event.deltaMode === 0 && event.deltaX !== 0 ? "pan" : "zoom";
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
  const turned = {
    yaw: from.yaw + (to.yaw - from.yaw) * k,
    pitch: from.pitch + (to.pitch - from.pitch) * k,
    distance: from.distance + (to.distance - from.distance) * k,
  };
  if (from.pan === undefined && to.pan === undefined) return turned;
  const a = from.pan ?? ORIGIN;
  const b = to.pan ?? ORIGIN;
  return {
    ...turned,
    pan: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k],
  };
}
