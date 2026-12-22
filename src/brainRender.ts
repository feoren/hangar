// Draws the second brain with WebGL2, without a 3D library (ADR 0040, "Drawing"): the shape's lit
// body, the neurons as shaded solids, the synapses as ribbons, soft halos round what is active and,
// for shapes without a body, a faint dust. Everything lies in one depth, so near things cover far
// ones; far ones fade into the ground. Everything that decides what to draw lives in the pure
// modules (brain.ts, brainLayout.ts, brainMesh.ts, brainPulse.ts); the shaders are in
// brainShaders.ts; this file only turns it into buffers and draw calls.

import type { BrainGraph } from "./brain";
import { rampColor } from "./brainDesigns";
import { bendOf, curvePoint, hashText, positionOf, seededRandom, type Vec3 } from "./brainLayout";
import {
  BODY_FLOATS,
  FLOCK_FLOATS,
  MATERIALS,
  partsOf,
  PUFF_FLOATS,
  type BrainBody,
  type Material,
  type PartTurn,
} from "./brainMesh";
import type { DiscSpin } from "./brainOrbits";
import type { PulseState, Wiring } from "./brainPulse";
import {
  BODY_FS,
  BODY_VS,
  CURVE_SEGMENTS,
  DUST_FS,
  DUST_VS,
  GAS_FS,
  GAS_VS,
  MAX_AVOID,
  NODE,
  NODE_FS,
  NODE_VS,
  PATTERNS,
  RIBBON_FS,
  RIBBON_VS,
} from "./brainShaders";
import type { BendRule } from "./brainShapes";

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
  /** How much the surface shines (0 matt, 1 lacquer). */
  gloss: number;
  /** Plain shading, pen strokes, a screen's lines, lines of equal height or a thermal camera. */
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
}

/** Vertical field of view. */
export const FOV = (38 * Math.PI) / 180;
/** How deep a shape lies before and behind the point the camera looks at, for the fog. */
const DEPTH_REACH = 1;
/** Floats per node that stay: position 3, size 1, color 3, kind 1; and that change: glow, dim, tint 3. */
const STATIC_FLOATS = 8;
const DYNAMIC_FLOATS = 5;
/** Floats per sprite: all of a node's. */
const SPRITE_FLOATS = STATIC_FLOATS + DYNAMIC_FLOATS;
/** Floats per ribbon: from 3, to 3, bend 1, color 3, opacity 1, width 1. */
const RIBBON_FLOATS = 12;

/** The nodes' diameters and the ribbons' widths in brain units, for a project of ordinary size. */
const SIZES = { file: 0.03, note: 0.038, dir: 0.036, root: 0.07 } as const;
const WIDTHS = {
  tree: 0.0035,
  link: 0.006,
  together: 0.005,
  focus: 0.008,
  thought: 0.008,
} as const;

/** How much smaller the nodes (and thinner the ribbons) of a big project are: room for all. */
export function crowdScale(count: number): number {
  return Math.min(1.15, Math.max(0.5, Math.sqrt(260 / Math.max(1, count))));
}

/** Column-major 4x4 matrices, just the two the camera needs. */
function perspective(fov: number, aspect: number, near: number, far: number): Float32Array {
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

function multiply(a: Float32Array, b: Float32Array): Float32Array {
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

/** How a part of a body stands at time `t` of the shape's motion (brainMesh.ts `PartTurn`). */
export function partMatrix(turn: PartTurn | null, t: number): Float32Array {
  const still = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  if (turn === null || t === 0) return still;
  const [x, y, z] = turn.pivot;
  const away = Float32Array.from(still);
  away.set([-x, -y, -z], 12);
  const back = Float32Array.from(still);
  back.set([x, y, z], 12);
  const own = multiply(back, multiply(rotation(turn.spinAxis, turn.spin * t), away));
  return multiply(rotation(turn.axis, turn.rate * t), own);
}

/** The turn about a unit axis, as `rotateInto` (brainOrbits.ts) turns the neurons. */
function rotation([x, y, z]: Vec3, angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = 1 - c;
  return new Float32Array([
    c + x * x * k,
    y * x * k + z * s,
    z * x * k - y * s,
    0,
    x * y * k - z * s,
    c + y * y * k,
    z * y * k + x * s,
    0,
    x * z * k + y * s,
    y * z * k - x * s,
    c + z * z * k,
    0,
    0,
    0,
    0,
    1,
  ]);
}

/** Side of the square of drawn noise the gas takes its cloud from. */
const NOISE_SIZE = 256;

/** Clouds in one channel that repeat at every edge: four octaves of smooth noise, 0 to 255. */
export function cloudNoise(size = NOISE_SIZE): Uint8Array {
  const random = seededRandom(hashText("hangar-gas"));
  const sum = new Float32Array(size * size);
  for (const [octave, cells] of [5, 11, 23, 47].entries()) {
    const grid = Float32Array.from({ length: cells * cells }, () => random());
    const value = (x: number, y: number) => grid[(y % cells) * cells + (x % cells)] ?? 0;
    for (let row = 0; row < size; row += 1) {
      const y = (row / size) * cells;
      const iy = Math.floor(y);
      const fy = (y - iy) ** 2 * (3 - 2 * (y - iy));
      for (let column = 0; column < size; column += 1) {
        const x = (column / size) * cells;
        const ix = Math.floor(x);
        const fx = (x - ix) ** 2 * (3 - 2 * (x - ix));
        const top = value(ix, iy) * (1 - fx) + value(ix + 1, iy) * fx;
        const bottom = value(ix, iy + 1) * (1 - fx) + value(ix + 1, iy + 1) * fx;
        const at = row * size + column;
        sum[at] = (sum[at] ?? 0) + (top * (1 - fy) + bottom * fy) * 0.55 ** octave;
      }
    }
  }
  let least = Infinity;
  let most = -Infinity;
  for (const entry of sum) {
    least = Math.min(least, entry);
    most = Math.max(most, entry);
  }
  return Uint8Array.from(sum, (entry) => Math.round(((entry - least) / (most - least)) * 255));
}

/** A compiled program with its uniforms looked up once each. */
class Program {
  private readonly places = new Map<string, WebGLUniformLocation | null>();

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly handle: WebGLProgram,
  ) {}

  static create(gl: WebGL2RenderingContext, vs: string, fs: string): Program | null {
    const vertex = compile(gl, gl.VERTEX_SHADER, vs);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, fs);
    const linked = gl.createProgram();
    if (vertex === null || fragment === null) return null;
    gl.attachShader(linked, vertex);
    gl.attachShader(linked, fragment);
    gl.linkProgram(linked);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    return gl.getProgramParameter(linked, gl.LINK_STATUS) === true ? new Program(gl, linked) : null;
  }

  use(): void {
    this.gl.useProgram(this.handle);
  }

  at(name: string): WebGLUniformLocation | null {
    let place = this.places.get(name);
    if (place === undefined) {
      place = this.gl.getUniformLocation(this.handle, name);
      this.places.set(name, place);
    }
    return place;
  }

  float(name: string, value: number): void {
    this.gl.uniform1f(this.at(name), value);
  }

  color(name: string, [r, g, b]: Rgb): void {
    this.gl.uniform3f(this.at(name), r, g, b);
  }

  colorAnd(name: string, [r, g, b]: Rgb, strength: number): void {
    this.gl.uniform4f(this.at(name), r, g, b, strength);
  }

  dispose(): void {
    this.gl.deleteProgram(this.handle);
  }
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (shader === null) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/** A buffer's part in a vertex array: per attribute its location, size and offset in floats. */
interface Attributes {
  buffer: WebGLBuffer;
  stride: number;
  parts: readonly (readonly [location: number, size: number, offset: number])[];
}

function vertexArray(
  gl: WebGL2RenderingContext,
  buffers: readonly Attributes[],
  perInstance = false,
): WebGLVertexArrayObject {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  for (const { buffer, stride, parts } of buffers) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [location, size, offset] of parts) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride * 4, offset * 4);
      if (perInstance) gl.vertexAttribDivisor(location, 1);
    }
  }
  gl.bindVertexArray(null);
  return vao;
}

const STATIC_PARTS = [
  [0, 3, 0],
  [1, 1, 3],
  [2, 3, 4],
  [6, 1, 7],
] as const;
const DYNAMIC_PARTS = [
  [3, 1, 0],
  [4, 1, 1],
  [5, 3, 2],
] as const;

/** A set of ribbons on the GPU with the array they are written into; both only grow. */
class Ribbons {
  private readonly buffer: WebGLBuffer;
  private readonly vao: WebGLVertexArrayObject;
  private data = new Float32Array(0);
  private room = 0;
  private count = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.buffer = gl.createBuffer();
    const parts = [
      [0, 3, 0],
      [1, 3, 3],
      [2, 1, 6],
      [3, 3, 7],
      [4, 1, 10],
      [5, 1, 11],
    ] as const;
    this.vao = vertexArray(gl, [{ buffer: this.buffer, stride: RIBBON_FLOATS, parts }], true);
  }

  /** Starts a new set of at most `most` ribbons. */
  begin(most: number): void {
    this.count = 0;
    if (this.data.length < most * RIBBON_FLOATS) {
      this.data = new Float32Array(Math.max(most * RIBBON_FLOATS, this.data.length * 2));
    }
  }

  /** One ribbon, written number by number so a frame of moving neurons allocates nothing. */
  add(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    bend: number,
    color: Rgb,
    alpha: number,
    width: number,
  ): void {
    const out = this.data;
    const at = this.count * RIBBON_FLOATS;
    out[at] = ax;
    out[at + 1] = ay;
    out[at + 2] = az;
    out[at + 3] = bx;
    out[at + 4] = by;
    out[at + 5] = bz;
    out[at + 6] = bend;
    out[at + 7] = color[0];
    out[at + 8] = color[1];
    out[at + 9] = color[2];
    out[at + 10] = alpha;
    out[at + 11] = width;
    this.count += 1;
  }

  upload(): void {
    // Nothing to upload: in WebGL2 a length of 0 would mean the whole rest of the array.
    if (this.count === 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (this.room < this.data.length) {
      gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
      this.room = this.data.length;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.count * RIBBON_FLOATS);
    }
  }

  draw(): void {
    if (this.count === 0) return;
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (CURVE_SEGMENTS + 1) * 2, this.count);
  }

  dispose(): void {
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteVertexArray(this.vao);
  }
}

interface Programs {
  body: Program;
  gas: Program;
  nodes: Program;
  ribbons: Program;
  dust: Program;
}

/** What the draw calls of one frame share. */
interface Frame {
  view: Float32Array;
  /** Between these depths things fade into the ground. */
  near: number;
  far: number;
  /** Device pixels per brain unit at distance 1. */
  scale: number;
  time: number;
  breath: number;
}

/** The scene on one canvas. `null` from `create` when WebGL2 is not there. */
export class BrainScene {
  private readonly gl: WebGL2RenderingContext;
  private readonly programs: Programs;
  private readonly bodyVertices: WebGLBuffer;
  private readonly bodyIndices: WebGLBuffer;
  private readonly bodyVao: WebGLVertexArrayObject;
  /** The body's copies, one per neuron: the neurons' own places and their poses. */
  private readonly flockPoses: WebGLBuffer;
  private readonly flockVao: WebGLVertexArrayObject;
  private readonly gasBuffer: WebGLBuffer;
  private readonly gasVao: WebGLVertexArrayObject;
  private readonly noise: WebGLTexture;
  private gasCount = 0;
  /** The puffs that face the eye, in the order they are drawn in this frame. */
  private gasSorted: Float32Array | null = null;
  private readonly neuronStatic: WebGLBuffer;
  private readonly neuronDynamic: WebGLBuffer;
  private readonly neuronVao: WebGLVertexArrayObject;
  private readonly spriteBuffer: WebGLBuffer;
  private readonly spriteVao: WebGLVertexArrayObject;
  private readonly dustBuffer: WebGLBuffer;
  private readonly dustVao: WebGLVertexArrayObject;
  /** The graph's synapses, those of the neuron under the pointer, and the agents' thoughts. */
  private readonly synapses: Ribbons;
  private readonly focus: Ribbons;
  private readonly thoughts: Ribbons;
  private neuronCount = 0;
  private dustCount = 0;
  private body: BrainBody | null = null;
  private bodyOpacity = 0;
  private dynamic: Float32Array = new Float32Array(0);
  private spriteData: Float32Array = new Float32Array(0);
  private palette: BrainPalette | null = null;
  private graph: BrainGraph | null = null;
  private positions: Float32Array = new Float32Array(0);
  private bend: BendRule = bendOf;
  private dustMotion: DustMotion = { drift: 0, avoid: [], radius: 0, spin: null };
  private spinTime = 0;
  /** The neurons' fixed attributes, kept to move them without allocating. */
  private statics: Float32Array = new Float32Array(0);
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  /** The last frame's projection, for picking. */
  mvp: Float32Array = new Float32Array(16);

  static create(canvas: HTMLCanvasElement): BrainScene | null {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      depth: true,
      premultipliedAlpha: true,
      powerPreference: "low-power",
      preserveDrawingBuffer: false,
    });
    if (gl === null) return null;
    const body = Program.create(gl, BODY_VS, BODY_FS);
    const gas = Program.create(gl, GAS_VS, GAS_FS);
    const nodes = Program.create(gl, NODE_VS, NODE_FS);
    const ribbons = Program.create(gl, RIBBON_VS, RIBBON_FS);
    const dust = Program.create(gl, DUST_VS, DUST_FS);
    if (body === null || gas === null) return null;
    if (nodes === null || ribbons === null || dust === null) return null;
    return new BrainScene(gl, { body, gas, nodes, ribbons, dust });
  }

  private constructor(gl: WebGL2RenderingContext, programs: Programs) {
    this.gl = gl;
    this.programs = programs;
    this.bodyVertices = gl.createBuffer();
    this.bodyIndices = gl.createBuffer();
    const mesh: Attributes = {
      buffer: this.bodyVertices,
      stride: BODY_FLOATS,
      parts: [
        [0, 3, 0],
        [1, 3, 3],
        [2, 1, 6],
        [3, 1, 7],
        [4, 1, 8],
      ],
    };
    this.bodyVao = vertexArray(gl, [mesh]);
    this.neuronStatic = gl.createBuffer();
    this.flockPoses = gl.createBuffer();
    this.flockVao = vertexArray(gl, [
      mesh,
      { buffer: this.neuronStatic, stride: STATIC_FLOATS, parts: [[5, 3, 0]] },
      { buffer: this.flockPoses, stride: FLOCK_FLOATS, parts: [[6, 4, 0]] },
    ]);
    for (const vao of [this.bodyVao, this.flockVao]) {
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bodyIndices);
    }
    // Still bound: the flock's arrays, whose places and poses go on once per copy.
    gl.vertexAttribDivisor(5, 1);
    gl.vertexAttribDivisor(6, 1);
    gl.bindVertexArray(null);
    this.gasBuffer = gl.createBuffer();
    const puff = [
      [0, 4, 0],
      [1, 3, 4],
      [2, 3, 7],
      [3, 1, 10],
    ] as const;
    this.gasVao = vertexArray(
      gl,
      [{ buffer: this.gasBuffer, stride: PUFF_FLOATS, parts: puff }],
      true,
    );
    this.noise = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      NOISE_SIZE,
      NOISE_SIZE,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      cloudNoise(),
    );
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    // Neurons: position, size, color and kind stay; glow, dim and tint change each frame.
    this.neuronDynamic = gl.createBuffer();
    this.neuronVao = vertexArray(gl, [
      { buffer: this.neuronStatic, stride: STATIC_FLOATS, parts: STATIC_PARTS },
      { buffer: this.neuronDynamic, stride: DYNAMIC_FLOATS, parts: DYNAMIC_PARTS },
    ]);
    this.spriteBuffer = gl.createBuffer();
    const after = DYNAMIC_PARTS.map(
      ([location, size, offset]) => [location, size, offset + STATIC_FLOATS] as const,
    );
    this.spriteVao = vertexArray(gl, [
      { buffer: this.spriteBuffer, stride: SPRITE_FLOATS, parts: [...STATIC_PARTS, ...after] },
    ]);
    this.dustBuffer = gl.createBuffer();
    this.dustVao = vertexArray(gl, [{ buffer: this.dustBuffer, stride: 4, parts: [[0, 4, 0]] }]);
    this.synapses = new Ribbons(gl);
    this.focus = new Ribbons(gl);
    this.thoughts = new Ribbons(gl);
  }

  /** Whether the context was lost (the GPU reset); the view then shows its quiet hint. */
  lost(): boolean {
    return this.gl.isContextLost();
  }

  resize(width: number, height: number, pixelRatio: number): void {
    const canvas = this.gl.canvas;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.pixelRatio = Math.min(2, Math.max(1, pixelRatio));
    canvas.width = Math.round(this.width * this.pixelRatio);
    canvas.height = Math.round(this.height * this.pixelRatio);
  }

  /**
   * The body behind the neurons and how much of it shows, 0 to 1 (it fades while the neurons glide
   * into another shape); `null` for a shape without one. The same body is uploaded only once.
   */
  setBody(body: BrainBody | null, opacity: number): void {
    const gl = this.gl;
    const ties = this.ties() + 2 * this.links();
    this.bodyOpacity = opacity;
    if (body !== this.body) {
      this.body = body;
      const gas = body?.gas;
      this.gasCount = (gas?.length ?? 0) / PUFF_FLOATS;
      const flat = gas?.some((value, at) => at % PUFF_FLOATS === 8 && value !== 0) ?? false;
      this.gasSorted = gas === undefined || flat ? null : new Float32Array(gas.length);
      if (gas !== undefined && !gl.isContextLost()) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.gasBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, gas, gl.DYNAMIC_DRAW);
      }
      if (body !== null && !gl.isContextLost()) {
        gl.bindVertexArray(this.bodyVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.bodyVertices);
        gl.bufferData(gl.ARRAY_BUFFER, body.vertices, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bodyIndices);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, body.indices, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        if (body.flock !== undefined) {
          gl.bindBuffer(gl.ARRAY_BUFFER, this.flockPoses);
          gl.bufferData(gl.ARRAY_BUFFER, body.flock, gl.STATIC_DRAW);
        }
      }
    }
    if (this.ties() + 2 * this.links() !== ties) this.writeSynapses();
  }

  /** How strongly the folders' own synapses show beside the body as it is drawn now. */
  private ties(): number {
    return this.body === null ? 1 : 1 + (this.body.ties - 1) * this.bodyOpacity;
  }

  /** How strongly the links and shared commits show beside it. */
  private links(): number {
    return 1 + ((this.body?.links ?? 1) - 1) * this.bodyOpacity;
  }

  /**
   * The graph, its layout, the colors and the shape's look; builds the buffers that stay until
   * the next call. While the neurons glide into another shape the controller calls it each frame.
   */
  setGraph(
    graph: BrainGraph,
    positions: Float32Array,
    palette: BrainPalette,
    look: ShapeLook,
  ): void {
    const gl = this.gl;
    this.graph = graph;
    this.positions = positions;
    this.palette = palette;
    this.bend = look.bend;
    const count = graph.neurons.length;
    this.neuronCount = count;
    const statics = new Float32Array(count * STATIC_FLOATS);
    this.statics = statics;
    const heat = palette.heat;
    const crowd = crowdScale(count);
    for (const [index, neuron] of graph.neurons.entries()) {
      const kind = index === 0 ? "root" : neuron.kind;
      const color =
        index === 0 || heat === null
          ? palette[kind]
          : rampColor(heat.ramp, heat.levels[index] ?? 0);
      statics.set(
        [
          ...positionOf(positions, index),
          SIZES[kind] * crowd * (look.scales?.[index] ?? 1),
          ...color,
          NODE[kind],
        ],
        index * STATIC_FLOATS,
      );
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.neuronStatic);
    gl.bufferData(gl.ARRAY_BUFFER, statics, gl.DYNAMIC_DRAW);
    this.dynamic = new Float32Array(count * DYNAMIC_FLOATS);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.neuronDynamic);
    gl.bufferData(gl.ARRAY_BUFFER, this.dynamic, gl.DYNAMIC_DRAW);

    // The dust: points in the shape's silhouette, the same for every project, so even a small
    // project reads as its shape.
    this.dustCount = Math.floor(look.dust.length / 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dustBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, look.dust, gl.DYNAMIC_DRAW);
    this.writeSynapses();
  }

  /** Adds the ribbon of the graph's synapse `index` between the neurons as they stand now. */
  private addSynapse(to: Ribbons, index: number, color: Rgb, alpha: number, width: number): void {
    const synapse = this.graph?.synapses[index];
    if (synapse === undefined) return;
    const positions = this.positions;
    const a = synapse.from * 3;
    const b = synapse.to * 3;
    const ax = positions[a] ?? 0;
    const ay = positions[a + 1] ?? 0;
    const az = positions[a + 2] ?? 0;
    const bx = positions[b] ?? 0;
    const by = positions[b + 1] ?? 0;
    const bz = positions[b + 2] ?? 0;
    const bend = this.bend(synapse.kind, Math.hypot(ax - bx, ay - by, az - bz));
    to.add(ax, ay, az, bx, by, bz, bend, color, alpha, width);
  }

  /** The ribbons of every synapse: quiet, and quieter still in a big project. */
  private writeSynapses(): void {
    const graph = this.graph;
    const palette = this.palette;
    if (graph === null || palette === null || this.gl.isContextLost()) return;
    const crowd = crowdScale(graph.neurons.length);
    const ties = this.ties();
    const links = this.links();
    this.synapses.begin(graph.synapses.length);
    for (let index = 0; index < graph.synapses.length; index += 1) {
      const synapse = graph.synapses[index];
      if (synapse === undefined) continue;
      const tree = synapse.kind === "tree";
      if (tree && ties < 0.01) continue;
      const alpha = tree
        ? 0.34 * ties
        : synapse.kind === "link"
          ? Math.min(0.75, 0.46 + synapse.weight * 0.05) * links
          : Math.min(0.6, 0.32 + synapse.weight * 0.04) * links;
      this.addSynapse(
        this.synapses,
        index,
        palette[synapse.kind],
        alpha * Math.min(1, 0.35 + 0.65 * crowd),
        WIDTHS[synapse.kind] * crowd,
      );
    }
    this.synapses.upload();
  }

  /**
   * The neurons moved inside their shape (brainOrbits.ts): their nodes and the synapses follow, in
   * the buffers `setGraph` built, without allocating; `positions` stays the scene's.
   */
  moveNeurons(positions: Float32Array): void {
    const gl = this.gl;
    if (this.graph === null || gl.isContextLost()) return;
    this.positions = positions;
    const statics = this.statics;
    const count = Math.min(this.neuronCount, Math.floor(positions.length / 3));
    for (let index = 0; index < count; index += 1) {
      statics[index * STATIC_FLOATS] = positions[index * 3] ?? 0;
      statics[index * STATIC_FLOATS + 1] = positions[index * 3 + 1] ?? 0;
      statics[index * STATIC_FLOATS + 2] = positions[index * 3 + 2] ?? 0;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.neuronStatic);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, statics);
    this.writeSynapses();
  }

  /** The time of the shape's motion, which turns the dust with its disc (`DustMotion.spin`). */
  setSpinTime(time: number): void {
    this.spinTime = time;
  }

  /** The dust's own movement from the next frame on (the swarm); still for every other shape. */
  setDustMotion(motion: DustMotion): void {
    this.dustMotion = motion;
  }

  /** The synapses of the neuron under the pointer, drawn brighter; empty for none. */
  setFocus(synapses: readonly number[]): void {
    const graph = this.graph;
    const palette = this.palette;
    if (graph === null || palette === null) return;
    this.focus.begin(synapses.length);
    for (const index of synapses) {
      const kind = graph.synapses[index]?.kind;
      if (kind === undefined) continue;
      const color = kind === "tree" ? palette.file : palette[kind];
      this.addSynapse(this.focus, index, color, 0.95, WIDTHS.focus);
    }
    this.focus.upload();
  }

  /** The agents' thoughts: an arc from each core to each file it holds, in its state's color. */
  setThoughts(thoughts: readonly { from: Vec3; to: Vec3; color: Rgb }[]): void {
    this.thoughts.begin(thoughts.length);
    const bend = this.bend("thought", 0);
    for (const { from, to, color } of thoughts) {
      this.thoughts.add(...from, ...to, bend, color, 0.7, WIDTHS.thought);
    }
    this.thoughts.upload();
  }

  /**
   * One frame. `state` for the impulses' glows and tints, `base` for the steady glows beneath them
   * (today's files, the search, the open card; the brighter of the two shows), `dim` per neuron
   * (search), `sprites` for cores, sub-agents and impulses, `time` in seconds for the breath;
   * `breath` 0 stills it.
   */
  render(
    camera: Camera,
    state: PulseState,
    base: { glow: Float32Array; tints: Uint8Array } | null,
    dim: Float32Array | null,
    searching: boolean,
    sprites: readonly Sprite[],
    time: number,
    breath: number,
  ): void {
    const gl = this.gl;
    const palette = this.palette;
    if (palette === null || gl.isContextLost()) return;
    const canvas = gl.canvas;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const view = viewMatrix(camera);
    this.mvp = multiply(perspective(FOV, this.width / this.height, 0.05, 20), view);
    const frame: Frame = {
      view,
      near: Math.max(0.1, camera.distance - DEPTH_REACH),
      far: camera.distance + DEPTH_REACH,
      scale: canvas.height / (2 * Math.tan(FOV / 2)),
      time,
      breath,
    };
    this.writeDynamic(state, base, dim, palette);
    this.writeSprites(sprites);

    const body = this.bodyOpacity > 0 ? this.body : null;
    const solid = body?.solid === true;
    // While the search looks for something, the body steps back and hides no match.
    const opacity = this.bodyOpacity * (searching ? 0.3 : 1);
    if (body !== null && partsOf(body).some((part) => part.solid)) {
      this.drawBody(body, true, opacity, palette, frame);
      if (opacity < 0.99) gl.clear(gl.DEPTH_BUFFER_BIT);
    }
    this.drawDust(
      palette,
      frame,
      (searching ? 0.35 : 1) *
        (this.body === null ? 1 : 1 - this.bodyOpacity * (1 - (this.body.dust ?? 0))),
    );
    if (body?.gas !== undefined) {
      this.sortGas(body.gas, view);
      this.drawGas(false, opacity, camera.distance, palette, frame);
    }
    this.useRibbons(palette, frame, searching ? 0.25 : 1);
    this.synapses.draw();
    gl.depthMask(true);
    this.useNodes(palette, frame, 0, 1);
    gl.bindVertexArray(this.neuronVao);
    gl.drawArrays(gl.POINTS, 0, this.neuronCount);
    if (body !== null && this.gasSorted !== null) {
      this.drawGas(true, opacity, camera.distance, palette, frame);
      gl.depthMask(true);
    }
    if (body !== null && partsOf(body).some((part) => !part.solid)) {
      this.drawBody(body, false, opacity, palette, frame);
    }

    // Light shines through a body that is not solid, so its halos do not ask the depth.
    gl.depthMask(false);
    if (!solid) gl.disable(gl.DEPTH_TEST);
    this.useNodes(palette, frame, palette.halo, 1);
    gl.bindVertexArray(this.neuronVao);
    gl.drawArrays(gl.POINTS, 0, this.neuronCount);

    // What the agents hold and what the pointer is on stays in sight, whatever stands before it.
    gl.disable(gl.DEPTH_TEST);
    this.useRibbons(palette, frame, 1);
    this.thoughts.draw();
    this.focus.draw();
    if (sprites.length > 0) {
      const count = sprites.length;
      gl.bindVertexArray(this.spriteVao);
      this.useNodes(palette, frame, Math.max(0.35, palette.halo), 1);
      gl.drawArrays(gl.POINTS, 0, count);
      // An agent behind a house or inside the cortex still shows, fainter than one in front.
      this.useNodes(palette, frame, 0, body === null ? 1 : solid ? 0.35 : 0.8);
      gl.drawArrays(gl.POINTS, 0, count);
      if (body !== null) {
        gl.enable(gl.DEPTH_TEST);
        this.useNodes(palette, frame, 0, 1);
        gl.drawArrays(gl.POINTS, 0, count);
      }
    }
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }

  private writeDynamic(
    state: PulseState,
    base: { glow: Float32Array; tints: Uint8Array } | null,
    dim: Float32Array | null,
    palette: BrainPalette,
  ): void {
    const gl = this.gl;
    const dynamic = this.dynamic;
    for (let index = 0; index < this.neuronCount; index += 1) {
      const fired = state.activation[index] ?? 0;
      const steady = base?.glow[index] ?? 0;
      const own = steady > fired ? base?.tints[index] : state.tints[index];
      const tint = palette.tints[own ?? 0] ?? palette.file;
      const at = index * DYNAMIC_FLOATS;
      dynamic[at] = Math.max(fired, steady);
      dynamic[at + 1] = dim === null ? 0 : (dim[index] ?? 0);
      dynamic[at + 2] = tint[0];
      dynamic[at + 3] = tint[1];
      dynamic[at + 4] = tint[2];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.neuronDynamic);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynamic);
  }

  private writeSprites(sprites: readonly Sprite[]): void {
    if (sprites.length === 0) return;
    const gl = this.gl;
    const needed = sprites.length * SPRITE_FLOATS;
    const grown = this.spriteData.length < needed;
    if (grown) this.spriteData = new Float32Array(needed * 2);
    const data = this.spriteData;
    for (const [index, sprite] of sprites.entries()) {
      const at = index * SPRITE_FLOATS;
      const [r, g, b] = sprite.color;
      data[at] = sprite.position[0];
      data[at + 1] = sprite.position[1];
      data[at + 2] = sprite.position[2];
      data[at + 3] = sprite.size;
      data[at + 4] = r;
      data[at + 5] = g;
      data[at + 6] = b;
      data[at + 7] =
        sprite.kind === "core" ? NODE.core : sprite.kind === "spark" ? NODE.spark : NODE.file;
      data[at + 8] = sprite.glow;
      data[at + 9] = 0;
      data[at + 10] = r;
      data[at + 11] = g;
      data[at + 12] = b;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuffer);
    if (grown) gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    else gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, needed);
  }

  /** What every program needs of the frame. */
  private begin(program: Program, frame: Frame): void {
    program.use();
    this.gl.uniformMatrix4fv(program.at("uMvp"), false, this.mvp);
    program.float("uNear", frame.near);
    program.float("uFar", frame.far);
    program.float("uPixel", this.pixelRatio);
  }

  /** The puffs that face the eye, the far ones first. */
  private sortGas(gas: Float32Array, view: Float32Array): void {
    const sorted = this.gasSorted;
    if (sorted === null) return;
    const depth = (at: number) =>
      (view[2] ?? 0) * (gas[at] ?? 0) +
      (view[6] ?? 0) * (gas[at + 1] ?? 0) +
      (view[10] ?? 0) * (gas[at + 2] ?? 0);
    Array.from({ length: this.gasCount }, (_, index) => index * PUFF_FLOATS)
      .sort((a, b) => depth(a) - depth(b))
      .forEach((at, place) => {
        sorted.set(gas.subarray(at, at + PUFF_FLOATS), place * PUFF_FLOATS);
      });
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.gasBuffer);
    this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, sorted);
  }

  private drawGas(
    front: boolean,
    strength: number,
    middle: number,
    palette: BrainPalette,
    frame: Frame,
  ): void {
    const gl = this.gl;
    const program = this.programs.gas;
    this.begin(program, frame);
    gl.depthMask(false);
    gl.uniformMatrix4fv(program.at("uView"), false, frame.view);
    this.useMaterials(program, palette);
    this.useSpin(program);
    program.float("uMiddle", middle);
    program.float("uFront", front ? 1 : 0);
    program.float("uInk", palette.dark ? 0 : 1);
    program.color("uBase", palette.surface.base);
    program.float("uStrength", strength);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.uniform1i(program.at("uNoise"), 0);
    gl.bindVertexArray(this.gasVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.gasCount);
  }

  private useMaterials(program: Program, palette: BrainPalette): void {
    this.gl.uniform3fv(
      program.at("uMaterials"),
      MATERIALS.flatMap((material) => [...palette.surface.materials[material]]),
    );
  }

  /** The disc the dust and the gas turn with, at the motion's time. */
  private useSpin(program: Program): void {
    const gl = this.gl;
    const spin = this.dustMotion.spin;
    program.float("uSpinOn", spin === null ? 0 : 1);
    if (spin === null) return;
    program.color("uSpinAxis", spin.axis);
    gl.uniform4f(program.at("uSpinRates"), spin.inner, spin.outer, spin.sway, spin.swayRate);
    gl.uniform3f(program.at("uSpinBand"), spin.coreIn, spin.coreOut, spin.reach);
    program.float("uSpinTime", this.spinTime);
  }

  /** The solid parts of the body, or its veils. */
  private drawBody(
    body: BrainBody,
    solid: boolean,
    opacity: number,
    palette: BrainPalette,
    frame: Frame,
  ): void {
    const gl = this.gl;
    const program = this.programs.body;
    const { surface } = palette;
    this.begin(program, frame);
    gl.uniformMatrix4fv(program.at("uView"), false, frame.view);
    this.useMaterials(program, palette);
    program.float("uInk", palette.dark ? 0 : 1);
    program.color("uBase", surface.base);
    program.colorAnd("uRim", surface.rim, surface.rimStrength);
    program.colorAnd("uSeam", surface.seam, surface.seamStrength);
    program.float("uGloss", surface.gloss);
    program.float("uOpacity", opacity);
    program.float("uSolid", solid ? 1 : 0);
    program.float("uTime", frame.time);
    const copies = body.flock === undefined ? 0 : this.neuronCount;
    program.float("uFlock", copies > 0 ? 1 : 0);
    gl.uniform1i(program.at("uPattern"), PATTERNS[surface.pattern]);
    program.color("uCold", surface.materials.ground);
    program.color("uHot", surface.materials.light);
    gl.bindVertexArray(copies > 0 ? this.flockVao : this.bodyVao);
    gl.depthMask(true);
    const parts = partsOf(body).filter((part) => part.solid === solid);
    const draw = () => {
      for (const part of parts) {
        gl.uniformMatrix4fv(program.at("uModel"), false, partMatrix(part.turn, this.spinTime));
        // The index buffer holds 4 bytes per index.
        const at = part.first * 4;
        if (copies > 0) {
          gl.drawElementsInstanced(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, at, copies);
        } else {
          gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, at);
        }
      }
    };
    if (!solid || opacity < 0.99) {
      // See-through: first only the depth, then the nearest surface once, so no far fold shows
      // through a near one and the opacity is the same everywhere.
      gl.colorMask(false, false, false, false);
      draw();
      gl.colorMask(true, true, true, true);
    }
    draw();
  }

  private useNodes(palette: BrainPalette, frame: Frame, halo: number, strength: number): void {
    const program = this.programs.nodes;
    this.begin(program, frame);
    program.float("uScale", frame.scale);
    program.float("uTime", frame.time);
    program.float("uBreath", frame.breath);
    program.float("uInk", palette.dark ? 0 : 1);
    program.color("uBase", palette.surface.base);
    program.float("uHalo", halo);
    program.float("uStrength", strength);
  }

  private useRibbons(palette: BrainPalette, frame: Frame, strength: number): void {
    const gl = this.gl;
    const program = this.programs.ribbons;
    this.begin(program, frame);
    gl.depthMask(false);
    gl.uniform2f(program.at("uView"), gl.canvas.width, gl.canvas.height);
    program.float("uScale", frame.scale);
    program.float("uStrength", strength);
    program.color("uBase", palette.surface.base);
  }

  private drawDust(palette: BrainPalette, frame: Frame, strength: number): void {
    if (strength <= 0) return;
    const gl = this.gl;
    const program = this.programs.dust;
    this.begin(program, frame);
    gl.depthMask(false);
    program.float("uScale", frame.scale);
    program.float("uTime", frame.time);
    program.color("uColor", palette.dust);
    program.float("uStrength", strength * (palette.dark ? 0.5 : 0.6));
    const motion = this.dustMotion;
    const avoid = motion.avoid.slice(0, MAX_AVOID);
    program.float("uDrift", motion.drift * frame.breath);
    this.useSpin(program);
    gl.uniform1i(program.at("uAvoidCount"), avoid.length);
    program.float("uAvoidRadius", motion.radius);
    if (avoid.length > 0) {
      gl.uniform3fv(
        program.at("uAvoid"),
        avoid.flatMap((point) => [...point]),
      );
    }
    gl.bindVertexArray(this.dustVao);
    gl.drawArrays(gl.POINTS, 0, this.dustCount);
  }

  /** The canvas size in CSS pixels, for picking with `project`. */
  size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  dispose(): void {
    const gl = this.gl;
    for (const buffer of [
      this.bodyVertices,
      this.bodyIndices,
      this.flockPoses,
      this.gasBuffer,
      this.neuronStatic,
      this.neuronDynamic,
      this.spriteBuffer,
      this.dustBuffer,
    ]) {
      gl.deleteBuffer(buffer);
    }
    gl.deleteTexture(this.noise);
    const arrays = [this.bodyVao, this.flockVao, this.gasVao];
    for (const vao of [...arrays, this.neuronVao, this.spriteVao, this.dustVao]) {
      gl.deleteVertexArray(vao);
    }
    for (const ribbons of [this.synapses, this.focus, this.thoughts]) ribbons.dispose();
    const { body, gas, nodes, ribbons, dust } = this.programs;
    for (const program of [body, gas, nodes, ribbons, dust]) program.dispose();
  }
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
