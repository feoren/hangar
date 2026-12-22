// The globe and the double helix of the second brain (ADR 0040, "Bodies"). The globe is a solid
// ball whose surface falls into one raised field per folder, parted by grooves, on an axis and
// with the sessions' orbit round it; the helix is two strong strands joined by rungs of paired
// bases. Pure and deterministic; tested in brainShapes.test.ts.

import type { Neuron } from "./brain";
import {
  HELIX_RUNGS,
  HELIX_TUBE,
  HELIX_TURNS,
  RING_TILT,
  SPHERE_ORBIT,
  SPHERE_RADIUS,
  strandPoint,
  TAU,
  turnZ,
} from "./brainForms";
import type { Vec3 } from "./brainLayout";
import { MeshBuilder, type BrainBody, type Material } from "./brainMesh";
import { ball, lumps } from "./brainBodySolar";

/** The fields' colors, one folder after the other; the project's own files lie on plain stone. */
const FIELDS: readonly Material[] = [
  "leaf",
  "pale",
  "sea",
  "warm",
  "gem",
  "wood",
  "scale",
  "bloom",
];
/** Half the width of a groove between two fields. */
const GROOVE = 0.021;
/** How far the fields' borders wander. */
const COAST = 0.05;

/** Finds the files near a direction without asking all of them: they lie in cells of a grid. */
class Nearby {
  private readonly cells = new Map<number, number[]>();

  constructor(
    private readonly points: readonly Vec3[],
    private readonly size: number,
  ) {
    for (const [index, point] of points.entries()) {
      const key = this.key(...this.cell(point));
      const list = this.cells.get(key);
      if (list === undefined) this.cells.set(key, [index]);
      else list.push(index);
    }
  }

  private cell([x, y, z]: Vec3): Vec3 {
    return [Math.floor(x / this.size), Math.floor(y / this.size), Math.floor(z / this.size)];
  }

  private key(x: number, y: number, z: number): number {
    return ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
  }

  /** Calls `visit` for every point in the cells round `at`; for all of them where there is none. */
  around(at: Vec3, visit: (index: number, distance: number) => void): void {
    const [cx, cy, cz] = this.cell(at);
    const distance = (index: number) => {
      const [x, y, z] = this.points[index] ?? [0, 0, 0];
      // Asked for every file near every place of the ball: `Math.hypot` would take most of the time.
      return Math.sqrt((x - at[0]) ** 2 + (y - at[1]) ** 2 + (z - at[2]) ** 2);
    };
    let met = false;
    for (let x = cx - 1; x <= cx + 1; x += 1) {
      for (let y = cy - 1; y <= cy + 1; y += 1) {
        for (let z = cz - 1; z <= cz + 1; z += 1) {
          for (const index of this.cells.get(this.key(x, y, z)) ?? []) {
            met = true;
            visit(index, distance(index));
          }
        }
      }
    }
    if (met) return;
    for (let index = 0; index < this.points.length; index += 1) visit(index, distance(index));
  }
}

export function globeBody(
  neurons: readonly Neuron[],
  files: readonly number[],
  positions: Float32Array,
): BrainBody {
  // Which field each file belongs to: its folder's place among them, -1 for the project's own.
  const places = new Map<number, number>();
  const points: Vec3[] = [];
  const fields: number[] = [];
  for (const file of files) {
    const folder = neurons[file]?.parent ?? 0;
    if (folder > 0 && !places.has(folder)) places.set(folder, places.size);
    fields.push(places.get(folder) ?? -1);
    points.push([
      (positions[file * 3] ?? 0) / SPHERE_RADIUS,
      (positions[file * 3 + 1] ?? 0) / SPHERE_RADIUS,
      (positions[file * 3 + 2] ?? 0) / SPHERE_RADIUS,
    ]);
  }
  const near = new Nearby(points, 1.5 * Math.sqrt((4 * Math.PI) / Math.max(1, points.length)));
  const mesh = new MeshBuilder();
  ball(mesh, [0, 0, 0], 140, 260, (d) => {
    let own = -2;
    let least = Infinity;
    let other = Infinity;
    // The places wander a little, so the borders run like coasts and not along a ruler.
    const at: Vec3 = [
      d[0] + lumps(d, 1.3, 3) * COAST,
      d[1] + lumps(d, 4.1, 3) * COAST,
      d[2] + lumps(d, 7.7, 3) * COAST,
    ];
    near.around(at, (index, distance) => {
      const field = fields[index] ?? -1;
      if (field === own) {
        least = Math.min(least, distance);
      } else if (distance < least) {
        other = least;
        own = field;
        least = distance;
      } else {
        other = Math.min(other, distance);
      }
    });
    const gap = other - least;
    const groove = own === -2 ? 0 : 1 - Math.min(1, Math.max(0, gap / (2 * GROOVE)));
    const rise = own < 0 ? 0.972 : 0.982;
    return [
      SPHERE_RADIUS * (rise - 0.022 * groove),
      Math.min(1, groove * 1.5),
      own < 0 ? "stone" : (FIELDS[own % FIELDS.length] ?? "stone"),
    ];
  });
  // The orbit the sessions float along.
  mesh.use("scale");
  const orbit = Array.from({ length: 129 }, (_, step): Vec3 => {
    const turn = (step / 128) * TAU;
    return turnZ([Math.cos(turn) * SPHERE_ORBIT, 0, Math.sin(turn) * SPHERE_ORBIT], RING_TILT);
  });
  mesh.tube(
    orbit,
    orbit.map(() => 0.0032),
    6,
  );
  return mesh.build({ solid: true, ties: 0 });
}

/** Steps along a strand where its round end is drawn. */
const CAP = [0, 0.04, 0.12, 0.25, 0.45, 0.7, 1] as const;
const PAIRS: readonly (readonly [Material, Material])[] = [
  ["bloom", "leaf"],
  ["pale", "sea"],
  ["leaf", "bloom"],
  ["sea", "pale"],
];

/** The molecule, the same for every project; its files sit on the strands. */
export function helixBody(): BrainBody {
  const mesh = new MeshBuilder();
  const steps = Math.round(HELIX_TURNS * 40);
  for (const strand of [0, 1]) {
    mesh.use(strand === 0 ? "warm" : "gem");
    const points: Vec3[] = [];
    const radii: number[] = [];
    const add = (step: number) => {
      points.push(strandPoint(strand, step / steps));
      const end = Math.min(step, steps - step);
      radii.push(HELIX_TUBE * Math.sqrt(1 - (1 - Math.min(1, (end + 0.004) / 1.1)) ** 2));
    };
    // Close together at both ends, which are round.
    for (const step of CAP) add(step);
    for (let step = 2; step < steps - 1; step += 1) add(step);
    for (const step of [...CAP].reverse()) add(steps - step);
    mesh.tube(points, radii, 18);
  }
  const rungs = Math.round(HELIX_TURNS * HELIX_RUNGS);
  for (let rung = 0; rung < rungs; rung += 1) {
    const u = (rung + 0.5) / rungs;
    const a = strandPoint(0, u);
    const b = strandPoint(1, u);
    const at = (t: number): Vec3 => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];
    // Two bases that meet in the middle, each with a rounded end.
    const [first, second] = PAIRS[(rung * 7 + (rung >> 2)) % PAIRS.length] ?? ["pale", "sea"];
    const size = HELIX_TUBE * 0.5;
    mesh
      .use(first)
      .tube([at(0.04), at(0.46), at(0.488), at(0.492)], [size, size, size * 0.7, 0], 10);
    mesh
      .use(second)
      .tube([at(0.96), at(0.54), at(0.512), at(0.508)], [size, size, size * 0.7, 0], 10);
  }
  return mesh.build({ solid: true, ties: 0, links: 0.5 });
}
