// Draws the second brain with WebGL2, without a 3D library (ADR 0040): soft glowing points for the
// neurons, a faint dust of points that gives the brain its shape, thin arcs for the synapses and
// short trails for the impulses. Dark themes add the light up (additive glow), light themes lay
// it down like ink (premultiplied alpha). Depth fades into the background and blurs a little
// away from the brain's middle, like a shallow depth of field. Everything that decides what to
// draw lives in the pure modules (brain.ts, brainLayout.ts, brainPulse.ts); this file only turns
// it into buffers and draw calls.

import type { BrainGraph } from "./brain";
import { rampColor } from "./brainDesigns";
import { bendOf, CURVE_SEGMENTS, curvePoint, positionOf, type Vec3 } from "./brainLayout";
import type { PulseState, Wiring } from "./brainPulse";
import type { BendRule } from "./brainShapes";

/** Colors as 0..1 RGB. */
export type Rgb = readonly [number, number, number];

export interface BrainPalette {
  /**
   * The brain glows like light on a dark ground (additive); otherwise it is laid down like ink on
   * a light one. The theme decides for the standard design, the design itself for the others.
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
  /** How strongly the soft halo round each point shows. */
  halo: number;
  /**
   * Colors the neurons by age instead of kind (the thermal design): the ramp from cold to hot and
   * each neuron's level from 0 to 1 (brainDesigns.ts `heatLevels`); `null` for kind colors.
   */
  heat: { ramp: readonly Rgb[]; levels: Float32Array } | null;
}

/** The dust's own movement (the swarm): a slow drift, and the places it keeps away from. */
export interface DustMotion {
  /** How far a speck drifts, in brain units; 0 holds it still. */
  drift: number;
  /** Up to `MAX_AVOID` places the dust makes room round, within `radius`. */
  avoid: readonly Vec3[];
  radius: number;
}

/** Places the dust keeps away from at most (the shader's array). */
export const MAX_AVOID = 8;

/** One sprite drawn per frame beside the neurons: a core, a sub-agent or an impulse. */
export interface Sprite {
  position: Vec3;
  size: number;
  color: Rgb;
  glow: number;
}

/** What a shape adds to the picture: its dust (x, y, z, size per speck) and how synapses arc. */
export interface ShapeLook {
  dust: Float32Array;
  bend: BendRule;
}

export interface Camera {
  yaw: number;
  pitch: number;
  distance: number;
  /** Where the camera's middle is shifted to (brainCamera.ts `panCamera`); the brain's middle when left out. */
  pan?: Vec3;
  /** The depth that stays sharp; the brain's middle (`distance`) when left out. */
  focus?: number;
}

/** Vertical field of view. */
export const FOV = (38 * Math.PI) / 180;
/** Floats per point vertex: position 3, size 1, color 3, glow 1, dim 1, tint 3. */
const POINT_FLOATS = 12;
/** Floats per line vertex: position 3, color 3, alpha 1. */
const LINE_FLOATS = 7;
/** Points of the dust that shapes the brain. */
const DUST = 2200;
/** The dust stays behind the neurons: it shapes the brain, it is not the content. */
const DUST_DIM = 0.4;
/** In a light theme the dust is a faint hatching behind the drawing. */
const DUST_DIM_INK = 0.55;
/** The dust's points are smaller in ink: fine dots, not specks. */
const DUST_SCALE_INK = 0.65;

const POINT_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in float aSize;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aGlow;
layout(location = 4) in float aDim;
layout(location = 5) in vec3 aTint;
uniform mat4 uMvp;
uniform float uScale;
uniform float uTime;
uniform float uFocus;
uniform float uNear;
uniform float uFar;
uniform float uDimAll;
uniform float uBreath;
// 1 in a light theme: the brain is drawn like ink, so a glow deepens a color instead of lighting it.
uniform float uInk;
// The swarm's dust: a slow drift (0 holds still) and the places it makes room round.
uniform float uDrift;
uniform int uAvoidCount;
uniform vec3 uAvoid[${String(MAX_AVOID)}];
uniform float uAvoidRadius;
out vec3 vColor;
out float vAlpha;
out float vSoft;
void main() {
  float seed = fract(sin(dot(aPos, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  vec3 p = aPos;
  if (uDrift > 0.0) {
    // Waves that run through the flock: neighbors move alike, so it flows instead of jittering.
    p += uDrift * vec3(
      sin(uTime * 0.9 + aPos.z * 6.0 + seed * 1.5),
      0.6 * sin(uTime * 0.7 + aPos.x * 5.0 + seed * 2.0),
      cos(uTime * 0.8 + aPos.x * 4.0 + aPos.y * 6.0));
  }
  for (int i = 0; i < ${String(MAX_AVOID)}; i++) {
    if (i >= uAvoidCount) break;
    vec3 d = p - uAvoid[i];
    float dist = length(d);
    if (dist < uAvoidRadius && dist > 0.0001) {
      p = uAvoid[i] + d / dist * (dist + (uAvoidRadius - dist) * 0.8);
    }
  }
  vec4 clip = uMvp * vec4(p, 1.0);
  gl_Position = clip;
  float depth = clip.w;
  float twinkle = 1.0 - uBreath * (0.22 + 0.22 * sin(uTime * (0.45 + seed * 0.9) + seed * 6.2831));
  // Ink keeps its edge: in a light theme far points blur and grow far less, so they read as
  // fine dots of a drawing, not as grey blots.
  float blur = clamp(abs(depth - uFocus) * 0.85, 0.0, 1.0) * mix(1.0, 0.3, uInk);
  float glow = clamp(aGlow, 0.0, 1.0);
  float size = aSize * (1.0 + glow * mix(1.5, 0.6, uInk)) * (1.0 + blur * mix(0.8, 0.25, uInk));
  gl_PointSize = max(2.0, size * uScale / depth);
  float fog = clamp((uFar - depth) / (uFar - uNear), 0.12, 1.0);
  float dim = max(aDim, uDimAll);
  vAlpha = fog * mix(twinkle, 1.0, glow) * mix(1.0, 0.12, dim) * (1.0 + uInk * 0.35);
  vSoft = blur;
  vColor = mix(aColor, aTint, glow) * mix(1.0 + glow * 0.9, 1.0 - glow * 0.15, uInk);
}`;

const POINT_FS = `#version 300 es
precision mediump float;
in vec3 vColor;
in float vAlpha;
in float vSoft;
uniform float uHalo;
out vec4 outColor;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float core = 1.0 - smoothstep(mix(0.05, 0.02, vSoft), mix(0.2, 0.42, vSoft), r2);
  float halo = exp(-r2 * mix(6.5, 3.5, vSoft)) * uHalo;
  float a = clamp((core * mix(1.0, 0.45, vSoft) + halo) * vAlpha, 0.0, 1.0);
  outColor = vec4(vColor * a, a);
}`;

const LINE_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aColor;
layout(location = 2) in float aAlpha;
uniform mat4 uMvp;
uniform float uNear;
uniform float uFar;
uniform float uLineAlpha;
out vec4 vColor;
void main() {
  vec4 clip = uMvp * vec4(aPos, 1.0);
  gl_Position = clip;
  float fog = clamp((uFar - clip.w) / (uFar - uNear), 0.08, 1.0);
  float a = aAlpha * fog * uLineAlpha;
  vColor = vec4(aColor * a, a);
}`;

const LINE_FS = `#version 300 es
precision mediump float;
in vec4 vColor;
out vec4 outColor;
void main() {
  outColor = vColor;
}`;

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

function program(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, vs);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fs);
  const linked = gl.createProgram();
  if (vertex === null || fragment === null) return null;
  gl.attachShader(linked, vertex);
  gl.attachShader(linked, fragment);
  gl.linkProgram(linked);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  return gl.getProgramParameter(linked, gl.LINK_STATUS) === true ? linked : null;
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

/** Sprite sizes in brain units, including the halo. */
const SIZES = { file: 0.055, note: 0.08, dir: 0.05, root: 0.085, dust: 0.022 } as const;

interface Buffers {
  neuronStatic: WebGLBuffer;
  neuronDynamic: WebGLBuffer;
  neuronVao: WebGLVertexArrayObject;
  dust: WebGLBuffer;
  dustVao: WebGLVertexArrayObject;
  sprites: WebGLBuffer;
  spriteVao: WebGLVertexArrayObject;
  lines: WebGLBuffer;
  lineVao: WebGLVertexArrayObject;
  thoughts: WebGLBuffer;
  thoughtVao: WebGLVertexArrayObject;
  focus: WebGLBuffer;
  focusVao: WebGLVertexArrayObject;
}

/** The scene on one canvas. `null` from `create` when WebGL2 is not there. */
export class BrainScene {
  private readonly gl: WebGL2RenderingContext;
  private readonly points: WebGLProgram;
  private readonly linesProgram: WebGLProgram;
  private readonly buffers: Buffers;
  private neuronCount = 0;
  private dustCount = 0;
  private lineVertices = 0;
  private thoughtVertices = 0;
  private focusVertices = 0;
  private spriteCount = 0;
  private dynamic: Float32Array = new Float32Array(0);
  private palette: BrainPalette | null = null;
  private graph: BrainGraph | null = null;
  private positions: Float32Array = new Float32Array(0);
  private bend: BendRule = bendOf;
  private dustMotion: DustMotion = { drift: 0, avoid: [], radius: 0 };
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  /** The last frame's projection, for picking. */
  mvp: Float32Array = new Float32Array(16);

  static create(canvas: HTMLCanvasElement): BrainScene | null {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: "low-power",
      preserveDrawingBuffer: false,
    });
    if (gl === null) return null;
    const points = program(gl, POINT_VS, POINT_FS);
    const lines = program(gl, LINE_VS, LINE_FS);
    if (points === null || lines === null) return null;
    return new BrainScene(gl, points, lines);
  }

  private constructor(gl: WebGL2RenderingContext, points: WebGLProgram, lines: WebGLProgram) {
    this.gl = gl;
    this.points = points;
    this.linesProgram = lines;
    const pointVao = (buffer: WebGLBuffer): WebGLVertexArrayObject => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const stride = POINT_FLOATS * 4;
      const parts: [number, number, number][] = [
        [0, 3, 0],
        [1, 1, 3],
        [2, 3, 4],
        [3, 1, 7],
        [4, 1, 8],
        [5, 3, 9],
      ];
      for (const [location, size, offset] of parts) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset * 4);
      }
      gl.bindVertexArray(null);
      return vao;
    };
    const lineVao = (buffer: WebGLBuffer): WebGLVertexArrayObject => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const stride = LINE_FLOATS * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 24);
      gl.bindVertexArray(null);
      return vao;
    };
    // Neurons: position, size and color stay; glow, dim and tint change each frame.
    const neuronStatic = gl.createBuffer();
    const neuronDynamic = gl.createBuffer();
    const neuronVao = gl.createVertexArray();
    gl.bindVertexArray(neuronVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, neuronStatic);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 28, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 28, 16);
    gl.bindBuffer(gl.ARRAY_BUFFER, neuronDynamic);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 20, 4);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 3, gl.FLOAT, false, 20, 8);
    gl.bindVertexArray(null);
    const dust = gl.createBuffer();
    const sprites = gl.createBuffer();
    const lineBuffer = gl.createBuffer();
    const thoughts = gl.createBuffer();
    const focus = gl.createBuffer();
    this.buffers = {
      neuronStatic,
      neuronDynamic,
      neuronVao,
      dust,
      dustVao: pointVao(dust),
      sprites,
      spriteVao: pointVao(sprites),
      lines: lineBuffer,
      lineVao: lineVao(lineBuffer),
      thoughts,
      thoughtVao: lineVao(thoughts),
      focus,
      focusVao: lineVao(focus),
    };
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
    const statics = new Float32Array(count * 7);
    const heat = palette.heat;
    for (const [index, neuron] of graph.neurons.entries()) {
      const color =
        index === 0
          ? palette.root
          : heat === null
            ? palette[neuron.kind]
            : rampColor(heat.ramp, heat.levels[index] ?? 0);
      const size = index === 0 ? SIZES.root : SIZES[neuron.kind];
      statics.set([...positionOf(positions, index), size, ...color], index * 7);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.neuronStatic);
    gl.bufferData(gl.ARRAY_BUFFER, statics, gl.STATIC_DRAW);
    this.dynamic = new Float32Array(count * 5);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.neuronDynamic);
    gl.bufferData(gl.ARRAY_BUFFER, this.dynamic, gl.DYNAMIC_DRAW);

    // The dust: points in the shape's silhouette (on the cortex of both halves and the cerebellum
    // for the brain), the same for every project, so even a small project reads as its shape.
    const specks = Math.min(DUST, Math.floor(look.dust.length / 4));
    this.dustCount = specks;
    const dust = new Float32Array(specks * POINT_FLOATS);
    for (let index = 0; index < specks; index += 1) {
      dust.set(
        [
          look.dust[index * 4] ?? 0,
          look.dust[index * 4 + 1] ?? 0,
          look.dust[index * 4 + 2] ?? 0,
          SIZES.dust * (look.dust[index * 4 + 3] ?? 1) * (palette.dark ? 1 : DUST_SCALE_INK),
          ...palette.dust,
          0,
          0,
          ...palette.dust,
        ],
        index * POINT_FLOATS,
      );
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.dust);
    gl.bufferData(gl.ARRAY_BUFFER, dust, gl.STATIC_DRAW);

    // The synapses as arcs.
    const lines = new Float32Array(graph.synapses.length * CURVE_SEGMENTS * 2 * LINE_FLOATS);
    let at = 0;
    for (const synapse of graph.synapses) {
      const a = positionOf(positions, synapse.from);
      const b = positionOf(positions, synapse.to);
      const color = palette[synapse.kind];
      // Quiet threads: in the dark theme the lines add up where they cross, so they stay faint
      // and leave the glow to the neurons and the impulses.
      const alpha =
        synapse.kind === "tree"
          ? palette.dark
            ? 0.09
            : 0.16
          : synapse.kind === "link"
            ? Math.min(0.4, 0.22 + synapse.weight * 0.04)
            : Math.min(0.32, 0.14 + synapse.weight * 0.03);
      at = writeCurve(lines, at, a, b, this.bend(synapse.kind, distance(a, b)), color, alpha);
    }
    this.lineVertices = at / LINE_FLOATS;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.lines);
    gl.bufferData(gl.ARRAY_BUFFER, lines, gl.STATIC_DRAW);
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
    const data = new Float32Array(synapses.length * CURVE_SEGMENTS * 2 * LINE_FLOATS);
    let at = 0;
    for (const index of synapses) {
      const synapse = graph.synapses[index];
      if (synapse === undefined) continue;
      const a = positionOf(this.positions, synapse.from);
      const b = positionOf(this.positions, synapse.to);
      const color = synapse.kind === "tree" ? palette.file : palette[synapse.kind];
      at = writeCurve(data, at, a, b, this.bend(synapse.kind, distance(a, b)), color, 0.9);
    }
    this.focusVertices = at / LINE_FLOATS;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffers.focus);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, data, this.gl.DYNAMIC_DRAW);
  }

  /** The agents' thoughts: an arc from each core to each file it holds, in its state's color. */
  setThoughts(thoughts: readonly { from: Vec3; to: Vec3; color: Rgb }[]): void {
    const data = new Float32Array(thoughts.length * CURVE_SEGMENTS * 2 * LINE_FLOATS);
    let at = 0;
    for (const thought of thoughts) {
      at = writeCurve(
        data,
        at,
        thought.from,
        thought.to,
        this.bend("thought", 0),
        thought.color,
        0.55,
      );
    }
    this.thoughtVertices = at / LINE_FLOATS;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffers.thoughts);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, data, this.gl.DYNAMIC_DRAW);
  }

  /**
   * One frame. `state` for the impulses' glows and tints, `base` for the steady glows beneath them
   * (today's files, the search, the open card; the brighter of the two shows), `dim` per neuron
   * (search), `sprites` for cores, sub-agents and impulses, `time` in seconds for the twinkle;
   * `breath` 0 stills the twinkle.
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
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    if (palette.dark) gl.blendFunc(gl.ONE, gl.ONE);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const aspect = this.width / this.height;
    const near = Math.max(0.1, camera.distance - 1.4);
    const far = camera.distance + 1.4;
    const projection = perspective(FOV, aspect, 0.05, 20);
    this.mvp = multiply(projection, viewMatrix(camera));
    const scale = canvas.height / (2 * Math.tan(FOV / 2));

    // Lines first, so the points glow over them.
    gl.useProgram(this.linesProgram);
    const lineUniform = (name: string) => gl.getUniformLocation(this.linesProgram, name);
    gl.uniformMatrix4fv(lineUniform("uMvp"), false, this.mvp);
    gl.uniform1f(lineUniform("uNear"), near);
    gl.uniform1f(lineUniform("uFar"), far);
    gl.uniform1f(lineUniform("uLineAlpha"), searching ? 0.3 : 1);
    gl.bindVertexArray(this.buffers.lineVao);
    gl.drawArrays(gl.LINES, 0, this.lineVertices);
    gl.uniform1f(lineUniform("uLineAlpha"), 1);
    if (this.thoughtVertices > 0) {
      gl.bindVertexArray(this.buffers.thoughtVao);
      gl.drawArrays(gl.LINES, 0, this.thoughtVertices);
    }
    if (this.focusVertices > 0) {
      gl.bindVertexArray(this.buffers.focusVao);
      gl.drawArrays(gl.LINES, 0, this.focusVertices);
    }

    gl.useProgram(this.points);
    const pointUniform = (name: string) => gl.getUniformLocation(this.points, name);
    gl.uniformMatrix4fv(pointUniform("uMvp"), false, this.mvp);
    gl.uniform1f(pointUniform("uScale"), scale);
    gl.uniform1f(pointUniform("uTime"), time);
    gl.uniform1f(pointUniform("uFocus"), camera.focus ?? camera.distance);
    gl.uniform1f(pointUniform("uNear"), near);
    gl.uniform1f(pointUniform("uFar"), far);
    gl.uniform1f(pointUniform("uBreath"), breath);
    gl.uniform1f(pointUniform("uHalo"), palette.halo);
    gl.uniform1f(pointUniform("uInk"), palette.dark ? 0 : 1);

    gl.uniform1f(
      pointUniform("uDimAll"),
      searching ? 0.75 : palette.dark ? DUST_DIM : DUST_DIM_INK,
    );
    const motion = this.dustMotion;
    const avoid = motion.avoid.slice(0, MAX_AVOID);
    gl.uniform1f(pointUniform("uDrift"), motion.drift * breath);
    gl.uniform1i(pointUniform("uAvoidCount"), avoid.length);
    gl.uniform1f(pointUniform("uAvoidRadius"), motion.radius);
    if (avoid.length > 0) {
      gl.uniform3fv(
        pointUniform("uAvoid"),
        avoid.flatMap((point) => [...point]),
      );
    }
    gl.bindVertexArray(this.buffers.dustVao);
    gl.drawArrays(gl.POINTS, 0, this.dustCount);
    // The neurons and sprites keep their places: the controller moves the neurons itself.
    gl.uniform1f(pointUniform("uDrift"), 0);
    gl.uniform1i(pointUniform("uAvoidCount"), 0);

    gl.uniform1f(pointUniform("uDimAll"), 0);
    const dynamic = this.dynamic;
    for (let index = 0; index < this.neuronCount; index += 1) {
      const fired = state.activation[index] ?? 0;
      const steady = base?.glow[index] ?? 0;
      const own = steady > fired ? base?.tints[index] : state.tints[index];
      const tint = palette.tints[own ?? 0] ?? palette.file;
      dynamic[index * 5] = Math.max(fired, steady);
      dynamic[index * 5 + 1] = dim === null ? 0 : (dim[index] ?? 0);
      dynamic[index * 5 + 2] = tint[0];
      dynamic[index * 5 + 3] = tint[1];
      dynamic[index * 5 + 4] = tint[2];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.neuronDynamic);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynamic);
    gl.bindVertexArray(this.buffers.neuronVao);
    gl.drawArrays(gl.POINTS, 0, this.neuronCount);

    if (sprites.length > 0) {
      const data = new Float32Array(sprites.length * POINT_FLOATS);
      for (const [index, sprite] of sprites.entries()) {
        data.set(
          [...sprite.position, sprite.size, ...sprite.color, sprite.glow, 0, ...sprite.color],
          index * POINT_FLOATS,
        );
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.sprites);
      if (sprites.length > this.spriteCount) {
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        this.spriteCount = sprites.length;
      } else {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
      }
      gl.bindVertexArray(this.buffers.spriteVao);
      gl.drawArrays(gl.POINTS, 0, sprites.length);
    }
    gl.bindVertexArray(null);
  }

  /** The canvas size in CSS pixels, for picking with `project`. */
  size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  dispose(): void {
    const gl = this.gl;
    for (const buffer of [
      this.buffers.neuronStatic,
      this.buffers.neuronDynamic,
      this.buffers.dust,
      this.buffers.sprites,
      this.buffers.lines,
      this.buffers.thoughts,
      this.buffers.focus,
    ]) {
      gl.deleteBuffer(buffer);
    }
    for (const vao of [
      this.buffers.neuronVao,
      this.buffers.dustVao,
      this.buffers.spriteVao,
      this.buffers.lineVao,
      this.buffers.thoughtVao,
      this.buffers.focusVao,
    ]) {
      gl.deleteVertexArray(vao);
    }
    gl.deleteProgram(this.points);
    gl.deleteProgram(this.linesProgram);
    this.pixelRatio = 1;
  }
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Writes one arc as line segments; returns the next free float. */
function writeCurve(
  out: Float32Array,
  start: number,
  a: Vec3,
  b: Vec3,
  bend: number,
  color: Rgb,
  alpha: number,
): number {
  let at = start;
  let previous = a;
  for (let segment = 1; segment <= CURVE_SEGMENTS; segment += 1) {
    const next = curvePoint(a, b, bend, segment / CURVE_SEGMENTS);
    // The ends fade a little, so a synapse seems to grow out of its neurons.
    const fadeA = segment === 1 ? 0.55 : 1;
    const fadeB = segment === CURVE_SEGMENTS ? 0.55 : 1;
    out.set([...previous, ...color, alpha * fadeA], at);
    out.set([...next, ...color, alpha * fadeB], at + LINE_FLOATS);
    at += LINE_FLOATS * 2;
    previous = next;
  }
  return at;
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
