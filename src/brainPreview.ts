// The still picture of a shape for the settings (ADR 0040, "Shapes"): its body, gas and neurons for
// a made up project, drawn by a small software painter, so the tiles look like the big view
// without a second WebGL context. Pure and deterministic; tested in brainPreview.test.ts.

import { sampleNeurons } from "./brainBodyParts";
import { turnFish } from "./brainBodySwarm";
import type { BrainDesign } from "./brainDesign";
import { designLook, hexRgb, standardSurface, surfaceOf } from "./brainDesigns";
import { homePitch, homeYaw } from "./brainFit";
import type { BrainLayout, Vec3 } from "./brainLayout";
import {
  BODY_FLOATS,
  FLOCK_FLOATS,
  MATERIALS,
  PUFF_FLOATS,
  PUFF_REACH,
  type BrainBody,
} from "./brainMesh";
import { armLight, type DiscSpin } from "./brainOrbits";
import { cloudNoise } from "./brainRender";
import type { BrainSurface, Rgb } from "./brainStage";
import { layoutShape } from "./brainShapes";
import type { BrainShape } from "./brainShape";

/** Each pixel is the mean of this many by this many painted ones: smooth edges. */
const FINE = 2;
/** Room at the picture's edge, as a share of it. */
const EDGE = 0.04;
/** A veil this thin is left out of the small picture (the glass of the sky's dome). */
const THIN = 0.5;
const NOISE = 128;
/** Corners painted in one step: a few milliseconds. */
const STEP = 12_000;
/** The edges are drawn on the fine picture, two pixels to one: a little lighter than in the view. */
const TILE_LINE = 0.85;
/** The gas leaves the brightest places to the neurons; its raster is too fine for a tile. */
const THIN_GAS = 0.6;
const [LAMP, SUN, LEAF] = [
  MATERIALS.indexOf("light"),
  MATERIALS.indexOf("sun"),
  MATERIALS.indexOf("leaf"),
];
/** Where the light comes from, seen by the eye: from above on the left. */
const LIGHT: Vec3 = [-0.4, 0.68, 0.61];

export interface PreviewColors {
  dark: boolean;
  /** One color per material, in the order of `MATERIALS`. */
  materials: readonly Rgb[];
  surface: BrainSurface;
  file: Rgb;
}

/** The colors of a design; the standard one has the theme's, close enough for a small picture. */
export function previewColors(design: BrainDesign, dark: boolean): PreviewColors {
  const look = designLook(design, dark);
  const surface =
    look === null
      ? standardSurface(dark, hexRgb(dark ? "#0f1115" : "#f4f6f9"))
      : surfaceOf(look.surface, hexRgb(look.base));
  return {
    dark: look?.glow ?? dark,
    materials: MATERIALS.map((material) => surface.materials[material]),
    surface,
    file: hexRgb(look?.file ?? (dark ? "#4f9cf0" : "#1767c2")),
  };
}

/** `a` toward `b` by `share`. */
function mix(a: Rgb, b: Rgb, share: number): Rgb {
  return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share];
}

function smooth(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/**
 * The body's glass where it faces the eye by `facing` and lies in a fold by `crease`: the shader's
 * (brainShaders.ts BODY_FS) without its patterns, which a tile is too small for.
 */
function glass(
  { dark, surface }: PreviewColors,
  own: Rgb,
  facing: number,
  lit: number,
  crease: number,
): Rgb {
  const tint = dark
    ? (0.4 + 0.75 * lit) * (1 - crease * 0.5)
    : 0.5 + 0.7 * (1 - lit) + 0.35 * crease;
  const edge = Math.max(0, 1 - facing) ** 2.6 * surface.rimStrength;
  const color = mix(
    mix(surface.base, own, Math.min(1, surface.fill * tint)),
    surface.seam,
    smooth(0.56, 0.68, crease) * 0.4 * surface.seamStrength,
  );
  if (!dark) return mix(color, surface.rim, edge);
  return [
    Math.min(1, color[0] + surface.rim[0] * edge * 0.6),
    Math.min(1, color[1] + surface.rim[1] * edge * 0.6),
    Math.min(1, color[2] + surface.rim[2] * edge * 0.6),
  ];
}

const layouts = new Map<BrainShape, BrainLayout>();

function sampleLayout(shape: BrainShape): BrainLayout {
  const known = layouts.get(shape);
  if (known !== undefined) return known;
  const layout = layoutShape(shape, sampleNeurons(), [], "hangar-sample");
  layouts.set(shape, layout);
  return layout;
}

/** The painted points: across, up and near for the eye, then the normal the same way. */
interface Mesh {
  seen: Float32Array;
  indices: Uint32Array;
  /** Crease, material and opacity are read from here, `BODY_FLOATS` a vertex. */
  vertices: Float32Array;
  copies: number;
}

type Turn = (x: number, y: number, z: number) => Vec3;

/** The big view's first look at the shape, without the perspective. */
function eyeOf(shape: BrainShape): Turn {
  const yaw = homeYaw(shape);
  const pitch = homePitch(shape);
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  return (x, y, z) => [
    cy * x + sy * z,
    sp * sy * x + cp * y - sp * cy * z,
    -cp * sy * x + sp * y + cp * cy * z,
  ];
}

/** The body's vertices before the eye; a flock's animal once per neuron that has one. */
function seenBody(layout: BrainLayout, body: BrainBody, turn: Turn): Mesh {
  const { vertices, indices, flock } = body;
  const count = vertices.length / BODY_FLOATS;
  const poses: { pose: Vec3; at: Vec3 }[] = [];
  if (flock !== undefined) {
    for (let index = 0; index * FLOCK_FLOATS < flock.length; index += 1) {
      const [yaw = 0, pitch = 0, size = 0] = flock.subarray(index * FLOCK_FLOATS);
      const [x = 0, y = 0, z = 0] = layout.positions.subarray(index * 3);
      if (size > 0) poses.push({ pose: [yaw, pitch, size], at: [x, y, z] });
    }
  }
  const copies = flock === undefined ? 1 : poses.length;
  const seen = new Float32Array(count * copies * 6);
  for (let copy = 0; copy < copies; copy += 1) {
    const own = poses[copy];
    for (let index = 0; index < count; index += 1) {
      const at = index * BODY_FLOATS;
      let point: Vec3 = [vertices[at] ?? 0, vertices[at + 1] ?? 0, vertices[at + 2] ?? 0];
      let normal: Vec3 = [vertices[at + 3] ?? 0, vertices[at + 4] ?? 0, vertices[at + 5] ?? 0];
      if (own !== undefined) {
        const [x, y, z] = turnFish(point, own.pose);
        point = [x + own.at[0], y + own.at[1], z + own.at[2]];
        normal = turnFish(normal, [own.pose[0], own.pose[1], 1]);
      }
      seen.set(turn(...point), (copy * count + index) * 6);
      seen.set(turn(...normal), (copy * count + index) * 6 + 3);
    }
  }
  return { seen, indices, vertices, copies };
}

let clouds: Uint8Array | null = null;

/** Paints colors over each other, premultiplied, with the depth of what is solid. */
class Canvas {
  private readonly color: Float32Array;
  private readonly depth: Float32Array;
  /** Where the surface looks (across, up) and its material, or -1 for no body, per pixel. */
  private readonly looks: Float32Array;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.color = new Float32Array(width * height * 4);
    this.depth = new Float32Array(width * height).fill(-Infinity);
    this.looks = new Float32Array(width * height * 3).fill(-1);
  }

  private over(pixel: number, [r, g, b]: Rgb, a: number): void {
    const at = pixel * 4;
    const keep = 1 - a;
    this.color[at] = (this.color[at] ?? 0) * keep + r * a;
    this.color[at + 1] = (this.color[at + 1] ?? 0) * keep + g * a;
    this.color[at + 2] = (this.color[at + 2] ?? 0) * keep + b * a;
    this.color[at + 3] = (this.color[at + 3] ?? 0) * keep + a;
  }

  /** Three corners of x, y (down), near, normal (across, up, near) and crease. */
  triangle(
    a: readonly number[],
    b: readonly number[],
    c: readonly number[],
    material: number,
    colors: PreviewColors,
  ): void {
    const [ax = 0, ay = 0, an = 0] = a;
    const [bx = 0, by = 0, bn = 0] = b;
    const [cx = 0, cy = 0, cn = 0] = c;
    const own = colors.materials[material] ?? colors.file;
    const shines = material === LAMP || material === SUN;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) return;
    const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
    const right = Math.min(this.width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const top = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const bottom = Math.min(this.height - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    for (let row = top; row <= bottom; row += 1) {
      for (let column = left; column <= right; column += 1) {
        const x = column + 0.5;
        const y = row + 0.5;
        const v = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area;
        const w = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
        const u = 1 - v - w;
        if (u < 0 || v < 0 || w < 0) continue;
        const near = u * an + v * bn + w * cn;
        const pixel = row * this.width + column;
        if (near <= (this.depth[pixel] ?? 0)) continue;
        this.depth[pixel] = near;
        const at = (corner: number) =>
          u * (a[corner] ?? 0) + v * (b[corner] ?? 0) + w * (c[corner] ?? 0);
        const [nx, ny, nz] = [at(3), at(4), at(5)];
        const size = Math.hypot(nx, ny, nz) || 1;
        this.looks.set([nx / size, ny / size, material], pixel * 3);
        const lit = (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / size;
        const color = shines
          ? mix(colors.surface.base, own, 0.62)
          : glass(colors, own, nz / size, Math.max(0, (lit + 0.3) / 1.3), at(6));
        this.over(pixel, color, 1);
      }
    }
  }

  /**
   * Draws the edges of the body painted so far, as the shader finds them (`traced`): where it
   * steps back or bends. `scale` is the pixels per brain unit.
   */
  trace(scale: number, colors: PreviewColors): void {
    const { surface, dark } = colors;
    const { width } = this;
    // Every edge is read before the first is drawn; nothing of the depth changes meanwhile.
    for (let pixel = width; pixel < width * (this.height - 1); pixel += 1) {
      const material = this.looks[pixel * 3 + 2] ?? -1;
      if (material < 0) continue;
      let [step, bend] = [0, 0];
      for (const off of [1, width]) {
        const gone = (at: number) =>
          Math.min(0.2, (this.depth[pixel] ?? 0) - (this.depth[at] ?? 0));
        // A slope steps back on one side as far as it comes forward on the other.
        const back = Math.max(0, gone(pixel - off) + gone(pixel + off));
        step = Math.max(step, smooth(2.5, 7, back * scale));
        bend = Math.max(bend, this.bent(pixel, pixel - off), this.bent(pixel, pixel + off));
      }
      const line = Math.max(step, smooth(0.15, 0.6, bend)) * surface.edge * TILE_LINE;
      if (line <= 0.02) continue;
      const own = colors.materials[material] ?? colors.file;
      const color = mix(own, dark ? surface.rim : surface.seam, 0.4);
      this.over(pixel, color, material === LEAF ? line * 0.55 : line);
    }
  }

  /** How far the surface turns from one pixel to the next: 0 not at all, 1 by a right angle. */
  private bent(from: number, to: number): number {
    const normal = (pixel: number): Vec3 => {
      const x = this.looks[pixel * 3] ?? 0;
      const y = this.looks[pixel * 3 + 1] ?? 0;
      return [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
    };
    if ((this.looks[to * 3 + 2] ?? -1) < 0) return 0;
    const [a, b] = [normal(from), normal(to)];
    return 1 - (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
  }

  /** A neuron of `radius` pixels: a flat light, brightest in its middle (a dark dot on paper). */
  ball(x: number, y: number, near: number, radius: number, colors: PreviewColors): void {
    for (let row = Math.floor(y - radius); row <= y + radius; row += 1) {
      for (let column = Math.floor(x - radius); column <= x + radius; column += 1) {
        if (row < 0 || column < 0 || row >= this.height || column >= this.width) continue;
        const u = (column + 0.5 - x) / radius;
        const v = (y - row - 0.5) / radius;
        const rest = 1 - u * u - v * v;
        const pixel = row * this.width + column;
        if (rest < 0 || near <= (this.depth[pixel] ?? 0)) continue;
        this.depth[pixel] = near;
        const { dark, file } = colors;
        this.over(pixel, mix(file, dark ? [1, 1, 1] : [0, 0, 0], rest * (dark ? 0.5 : 0.2)), 1);
      }
    }
  }

  /**
   * A puff of cloud round (x, y); `across` and `along` are its half axes in pixels. The same cloud
   * as the shader's (brainShaders.ts GAS_FS), a little simpler.
   */
  puff(
    [x, y, near]: Vec3,
    across: readonly [number, number],
    along: readonly [number, number],
    look: { color: Rgb; density: number; seed: number; colors: PreviewColors },
  ): void {
    const area = across[0] * along[1] - across[1] * along[0];
    if (Math.abs(area) < 1e-6) return;
    clouds ??= cloudNoise(NOISE);
    const { color, density, seed, colors } = look;
    const wide = Math.hypot(across[0], along[0]);
    const high = Math.hypot(across[1], along[1]);
    const ink = !colors.dark;
    for (let row = Math.max(0, Math.floor(y - high)); row <= y + high; row += 1) {
      if (row >= this.height) break;
      for (let column = Math.max(0, Math.floor(x - wide)); column <= x + wide; column += 1) {
        if (column >= this.width) break;
        const pixel = row * this.width + column;
        if (near < (this.depth[pixel] ?? 0)) continue;
        const dx = column + 0.5 - x;
        const dy = row + 0.5 - y;
        const u = (dx * along[1] - dy * along[0]) / area;
        const v = (dy * across[0] - dx * across[1]) / area;
        const r2 = u * u + v * v;
        if (r2 > 1) continue;
        const fall = Math.exp(-r2 * 2.6) * (1 - r2);
        // Less than one step of a color: most of a puff's outer half.
        if (fall * Math.abs(density) < 0.004) continue;
        const piece = (scale: number) => {
          const cu = Math.floor((u * 0.18 + seed) * scale * NOISE) & (NOISE - 1);
          const cv = Math.floor((v * 0.18 + seed * 7.3) * scale * NOISE) & (NOISE - 1);
          return (clouds?.[cv * NOISE + cu] ?? 128) / 255;
        };
        const cloud = piece(1) * 0.62 + piece(2.7) * 0.38;
        const step = Math.min(1, Math.max(0, (cloud + fall * 0.22 - 0.26) / 0.48));
        const a = Math.min(1, fall * step * step * (3 - 2 * step) * Math.abs(density)) * THIN_GAS;
        if (density < 0) {
          const { base } = colors.surface;
          const shade = (axis: 0 | 1 | 2) =>
            ink ? base[axis] * 0.25 + color[axis] * 0.75 : base[axis] * 0.45;
          this.over(pixel, [shade(0), shade(1), shade(2)], a);
          continue;
        }
        const light = ink ? 1.12 - 0.3 * cloud : 0.7 + 0.75 * cloud;
        this.over(
          pixel,
          [
            Math.min(1, color[0] * light),
            Math.min(1, color[1] * light),
            Math.min(1, color[2] * light),
          ],
          a,
        );
      }
    }
  }

  /** The picture at its final size: straight colors with opacity, as a 2D canvas takes them. */
  shrink(): Uint8ClampedArray<ArrayBuffer> {
    const width = this.width / FINE;
    const height = this.height / FINE;
    const out = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const sum = [0, 0, 0, 0];
        for (let part = 0; part < FINE * FINE; part += 1) {
          const y = row * FINE + Math.floor(part / FINE);
          const at = (y * this.width + column * FINE + (part % FINE)) * 4;
          for (let value = 0; value < 4; value += 1) {
            sum[value] = (sum[value] ?? 0) + (this.color[at + value] ?? 0) / (FINE * FINE);
          }
        }
        const a = sum[3] ?? 0;
        if (a <= 0) continue;
        const to = (row * width + column) * 4;
        for (let value = 0; value < 3; value += 1) out[to + value] = ((sum[value] ?? 0) / a) * 255;
        out[to + 3] = a * 255;
      }
    }
    return out;
  }
}

/** The picture of `shape`, `width` by `height` pixels, RGBA, painted in one go. */
export function previewPicture(
  shape: BrainShape,
  width: number,
  height: number,
  colors: PreviewColors,
): Uint8ClampedArray<ArrayBuffer> {
  const steps = previewSteps(shape, width, height, colors);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

/** The same picture in small steps, so whoever paints it can let the window answer in between. */
export function* previewSteps(
  shape: BrainShape,
  width: number,
  height: number,
  colors: PreviewColors,
): Generator<undefined, Uint8ClampedArray<ArrayBuffer>, undefined> {
  const layout = sampleLayout(shape);
  yield;
  const { positions, body, scales } = layout;
  const turn = eyeOf(shape);
  const canvas = new Canvas(width * FINE, height * FINE);
  const mesh = body === undefined ? null : seenBody(layout, body, turn);
  const gas = body?.gas ?? new Float32Array(0);

  // What there is to see decides the scale, so every shape fills its tile.
  let [left, right, low, high] = [Infinity, -Infinity, Infinity, -Infinity];
  const reach = (x: number, y: number, by: number) => {
    left = Math.min(left, x - by);
    right = Math.max(right, x + by);
    low = Math.min(low, y - by);
    high = Math.max(high, y + by);
  };
  const neurons: Vec3[] = [];
  for (let at = 3; at + 2 < positions.length; at += 3) {
    const point = turn(positions[at] ?? 0, positions[at + 1] ?? 0, positions[at + 2] ?? 0);
    neurons.push(point);
    reach(point[0], point[1], 0.02);
  }
  for (let at = 0; mesh !== null && at < mesh.seen.length; at += 6) {
    reach(mesh.seen[at] ?? 0, mesh.seen[at + 1] ?? 0, 0);
  }
  for (let at = 0; at < gas.length; at += PUFF_FLOATS) {
    const [x, y] = turn(gas[at] ?? 0, gas[at + 1] ?? 0, gas[at + 2] ?? 0);
    const stretch = Math.max(1, gas[at + 10] ?? 1);
    reach(x, y, (gas[at + 3] ?? 0) * PUFF_REACH * stretch);
  }
  const scale = Math.min(
    (canvas.width * (1 - 2 * EDGE)) / Math.max(0.1, right - left),
    (canvas.height * (1 - 2 * EDGE)) / Math.max(0.1, high - low),
  );
  const px = (x: number) => canvas.width / 2 + (x - (left + right) / 2) * scale;
  const py = (y: number) => canvas.height / 2 - (y - (low + high) / 2) * scale;

  if (mesh !== null) {
    yield;
    yield* paintBody(canvas, mesh, px, py, colors);
    yield;
    canvas.trace(scale, colors);
  }
  const places = neurons.entries();
  for (const [index, [x, y, near]] of places) {
    // The animals of a flock are the neurons.
    if (body?.flock !== undefined) break;
    const size = (scales?.[index + 1] ?? 1) * 0.017 * scale;
    canvas.ball(px(x), py(y), near + 0.02, Math.max(1.2, size), colors);
  }
  yield* paintGas(canvas, gas, body?.disc ?? null, turn, scale, px, py, colors);
  return canvas.shrink();
}

function* paintBody(
  canvas: Canvas,
  { seen, indices, vertices, copies }: Mesh,
  px: (x: number) => number,
  py: (y: number) => number,
  colors: PreviewColors,
): Generator<undefined, void, undefined> {
  const count = vertices.length / BODY_FLOATS;
  for (let copy = 0; copy < copies; copy += 1) {
    const corner = (index: number): number[] => {
      const at = (copy * count + index) * 6;
      const normal = [seen[at + 3] ?? 0, seen[at + 4] ?? 0, seen[at + 5] ?? 0] as const;
      // Both sides are drawn: a face turned away is lit from its other side.
      const side = normal[2] < 0 ? -1 : 1;
      const crease = vertices[index * BODY_FLOATS + 6] ?? 0;
      return [
        px(seen[at] ?? 0),
        py(seen[at + 1] ?? 0),
        seen[at + 2] ?? 0,
        side * normal[0],
        side * normal[1],
        side * normal[2],
        crease,
      ];
    };
    for (let at = 0; at + 2 < indices.length; at += 3) {
      if (at % STEP === 0) yield;
      const first = indices[at] ?? 0;
      if ((vertices[first * BODY_FLOATS + 8] ?? 1) < THIN) continue;
      canvas.triangle(
        corner(first),
        corner(indices[at + 1] ?? 0),
        corner(indices[at + 2] ?? 0),
        vertices[first * BODY_FLOATS + 7] ?? 0,
        colors,
      );
    }
  }
}

function* paintGas(
  canvas: Canvas,
  gas: Float32Array,
  disc: DiscSpin | null,
  turn: Turn,
  scale: number,
  px: (x: number) => number,
  py: (y: number) => number,
  colors: PreviewColors,
): Generator<undefined, void, undefined> {
  const puffs = Array.from({ length: gas.length / PUFF_FLOATS }, (_, index) => {
    const [
      x = 0,
      y = 0,
      z = 0,
      radius = 0,
      material = 0,
      density = 0,
      spin = 0,
      nx = 0,
      ny = 0,
      nz = 0,
      stretch = 1,
    ] = gas.subarray(index * PUFF_FLOATS);
    const light = disc === null ? 1 : armLight(disc, x, y, z);
    return {
      at: turn(x, y, z),
      radius,
      material,
      density: density * light,
      spin,
      nx,
      ny,
      nz,
      stretch,
    };
  });
  // Puffs in a plane keep their order; those that face the eye are painted from far to near.
  if (puffs.every(({ nx, ny, nz }) => nx === 0 && ny === 0 && nz === 0)) {
    puffs.sort((a, b) => a.at[2] - b.at[2]);
  }
  for (const [index, puff] of puffs.entries()) {
    yield;
    const { nx, ny, nz, radius, stretch } = puff;
    let a: Vec3 = [1, 0, 0];
    let b: Vec3 = [0, 1, 0];
    if (nx !== 0 || ny !== 0 || nz !== 0) {
      const size = Math.hypot(nx, ny) || 1;
      const right: Vec3 = [ny / size, -nx / size, 0];
      a = turn(...right);
      b = turn(
        ny * right[2] - nz * right[1],
        nz * right[0] - nx * right[2],
        nx * right[1] - ny * right[0],
      );
    }
    const c = Math.cos(puff.spin);
    const s = Math.sin(puff.spin);
    const axis = (along: number, across: number): [number, number] => [
      (a[0] * along + b[0] * across) * radius * scale,
      -(a[1] * along + b[1] * across) * radius * scale,
    ];
    canvas.puff(
      [px(puff.at[0]), py(puff.at[1]), puff.at[2]],
      axis(c * stretch, s * stretch),
      axis(-s, c),
      {
        color: colors.materials[puff.material] ?? colors.file,
        density: puff.density,
        seed: (index * 0.6180339887) % 1,
        colors,
      },
    );
  }
}
