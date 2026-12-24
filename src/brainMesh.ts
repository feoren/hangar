// The body of a shape of the second brain (ADR 0040, "Bodies"): an optional mesh of triangles that
// a shape hands out with its layout (`BrainLayout.body`) and that brainRender.ts draws, with
// depth, a rim of light and fog. A body is data only, so each shape builds its own in a pure
// function in its own file (brainBodyBrain.ts, brainBodyCity.ts, brainBodyTree.ts) and needs to
// know nothing of WebGL. `MeshBuilder` holds the few pieces bodies are made of: boxes, tubes,
// surfaces over a grid, single faces. Tested in brainMesh.test.ts.

import type { Vec3 } from "./brainLayout";
import { scaleDisc, type DiscSpin } from "./brainOrbits";

/**
 * What a part of a body is made of. The palette gives each material its color (brainRender.ts
 * `BrainSurface`), so a design recolors every body alike; "light" and "sun" shine by themselves.
 */
export const MATERIALS = [
  "cortex",
  "stone",
  "wood",
  "leaf",
  "soil",
  "ground",
  "path",
  "light",
  "gem",
  "warm",
  "pale",
  "scale",
  "sea",
  "bloom",
  "sun",
] as const;
export type Material = (typeof MATERIALS)[number];

/** Floats per puff of gas: position 3, radius, material, density, turn, normal 3, stretch. */
export const PUFF_FLOATS = 11;
/** Floats per neuron of a flock: yaw, pitch, size, phase. */
export const FLOCK_FLOATS = 4;
/** The share of a puff's radius that still shows; beyond it the gas has thinned out. */
export const PUFF_REACH = 0.62;

/**
 * How a part of a body moves at the motion's time (brainOrbits.ts): it circles the middle about
 * `axis` at `rate` radians per second, and turns about its own `pivot` along `spinAxis` at `spin`.
 */
export interface PartTurn {
  axis: Vec3;
  rate: number;
  pivot: Vec3;
  spinAxis: Vec3;
  spin: number;
}

/** A run of a body's triangles that is drawn on its own. */
export interface BodyPart {
  /** The first index and the number of indices. */
  first: number;
  count: number;
  /** Hides what lies behind it; otherwise it is a veil over the neurons inside. */
  solid: boolean;
  turn: PartTurn | null;
}

/** Floats per vertex: position 3, normal 3, crease 1, material 1, opacity 1. */
export const BODY_FLOATS = 9;

export interface BrainBody {
  /** `BODY_FLOATS` per vertex, in the layout's own units. */
  vertices: Float32Array;
  /** Three per triangle; either winding, since both sides are drawn. */
  indices: Uint32Array;
  /**
   * Solid bodies (a city, a tree) hide what lies behind them; a body that is not lets the neurons
   * inside shine through its front (the cortex), by the vertices' opacity.
   */
  solid: boolean;
  /**
   * How strongly the synapses between a folder and what it holds show, 0 to 1: a body that shows
   * the folders itself (branches, quarters) hides them.
   */
  ties: number;
  /** How strongly links and shared commits show, 0 to 1; left out, fully. */
  links?: number;
  /** How much of the shape's dust stays beside the body, 0 to 1 (stars in the gas); left out, none. */
  dust?: number;
  /** Parts that move or differ in being solid; left out, the body is one part. */
  parts?: readonly BodyPart[];
  /**
   * Soft gas, `PUFF_FLOATS` per puff (a nebula, a galaxy's arms, a corona). A puff with a normal
   * lies in that plane and turns with `disc`, in the order given; one without (0, 0, 0)
   * faces the eye, the far ones first. A density below 0 darkens like dust before the light.
   */
  gas?: Float32Array;
  /** The disc the gas turns with, also while a glide has the dust's own held; left out, none. */
  disc?: DiscSpin;
  /**
   * One copy of the mesh per neuron at the neuron's drawn place (a swarm): `FLOCK_FLOATS` per
   * neuron, yaw and pitch in radians, size, and the phase of its stroke; size 0 draws none. The
   * mesh is then one animal round the origin, its nose at +x, up +y, 1 long.
   */
  flock?: Float32Array;
}

/** A puff of gas as a shape describes it; `gasOf` packs them. */
export interface Puff {
  at: Vec3;
  radius: number;
  material: Material;
  /** 0 to 1 how thick it is; below 0 a dark lane. */
  density: number;
  /** How far it is turned in its plane. */
  turn: number;
  /** The plane it lies in; left out, it faces the eye. */
  normal?: Vec3;
  /** How much longer than wide it is, along its turn. */
  stretch?: number;
}

/** Packs puffs as the scene draws them (`BrainBody.gas`). */
export function gasOf(puffs: readonly Puff[]): Float32Array {
  const gas = new Float32Array(puffs.length * PUFF_FLOATS);
  for (const [index, puff] of puffs.entries()) {
    gas.set(
      [
        ...puff.at,
        puff.radius,
        MATERIALS.indexOf(puff.material),
        puff.density,
        puff.turn,
        ...(puff.normal ?? [0, 0, 0]),
        puff.stretch ?? 1,
      ],
      index * PUFF_FLOATS,
    );
  }
  return gas;
}

/** The parts of a body as it is drawn: its own, or all of it as one. */
export function partsOf(body: BrainBody): readonly BodyPart[] {
  return body.parts ?? [{ first: 0, count: body.indices.length, solid: body.solid, turn: null }];
}

/** Collects the triangles of a body in arrays that grow by doubling. */
export class MeshBuilder {
  private vertices = new Float32Array(4096 * BODY_FLOATS);
  private indices = new Uint32Array(8192);
  private vertexCount = 0;
  private indexCount = 0;
  private material = 0;
  private opacity = 1;
  private parts: BodyPart[] = [];
  private partStart = 0;
  private partLook: { solid: boolean; turn: PartTurn | null } | null = null;

  /** What is added from now on is a part of its own, solid or a veil, and may turn. */
  part(solid: boolean, turn: PartTurn | null = null): this {
    this.closePart();
    this.partLook = { solid, turn };
    return this;
  }

  private closePart(): void {
    const count = this.indexCount - this.partStart;
    if (this.partLook !== null && count > 0) {
      this.parts.push({ first: this.partStart, count, ...this.partLook });
    }
    this.partStart = this.indexCount;
  }

  /** The material (and opacity) of everything added from now on. */
  use(material: Material, opacity = 1): this {
    this.material = MATERIALS.indexOf(material);
    this.opacity = opacity;
    return this;
  }

  /** One vertex; `crease` 0 to 1 says how deep it lies in a fold, which shades it. */
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, crease = 0): number {
    const at = this.vertexCount * BODY_FLOATS;
    if (at + BODY_FLOATS > this.vertices.length) {
      const grown = new Float32Array(this.vertices.length * 2);
      grown.set(this.vertices);
      this.vertices = grown;
    }
    const out = this.vertices;
    out[at] = x;
    out[at + 1] = y;
    out[at + 2] = z;
    out[at + 3] = nx;
    out[at + 4] = ny;
    out[at + 5] = nz;
    out[at + 6] = crease;
    out[at + 7] = this.material;
    out[at + 8] = this.opacity;
    this.vertexCount += 1;
    return this.vertexCount - 1;
  }

  triangle(a: number, b: number, c: number): void {
    if (this.indexCount + 3 > this.indices.length) {
      const grown = new Uint32Array(this.indices.length * 2);
      grown.set(this.indices);
      this.indices = grown;
    }
    this.indices[this.indexCount] = a;
    this.indices[this.indexCount + 1] = b;
    this.indices[this.indexCount + 2] = c;
    this.indexCount += 3;
  }

  /**
   * A flat face with the corners `a`, `a + u`, `a + u + v`, `a + v`, facing `normal`; `low` is the
   * crease of the two corners at `a` and `a + u`, `high` of the other two.
   */
  face(a: Vec3, u: Vec3, v: Vec3, normal: Vec3, low = 0, high = 0): void {
    const [x, y, z] = a;
    const [nx, ny, nz] = normal;
    const p = this.vertex(x, y, z, nx, ny, nz, low);
    const q = this.vertex(x + u[0], y + u[1], z + u[2], nx, ny, nz, low);
    const r = this.vertex(x + u[0] + v[0], y + u[1] + v[1], z + u[2] + v[2], nx, ny, nz, high);
    const s = this.vertex(x + v[0], y + v[1], z + v[2], nx, ny, nz, high);
    this.triangle(p, q, r);
    this.triangle(p, r, s);
  }

  /**
   * An upright box from `bottom` to `top` around (x, z), `w` and `d` half as wide and deep,
   * without its floor; `foot` is the crease where its walls meet the ground.
   */
  box(x: number, z: number, w: number, d: number, bottom: number, top: number, foot = 0.6): void {
    const up: Vec3 = [0, top - bottom, 0];
    this.face([x - w, bottom, z + d], [2 * w, 0, 0], up, [0, 0, 1], foot, 0);
    this.face([x + w, bottom, z - d], [-2 * w, 0, 0], up, [0, 0, -1], foot, 0);
    this.face([x + w, bottom, z + d], [0, 0, -2 * d], up, [1, 0, 0], foot, 0);
    this.face([x - w, bottom, z - d], [0, 0, 2 * d], up, [-1, 0, 0], foot, 0);
    this.face([x - w, top, z + d], [2 * w, 0, 0], [0, 0, -2 * d], [0, 1, 0]);
  }

  /** A round tube along `points` with a radius at each of them; its ends stay open. */
  tube(points: readonly Vec3[], radii: readonly number[], sides: number, crease = 0): void {
    if (points.length < 2) return;
    let before = -1;
    // One frame carried along the tube, so it does not twist.
    let ax = 1;
    let ay = 0;
    let az = 0;
    for (const [index, point] of points.entries()) {
      const from = points[Math.max(0, index - 1)] ?? point;
      const to = points[Math.min(points.length - 1, index + 1)] ?? point;
      let dx = to[0] - from[0];
      let dy = to[1] - from[1];
      let dz = to[2] - from[2];
      const length = Math.hypot(dx, dy, dz);
      if (length < 1e-9) {
        dx = 0;
        dy = 1;
        dz = 0;
      } else {
        dx /= length;
        dy /= length;
        dz /= length;
      }
      let along = ax * dx + ay * dy + az * dz;
      if (Math.abs(along) > 0.95) {
        // The frame lies along the tube: start from an axis that does not.
        const upright = Math.abs(dy) >= 0.9;
        ax = upright ? 1 : 0;
        ay = upright ? 0 : 1;
        az = 0;
        along = ax * dx + ay * dy + az * dz;
      }
      ax -= dx * along;
      ay -= dy * along;
      az -= dz * along;
      const size = Math.hypot(ax, ay, az) || 1;
      ax /= size;
      ay /= size;
      az /= size;
      const bx = dy * az - dz * ay;
      const by = dz * ax - dx * az;
      const bz = dx * ay - dy * ax;
      const radius = radii[index] ?? 0;
      const first = this.vertexCount;
      for (let side = 0; side < sides; side += 1) {
        const turn = (side / sides) * Math.PI * 2;
        const c = Math.cos(turn);
        const s = Math.sin(turn);
        const nx = ax * c + bx * s;
        const ny = ay * c + by * s;
        const nz = az * c + bz * s;
        this.vertex(
          point[0] + nx * radius,
          point[1] + ny * radius,
          point[2] + nz * radius,
          nx,
          ny,
          nz,
          crease,
        );
      }
      if (before >= 0) {
        for (let side = 0; side < sides; side += 1) {
          const next = (side + 1) % sides;
          this.triangle(before + side, before + next, first + next);
          this.triangle(before + side, first + next, first + side);
        }
      }
      before = first;
    }
  }

  /**
   * A surface over a grid of `rows` by `columns`, closed along the columns (a ball, a folded
   * cortex): `at` writes the point and the crease of one grid place into `out` (x, y, z, crease).
   * A fifth value names the material (its place in `MATERIALS`) where the surface has several.
   * The normals follow from the neighbors, pointing away from `center`.
   */
  surface(
    rows: number,
    columns: number,
    center: Vec3,
    at: (row: number, column: number, out: Float32Array) => void,
  ): void {
    const points = new Float32Array(rows * columns * 4);
    const materials = new Uint8Array(rows * columns);
    const out = new Float32Array(5);
    const plain = this.material;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        out[4] = plain;
        at(row, column, out);
        points.set(out.subarray(0, 4), (row * columns + column) * 4);
        materials[row * columns + column] = out[4];
      }
    }
    const value = (row: number, column: number, axis: number) =>
      points[
        (Math.min(rows - 1, Math.max(0, row)) * columns + ((column + columns) % columns)) * 4 + axis
      ] ?? 0;
    const first = this.vertexCount;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const x = value(row, column, 0);
        const y = value(row, column, 1);
        const z = value(row, column, 2);
        const ux = value(row + 1, column, 0) - value(row - 1, column, 0);
        const uy = value(row + 1, column, 1) - value(row - 1, column, 1);
        const uz = value(row + 1, column, 2) - value(row - 1, column, 2);
        const vx = value(row, column + 1, 0) - value(row, column - 1, 0);
        const vy = value(row, column + 1, 1) - value(row, column - 1, 1);
        const vz = value(row, column + 1, 2) - value(row, column - 1, 2);
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        let size = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (size < 1e-9) {
          // A pole, where the columns meet: straight away from the middle.
          nx = x - center[0];
          ny = y - center[1];
          nz = z - center[2];
          size = Math.hypot(nx, ny, nz) || 1;
        } else if (nx * (x - center[0]) + ny * (y - center[1]) + nz * (z - center[2]) < 0) {
          size = -size;
        }
        this.material = materials[row * columns + column] ?? plain;
        this.vertex(x, y, z, nx / size, ny / size, nz / size, value(row, column, 3));
      }
    }
    this.material = plain;
    // Squared: only compared, and asked twice for every square of the grid.
    const apart = (row: number, column: number, toRow: number, toColumn: number) =>
      (value(row, column, 0) - value(toRow, toColumn, 0)) ** 2 +
      (value(row, column, 1) - value(toRow, toColumn, 1)) ** 2 +
      (value(row, column, 2) - value(toRow, toColumn, 2)) ** 2;
    for (let row = 0; row + 1 < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const next = (column + 1) % columns;
        const a = first + row * columns + column;
        const b = first + row * columns + next;
        const c = first + (row + 1) * columns + next;
        const d = first + (row + 1) * columns + column;
        // Split along the shorter diagonal: across a fold the longer one would leave a saw edge.
        if (apart(row, column, row + 1, column + 1) <= apart(row, column + 1, row + 1, column)) {
          this.triangle(a, b, c);
          this.triangle(a, c, d);
        } else {
          this.triangle(a, b, d);
          this.triangle(b, c, d);
        }
      }
    }
  }

  /** The finished body, its arrays cut to size. */
  build(look: { solid: boolean; ties: number; links?: number; gas?: Float32Array }): BrainBody {
    this.closePart();
    return {
      ...(this.parts.length > 0 ? { parts: this.parts } : {}),
      vertices: this.vertices.slice(0, this.vertexCount * BODY_FLOATS),
      indices: this.indices.slice(0, this.indexCount),
      ...look,
    };
  }
}

/** Scales a body about the middle, as its layout is brought into the frame (brainShapes.ts). */
export function scaleBody(body: BrainBody, scale: number): void {
  const { vertices } = body;
  for (let at = 0; at < vertices.length; at += BODY_FLOATS) {
    vertices[at] = (vertices[at] ?? 0) * scale;
    vertices[at + 1] = (vertices[at + 1] ?? 0) * scale;
    vertices[at + 2] = (vertices[at + 2] ?? 0) * scale;
  }
  const { gas, parts } = body;
  for (let at = 0; gas !== undefined && at < gas.length; at += PUFF_FLOATS) {
    for (let part = at; part < at + 4; part += 1) gas[part] = (gas[part] ?? 0) * scale;
  }
  if (body.disc !== undefined) body.disc = scaleDisc(body.disc, scale);
  for (const { turn } of parts ?? []) {
    if (turn === null) continue;
    turn.pivot = [turn.pivot[0] * scale, turn.pivot[1] * scale, turn.pivot[2] * scale];
  }
}

/** The places a body reaches, with their stride: its vertices and the edges of its gas. */
export function bodyReach(body: BrainBody): (readonly [Float32Array, number])[] {
  const reach: [Float32Array, number][] = [];
  // A flock's mesh is one animal round the origin: its neurons tell how far it reaches.
  if (body.flock === undefined) reach.push([body.vertices, BODY_FLOATS]);
  const { gas } = body;
  if (gas === undefined) return reach;
  const edges: number[] = [];
  for (let at = 0; at < gas.length; at += PUFF_FLOATS) {
    const x = gas[at] ?? 0;
    const y = gas[at + 1] ?? 0;
    const z = gas[at + 2] ?? 0;
    const own = (gas[at + 3] ?? 0) * PUFF_REACH;
    const wide = Math.hypot(x, z);
    const out = wide < 1e-6 ? 0 : (wide + own) / wide;
    // A puff that lies in a plane reaches up only as far as that plane leans.
    const lean = Math.hypot(gas[at + 7] ?? 0, gas[at + 9] ?? 0);
    const flat = lean + Math.abs(gas[at + 8] ?? 0) > 0;
    const rise = flat ? own * lean : own;
    edges.push(wide < 1e-6 ? own : x * out, y, z * out, x, y + rise, z, x, y - rise, z);
  }
  reach.push([Float32Array.from(edges), 3]);
  return reach;
}
