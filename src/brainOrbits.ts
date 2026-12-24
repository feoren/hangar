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
 * radians per second, beyond `coreOut` at `outer`, smoothly between. With a `wave` it turns like a
 * galaxy instead: `inner` in the middle and ever slower outward.
 */
export interface DiscSpin {
  /** Unit axis through the middle. */
  axis: Vec3;
  inner: number;
  outer: number;
  coreIn: number;
  coreOut: number;
  wave: DensityWave | null;
}

/**
 * The spiral of a galaxy as a density wave. Every star keeps its own orbit and its own speed, the
 * inner ones the fastest; on its way it lingers in the arms and hurries between them, like cars in
 * a jam. So the arms are where the stars are dense at the moment, not always the same stars, and
 * they never wind up, however long the faster middle runs ahead.
 */
export interface DensityWave {
  /** Within it the disc turns almost as one; outside the speed falls as round a heavy middle. */
  core: number;
  arms: number;
  /** Radians per second the arms themselves turn, slower than every star. */
  pattern: number;
  /** How far an arm trails: radians per e-fold of the distance. */
  winding: number;
  /** How crowded the arms are, 0 (even rings) to below 1. */
  crowd: number;
  /** The wave sets in between these distances; the middle stays round. */
  from: number;
  full: number;
}

/**
 * Per neuron, how it moves: it circles the middle about `axis` at `rate` radians per second, or
 * with the wave of `disc` where it `rides`, and, if it has a `pivot` (a moon's planet), it also
 * circles that neuron at `spin` radians per second about the same axis while it moves along with
 * it. `flat` is the squash the shape put on its height after laying out circles (the atom's), so
 * its orbits turn as circles and are squashed again. `disc` turns the dust; `null` leaves the dust
 * where it is.
 */
export interface ShapeMotion {
  /** x, y, z per neuron: a unit axis. */
  axis: Float32Array;
  rate: Float32Array;
  /** 1 for a neuron that turns with the wave of `disc`, as the dust does. */
  rides: Uint8Array;
  /** Radians a riding neuron is ahead of its own rate (`rideOn`). */
  lead: Float32Array;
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
    rides: new Uint8Array(count),
    lead: new Float32Array(count),
    pivot: new Int32Array(count).fill(-1),
    spin: new Float32Array(count),
    flat: 1,
    disc: null,
  };
}

/** Neuron `index` circles the middle about `axis` (unit) at `rate`. */
export function circleMiddle(motion: ShapeMotion, index: number, axis: Vec3, rate: number): void {
  if (index < 0 || index >= motion.rate.length) return;
  motion.axis[index * 3] = axis[0];
  motion.axis[index * 3 + 1] = axis[1];
  motion.axis[index * 3 + 2] = axis[2];
  motion.rate[index] = rate;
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

/** The turn rate of a disc at distance `r` from its axis (with a wave: averaged over an orbit). */
export function discRate(disc: DiscSpin, r: number): number {
  const { wave } = disc;
  if (wave !== null) return disc.inner / (1 + (r / wave.core) ** 2) ** 0.75;
  const core = 1 - smoothstep(disc.coreIn, disc.coreOut, r);
  return disc.outer + (disc.inner - disc.outer) * core;
}

/** The angle at which the first arm lies at distance `r` and time 0: further out it trails. */
function armAngle(wave: DensityWave, r: number): number {
  return -wave.winding * Math.log(Math.max(1e-3, r / wave.core));
}

/**
 * Squeezes an even flow into the arms, or with `-crowd` back: `phase` 0 is the middle of an arm.
 * The two undo each other exactly (they are Kepler's true and eccentric anomaly).
 */
function crowdPhase(phase: number, crowd: number): number {
  return phase - 2 * Math.atan2(crowd * Math.sin(phase), 1 + crowd * Math.cos(phase));
}

/** Two unit directions across the disc; turning goes from the first to the second. */
function discFrame([ax, ay, az]: Vec3): readonly [Vec3, Vec3] {
  const size = Math.hypot(ax, ay) || 1;
  const [ux, uy] = [ay / size, -ax / size];
  return [
    [ux, uy, 0],
    [-az * uy, az * ux, ax * uy - ay * ux],
  ];
}

/**
 * A place on the wave's disc at time 0: evenly spread `turn`s at a distance `r` come out crowded in
 * the arms, as the motion keeps them. `lift` is how far above the disc.
 */
export function wavePoint(disc: DiscSpin, r: number, turn: number, lift: number): Vec3 {
  let angle = turn;
  if (disc.wave !== null) {
    const { wave } = disc;
    const crowd = wave.crowd * smoothstep(wave.from, wave.full, r);
    const arm = armAngle(wave, r);
    angle = arm + crowdPhase(wave.arms * (turn - arm), crowd) / wave.arms;
  }
  const [u, v] = discFrame(disc.axis);
  const [c, s] = [Math.cos(angle) * r, Math.sin(angle) * r];
  return [
    u[0] * c + v[0] * s + disc.axis[0] * lift,
    u[1] * c + v[1] * s + disc.axis[1] * lift,
    u[2] * c + v[2] * s + disc.axis[2] * lift,
  ];
}

/**
 * The angle a point of the disc, at `x`, `y`, `z` at time 0, has turned by at time `t`, `lead`
 * radians ahead of its rate. The shader does the same without a lead (brainSpin.ts).
 */
export function discAngle(
  disc: DiscSpin,
  x: number,
  y: number,
  z: number,
  t: number,
  lead = 0,
): number {
  const [ax, ay, az] = disc.axis;
  const along = ax * x + ay * y + az * z;
  const r = Math.hypot(x - along * ax, y - along * ay, z - along * az);
  const { wave } = disc;
  if (wave === null || (t === 0 && lead === 0)) return discRate(disc, r) * t;
  const crowd = wave.crowd * smoothstep(wave.from, wave.full, r);
  const size = Math.hypot(ax, ay) || 1;
  const [ux, uy] = [ay / size, -ax / size];
  const across = -az * uy * x + az * ux * y + (ax * uy - ay * ux) * z;
  const start = wave.arms * (Math.atan2(across, ux * x + uy * y) - armAngle(wave, r));
  const gained = (discRate(disc, r) - wave.pattern) * t + lead;
  const even = crowdPhase(start, -crowd) + wave.arms * gained;
  return wave.pattern * t + (crowdPhase(even, crowd) - start) / wave.arms;
}

/**
 * How bright gas at `x`, `y`, `z` shines at time 0: it lights up in an arm and dims between them, as
 * in the shader (brainShaders.ts GAS_VS).
 */
export function armLight(disc: DiscSpin, x: number, y: number, z: number): number {
  const { axis, wave } = disc;
  if (wave === null) return 1;
  const [u, v] = discFrame(axis);
  const angle = Math.atan2(v[0] * x + v[1] * y + v[2] * z, u[0] * x + u[1] * y + u[2] * z);
  const phase = wave.arms * (angle - armAngle(wave, axisDistance(axis, [x, y, z])));
  return 0.12 + 1.76 * smoothstep(0, 1, 0.5 + 0.5 * Math.cos(phase));
}

/**
 * The motion of a new layout of the same shape at time `t`, in which every neuron that was there
 * before (`before` gives its old index, or -1) goes on from the angle it had reached. Without it a
 * new file, which moves the others a hair in or out, would change their speed for all the time
 * that has passed and throw them round the disc.
 */
export function rideOn(
  next: ShapeMotion,
  last: ShapeMotion,
  before: (index: number) => number,
  t: number,
): ShapeMotion {
  const lead = Float32Array.from(next.lead);
  for (let index = 0; index < lead.length; index += 1) {
    const old = before(index);
    if (next.rides[index] !== 1 || last.rides[old] !== 1) continue;
    lead[index] = (last.lead[old] ?? 0) + ((last.rate[old] ?? 0) - (next.rate[index] ?? 0)) * t;
  }
  return { ...next, lead };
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

/** Neuron `index` turns with `disc` like the dust round it. */
export function turnWithDisc(
  motion: ShapeMotion,
  index: number,
  disc: DiscSpin,
  point: Vec3,
): void {
  const r = axisDistance(disc.axis, point);
  circleMiddle(motion, index, disc.axis, discRate(disc, r));
  if (disc.wave !== null && index < motion.rides.length) motion.rides[index] = 1;
}

/** The same disc, `scale` times as big. */
export function scaleDisc(disc: DiscSpin, scale: number): DiscSpin {
  const { wave } = disc;
  return {
    ...disc,
    coreIn: disc.coreIn * scale,
    coreOut: disc.coreOut * scale,
    wave:
      wave === null
        ? null
        : {
            ...wave,
            core: wave.core * scale,
            from: wave.from * scale,
            full: wave.full * scale,
          },
  };
}

/** The layout was scaled about the middle by `scale`: the disc's distances scale with it. */
export function scaleMotion(motion: ShapeMotion, scale: number): void {
  if (motion.drift !== undefined) motion.drift *= scale;
  if (motion.disc !== null) motion.disc = scaleDisc(motion.disc, scale);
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
  const drift = t === 0 ? 0 : (motion.drift ?? 0);
  for (let index = 0; index < count; index += 1) {
    const at = index * 3;
    const rate = motion.rate[index] ?? 0;
    const pivot = motion.pivot[index] ?? -1;
    const spin = motion.spin[index] ?? 0;
    const x = rest[at] ?? 0;
    const y = rest[at + 1] ?? 0;
    const z = rest[at + 2] ?? 0;
    const angle =
      motion.disc !== null && motion.rides[index] === 1
        ? discAngle(motion.disc, x, y, z, t, motion.lead[index])
        : rate * t;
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
 * turns it (brainSpin.ts): for the glide between two shapes, while the shader's spin is off.
 */
export function spinDust(dust: Float32Array, disc: DiscSpin | null, t: number): Float32Array {
  const out = Float32Array.from(dust);
  if (disc === null || t === 0) return out;
  const [ax, ay, az] = disc.axis;
  for (let at = 0; at + 3 < dust.length; at += 4) {
    const x = dust[at] ?? 0;
    const y = dust[at + 1] ?? 0;
    const z = dust[at + 2] ?? 0;
    const angle = discAngle(disc, x, y, z, t);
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
