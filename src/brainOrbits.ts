// The motion inside a shape of the second brain (ADR 0040, "Shapes"): planets that circle the sun,
// moons that circle their planet, electrons on their orbits, a galaxy that turns faster in its
// core, a school of fish that the current carries a little. A shape describes its motion as data
// beside its layout (`BrainLayout.motion`); this module turns that description and a time into
// positions. Pure and deterministic: the same layout and time always give the same places, and
// time 0 is the layout as it was laid out. The controller owns the time (it stands still with the
// brain); the dust's share of the motion (`DiscSpin`) runs in the vertex shader with the same
// formula as `discAngle`.

import type { Vec3 } from "./brainLayout";

/**
 * A disc that turns about an axis through the middle: its core (within `coreIn`) at `inner`
 * radians per second, beyond `coreOut` at `outer`, smoothly between. On top, everything within
 * `reach` sways back and forth by up to `sway` radians at the middle (less further out), once per
 * `2 pi / swayRate` seconds. The sway keeps a galaxy's arms winding and unwinding instead of
 * winding up for good, which a plain faster middle would do within minutes.
 */
export interface DiscSpin {
  /** Unit axis through the middle. */
  axis: Vec3;
  inner: number;
  outer: number;
  coreIn: number;
  coreOut: number;
  sway: number;
  swayRate: number;
  reach: number;
}

/**
 * Per neuron, how it moves: it circles the middle about `axis` at `rate` radians per second (plus
 * the shared sway), and, if it has a `pivot` (a moon's planet), it also circles that neuron at
 * `spin` radians per second about the same axis while it moves along with it. `flat` is the
 * squash the shape put on its height after laying out circles (the atom's), so its orbits turn as
 * circles and are squashed again. `disc` turns the dust; `null` leaves the dust where it is.
 */
export interface ShapeMotion {
  /** x, y, z per neuron: a unit axis. */
  axis: Float32Array;
  rate: Float32Array;
  /** Radians the neuron's angle sways by, at `swayRate`. */
  sway: Float32Array;
  swayRate: number;
  /** The neuron circled as well, or -1. */
  pivot: Int32Array;
  spin: Float32Array;
  flat: number;
  disc: DiscSpin | null;
  /**
   * How far slow waves carry every neuron off its place and back; none when left out. Neighbors
   * ride the same wave, so a school flows and does not jitter.
   */
  drift?: number;
}

/** A motion for `count` neurons in which nothing moves yet. */
export function stillMotion(count: number): ShapeMotion {
  const axis = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) axis[index * 3 + 1] = 1;
  return {
    axis,
    rate: new Float32Array(count),
    sway: new Float32Array(count),
    swayRate: 0,
    pivot: new Int32Array(count).fill(-1),
    spin: new Float32Array(count),
    flat: 1,
    disc: null,
  };
}

/** Neuron `index` circles the middle about `axis` (unit) at `rate`, swaying by `sway`. */
export function circleMiddle(
  motion: ShapeMotion,
  index: number,
  axis: Vec3,
  rate: number,
  sway = 0,
): void {
  if (index < 0 || index >= motion.rate.length) return;
  motion.axis[index * 3] = axis[0];
  motion.axis[index * 3 + 1] = axis[1];
  motion.axis[index * 3 + 2] = axis[2];
  motion.rate[index] = rate;
  motion.sway[index] = sway;
}

/** Neuron `index` circles `pivot` at `spin`, about the axis it circles the middle with. */
export function circleNeuron(
  motion: ShapeMotion,
  index: number,
  pivot: number,
  spin: number,
): void {
  if (index < 0 || index >= motion.rate.length || pivot === index) return;
  motion.pivot[index] = pivot;
  motion.spin[index] = spin;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** The turn rate of a disc at distance `r` from its axis. */
export function discRate(disc: DiscSpin, r: number): number {
  const core = 1 - smoothstep(disc.coreIn, disc.coreOut, r);
  return disc.outer + (disc.inner - disc.outer) * core;
}

/** How far the sway of a disc reaches at distance `r` from its axis, in radians. */
export function discSway(disc: DiscSpin, r: number): number {
  return disc.sway * (1 - Math.min(1, r / Math.max(1e-6, disc.reach)));
}

/** The angle a point of the disc at distance `r` from its axis has turned by at time `t`. */
export function discAngle(disc: DiscSpin, r: number, t: number): number {
  return discRate(disc, r) * t + discSway(disc, r) * Math.sin(disc.swayRate * t);
}

/** The distance of `point` from the axis `axis` (unit) through the middle. */
export function axisDistance(axis: Vec3, point: Vec3): number {
  const along = axis[0] * point[0] + axis[1] * point[1] + axis[2] * point[2];
  return Math.hypot(
    point[0] - along * axis[0],
    point[1] - along * axis[1],
    point[2] - along * axis[2],
  );
}

/** Neuron `index` turns with `disc` like the dust round it: its rate and sway from its distance. */
export function turnWithDisc(
  motion: ShapeMotion,
  index: number,
  disc: DiscSpin,
  point: Vec3,
): void {
  const r = axisDistance(disc.axis, point);
  circleMiddle(motion, index, disc.axis, discRate(disc, r), discSway(disc, r));
}

/** The layout was scaled about the middle by `scale`: the disc's distances scale with it. */
export function scaleMotion(motion: ShapeMotion, scale: number): void {
  if (motion.drift !== undefined) motion.drift *= scale;
  const disc = motion.disc;
  if (disc === null) return;
  motion.disc = {
    ...disc,
    coreIn: disc.coreIn * scale,
    coreOut: disc.coreOut * scale,
    reach: disc.reach * scale,
  };
}

/**
 * Rotates (x, y, z) about the unit axis (ax, ay, az) by the angle with cosine `c` and sine `s`
 * (Rodrigues) and writes it to `out` at `at`. Numbers in, numbers out: nothing is allocated.
 */
function rotateInto(
  out: Float32Array,
  at: number,
  x: number,
  y: number,
  z: number,
  ax: number,
  ay: number,
  az: number,
  c: number,
  s: number,
): void {
  const dot = (ax * x + ay * y + az * z) * (1 - c);
  out[at] = x * c + (ay * z - az * y) * s + ax * dot;
  out[at + 1] = y * c + (az * x - ax * z) * s + ay * dot;
  out[at + 2] = z * c + (ax * y - ay * x) * s + az * dot;
}

/** A wave through the school at `place` and time `t`; 0 at time 0, so the layout stays the start. */
function wave(rate: number, place: number, t: number): number {
  return Math.sin(rate * t + place) - Math.sin(place);
}

/**
 * `out` = the positions `rest` (as laid out) moved by `motion` to time `t` in seconds. Neurons that
 * do not move are copied. `out` must not be `rest`; nothing is allocated, so it runs every frame.
 */
export function moveInto(
  motion: ShapeMotion,
  rest: Float32Array,
  t: number,
  out: Float32Array,
): void {
  const count = Math.min(
    motion.rate.length,
    Math.floor(rest.length / 3),
    Math.floor(out.length / 3),
  );
  const flat = motion.flat > 0 ? motion.flat : 1;
  const sway = Math.sin(motion.swayRate * t);
  const drift = t === 0 ? 0 : (motion.drift ?? 0);
  for (let index = 0; index < count; index += 1) {
    const at = index * 3;
    const rate = motion.rate[index] ?? 0;
    const swing = motion.sway[index] ?? 0;
    const pivot = motion.pivot[index] ?? -1;
    const spin = motion.spin[index] ?? 0;
    const x = rest[at] ?? 0;
    const y = rest[at + 1] ?? 0;
    const z = rest[at + 2] ?? 0;
    const angle = rate * t + swing * sway;
    const own = pivot < 0 ? 0 : spin * t;
    // Unturned it stays exactly where it was laid out (time 0 is the layout, bit for bit).
    if (angle === 0 && own === 0) {
      out[at] = x;
      out[at + 1] = y;
      out[at + 2] = z;
      if (drift > 0) {
        const phase = index * 2.4;
        out[at] = x + drift * wave(0.5, z * 5 + phase, t);
        out[at + 1] = y + drift * 0.7 * wave(0.41, x * 4 + z * 3 + phase * 0.3, t);
        out[at + 2] = z + drift * wave(0.36, x * 5 + phase * 0.5, t);
      }
      continue;
    }
    const ax = motion.axis[at] ?? 0;
    const ay = motion.axis[at + 1] ?? 1;
    const az = motion.axis[at + 2] ?? 0;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    if (pivot < 0 || pivot >= count) {
      rotateInto(out, at, x, y / flat, z, ax, ay, az, c, s);
      out[at + 1] = (out[at + 1] ?? 0) * flat;
      continue;
    }
    // A moon: its planet's place moved along the orbit, plus its own offset turned round it.
    const px = rest[pivot * 3] ?? 0;
    const py = (rest[pivot * 3 + 1] ?? 0) / flat;
    const pz = rest[pivot * 3 + 2] ?? 0;
    rotateInto(out, at, px, py, pz, ax, ay, az, c, s);
    const cx = out[at] ?? 0;
    const cy = out[at + 1] ?? 0;
    const cz = out[at + 2] ?? 0;
    rotateInto(out, at, x - px, y / flat - py, z - pz, ax, ay, az, Math.cos(own), Math.sin(own));
    out[at] = cx + (out[at] ?? 0);
    out[at + 1] = (cy + (out[at + 1] ?? 0)) * flat;
    out[at + 2] = cz + (out[at + 2] ?? 0);
  }
}

/**
 * A copy of `dust` (x, y, z, size per speck) turned by `disc` to time `t`, as the vertex shader
 * turns it (brainRender.ts): for the glide between two shapes, while the shader's spin is off.
 */
export function spinDust(dust: Float32Array, disc: DiscSpin | null, t: number): Float32Array {
  const out = Float32Array.from(dust);
  if (disc === null || t === 0) return out;
  const [ax, ay, az] = disc.axis;
  for (let at = 0; at + 3 < dust.length; at += 4) {
    const x = dust[at] ?? 0;
    const y = dust[at + 1] ?? 0;
    const z = dust[at + 2] ?? 0;
    const angle = discAngle(disc, axisDistance(disc.axis, [x, y, z]), t);
    rotateInto(out, at, x, y, z, ax, ay, az, Math.cos(angle), Math.sin(angle));
  }
  return out;
}

/** How far the swarm keeps away from an agent at work. */
export const SWARM_CLEARING = 0.2;

/**
 * The swarm making room: every point closer than `radius` to one of `avoid` moves out along the
 * line from it, the nearest the most, so a clearing opens round each working agent. A new array;
 * the same input always gives the same result.
 */
export function dodgeSwarm(
  positions: Float32Array,
  avoid: readonly Vec3[],
  radius: number = SWARM_CLEARING,
): Float32Array {
  const out = Float32Array.from(positions);
  if (avoid.length === 0) return out;
  for (let index = 0; index < out.length; index += 3) {
    let x = out[index] ?? 0;
    let y = out[index + 1] ?? 0;
    let z = out[index + 2] ?? 0;
    for (const [ax, ay, az] of avoid) {
      const dx = x - ax;
      const dy = y - ay;
      const dz = z - az;
      const distance = Math.hypot(dx, dy, dz);
      if (distance >= radius) continue;
      // Straight up when a point sits exactly on the agent: any fixed way out will do.
      const [ux, uy, uz] =
        distance < 1e-6 ? [0, 1, 0] : [dx / distance, dy / distance, dz / distance];
      const moved = distance + (radius - distance) * 0.8;
      x = ax + ux * moved;
      y = ay + uy * moved;
      z = az + uz * moved;
    }
    out[index] = x;
    out[index + 1] = y;
    out[index + 2] = z;
  }
  return out;
}
