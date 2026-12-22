// What both drawings of the second brain (ADR 0040, "Two drawings") share on the stage: the colors,
// what a scene is asked to draw, the camera's matrices, and where a point or an impulse lands. The
// scenes themselves are brainRender.ts (bodies) and brainPointsRender.ts (points of light).

import type { BrainGraph } from "./brain";
import type { BendRule } from "./brainGlide";
import { curvePoint, positionOf, type Vec3 } from "./brainLayout";
import type { BrainBody, Material } from "./brainMesh";
import type { DiscSpin } from "./brainOrbits";
import type { PulseState, Wiring } from "./brainPulse";
import type { PATTERNS } from "./brainShaders";

/** Colors as 0..1 RGB. */
export type Rgb = readonly [number, number, number];

/** How the body, and the ground behind it, look. */
export interface BrainSurface {
  /** The plain color of the stage; what lies far away fades into it. */
  base: Rgb;
  /** The color of each material a body is made of (brainMesh.ts). */
  materials: Record<Material, Rgb>;
  /** The light round the body's edge, or its outline on paper, and how strong it is (0 to 1). */
  rim: Rgb;
  rimStrength: number;
  /** The color that gathers in folds and lines, and how strong it is (0 to 1). */
  seam: Rgb;
  seamStrength: number;
  /** How much of the material's color the glass between the lines carries (0 clear, 1 full). */
  fill: number;
  /** How strongly edges and the pattern's lines are drawn (0 to 1). */
  edge: number;
  /** What is drawn on the glass: nothing, strokes, rows, height lines, heat, a grid or dots. */
  pattern: keyof typeof PATTERNS;
}

export interface BrainPalette {
  /**
   * The brain is light on a dark ground; otherwise it is laid down like ink on a light one. The
   * theme decides for the standard design, the design itself for the others.
   */
  dark: boolean;
  file: Rgb;
  note: Rgb;
  dir: Rgb;
  root: Rgb;
  dust: Rgb;
  tree: Rgb;
  link: Rgb;
  together: Rgb;
  /** By tint index (brainPulse.ts TINTS): ambient, working, done, asks, idle, failed. */
  tints: readonly Rgb[];
  /** How strongly the soft halo round each active point shows; above 0.5 every point has a little. */
  halo: number;
  /**
   * Colors the neurons by age instead of kind (the thermal design): the ramp from cold to hot and
   * each neuron's level from 0 to 1 (brainDesigns.ts `heatLevels`); `null` for kind colors.
   */
  heat: { ramp: readonly Rgb[]; levels: Float32Array } | null;
  surface: BrainSurface;
}

/**
 * The dust's own movement: the swarm's slow drift and the places it keeps away from, or the turn
 * of a disc (a galaxy, the sun) at the shape's motion time (`setSpinTime`).
 */
export interface DustMotion {
  /** How far a speck drifts, in brain units; 0 holds it still. */
  drift: number;
  /** Up to `MAX_AVOID` places the dust makes room round, within `radius`. */
  avoid: readonly Vec3[];
  radius: number;
  /** The disc the dust turns with (brainOrbits.ts `discAngle`), or `null`. */
  spin: DiscSpin | null;
}

/** One sprite drawn per frame beside the neurons: a core, a sub-agent or an impulse. */
export interface Sprite {
  position: Vec3;
  /** Its diameter in brain units, without its halo. */
  size: number;
  color: Rgb;
  glow: number;
  kind: "core" | "satellite" | "spark";
}

/** What a shape adds to the picture: its dust (x, y, z, size per speck) and how synapses arc. */
export interface ShapeLook {
  dust: Float32Array;
  bend: BendRule;
  /** How much bigger or smaller than usual each neuron is drawn (stars of their own brightness). */
  scales?: Float32Array | undefined;
}

export interface Camera {
  yaw: number;
  pitch: number;
  distance: number;
  /** Where the camera's middle is shifted to (brainCamera.ts `panCamera`); the brain's middle when left out. */
  pan?: Vec3;
  /** The depth that stays sharp, for a drawing with a depth of field; the middle when left out. */
  focus?: number;
}

/** Vertical field of view. */
export const FOV = (38 * Math.PI) / 180;
/** What the loop (brainController.ts) asks of a scene on one canvas, whichever drawing it is. */
export interface BrainStage {
  /** The last frame's projection, for picking. */
  readonly mvp: Float32Array;
  /** The canvas size in CSS pixels, for picking with `project`. */
  size: () => { width: number; height: number };
  resize: (width: number, height: number, pixelRatio: number) => void;
  /** The shape's body and how much of it shows; a drawing without bodies draws none. */
  setBody: (body: BrainBody | null, opacity: number) => void;
  setGraph: (
    graph: BrainGraph,
    positions: Float32Array,
    palette: BrainPalette,
    look: ShapeLook,
  ) => void;
  moveNeurons: (positions: Float32Array) => void;
  setSpinTime: (time: number) => void;
  setDustMotion: (motion: DustMotion) => void;
  setFocus: (synapses: readonly number[]) => void;
  setThoughts: (thoughts: readonly { from: Vec3; to: Vec3; color: Rgb }[]) => void;
  render: (
    camera: Camera,
    state: PulseState,
    base: { glow: Float32Array; tints: Uint8Array } | null,
    dim: Float32Array | null,
    searching: boolean,
    sprites: readonly Sprite[],
    time: number,
    breath: number,
  ) => void;
  /** Frees every buffer, program and texture; the canvas keeps its context for the next scene. */
  dispose: () => void;
}

/** Column-major 4x4 matrices, just the two the camera needs. */
export function perspective(fov: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fov / 2);
  const range = 1 / (near - far);
  return new Float32Array([
    f / aspect,
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    0,
    0,
    (far + near) * range,
    -1,
    0,
    0,
    2 * far * near * range,
    0,
  ]);
}

export function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += (a[k * 4 + row] ?? 0) * (b[col * 4 + k] ?? 0);
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

/** The camera orbits the brain's middle: yaw turns around the vertical, pitch tilts. */
export function viewMatrix(camera: Camera): Float32Array {
  const cy = Math.cos(camera.yaw);
  const sy = Math.sin(camera.yaw);
  const cp = Math.cos(camera.pitch);
  const sp = Math.sin(camera.pitch);
  // The shifted middle moves to the origin first; its place in the view is the rotation of it.
  const [px, py, pz] = camera.pan ?? [0, 0, 0];
  const tx = -(cy * px + sy * pz);
  const ty = -(sp * sy * px + cp * py - sp * cy * pz);
  const tz = -(-cp * sy * px + sp * py + cp * cy * pz) - camera.distance;
  // Shift, rotation about y (yaw), then about x (pitch), then back by the distance.
  return new Float32Array([
    cy,
    sp * sy,
    -cp * sy,
    0,
    0,
    cp,
    sp,
    0,
    sy,
    -sp * cy,
    cp * cy,
    0,
    tx,
    ty,
    tz,
    1,
  ]);
}

/** Where a point lands on the canvas (CSS pixels) and how far it is; `null` behind the eye. */
export function project(
  mvp: Float32Array,
  point: Vec3,
  width: number,
  height: number,
): { x: number; y: number; w: number } | null {
  const [x, y, z] = point;
  const cx = (mvp[0] ?? 0) * x + (mvp[4] ?? 0) * y + (mvp[8] ?? 0) * z + (mvp[12] ?? 0);
  const cy = (mvp[1] ?? 0) * x + (mvp[5] ?? 0) * y + (mvp[9] ?? 0) * z + (mvp[13] ?? 0);
  const cw = (mvp[3] ?? 0) * x + (mvp[7] ?? 0) * y + (mvp[11] ?? 0) * z + (mvp[15] ?? 0);
  if (cw <= 0.01) return null;
  return { x: ((cx / cw + 1) / 2) * width, y: ((1 - cy / cw) / 2) * height, w: cw };
}

/** Where an impulse is now: along its synapse's arc. */
export function pulsePoint(
  positions: Float32Array,
  wiring: Wiring,
  bends: Float32Array,
  synapse: number,
  forward: boolean,
  t: number,
  extra: readonly Vec3[],
  firstExtra: number,
): Vec3 {
  const end = (neuron: number): Vec3 =>
    neuron >= firstExtra
      ? (extra[neuron - firstExtra] ?? [0, 0, 0])
      : positionOf(positions, neuron);
  const a = end(wiring.from[synapse] ?? 0);
  const b = end(wiring.to[synapse] ?? 0);
  return curvePoint(a, b, bends[synapse] ?? 0, forward ? t : 1 - t);
}
