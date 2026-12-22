// The crystal's body (ADR 0040, "Bodies"): a boulder with a group of six sided crystals on it, one
// per folder that holds files, and small ones without a folder round their feet, as a druse grows.
// The layout (brainFormsBuilt.ts `layoutCrystal`) plans the crystals and puts the files on their
// edges; this file only cuts them.

import { along, boulder, facet, mix } from "./brainBodyParts";
import { frameOf, GOLDEN, TAU, unit } from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { MeshBuilder, type BrainBody } from "./brainMesh";

export interface Crystal {
  foot: Vec3;
  /** Unit, where it points. */
  direction: Vec3;
  length: number;
  /** Half its width at the shoulder, where the point begins. */
  width: number;
  /** How far each of its six edges stands out, about 1. */
  edges: readonly number[];
}

/** The boulder: its middle and its radii. */
export const ROCK: { middle: Vec3; radii: Vec3 } = {
  middle: [0, -0.45, 0],
  radii: [0.52, 0.19, 0.52],
};
/** How see-through a crystal is. */
const CLEAR = 0.86;
/** Small crystals per project at least and beside each folder's crystal. */
const SPROUTS = 26;

/** The rock's height at `radius` from the middle. */
export function rockTop(radius: number): number {
  const share = Math.min(1, radius / ROCK.radii[0]);
  return ROCK.middle[1] + ROCK.radii[1] * Math.sqrt(1 - share ** 3.3) * 0.94;
}

export function cutEdges(random: () => number): number[] {
  return Array.from({ length: 6 }, () => 0.86 + random() * 0.26);
}

/** How long a crystal's point is. */
export function pointLength(crystal: Crystal): number {
  return Math.min(crystal.length * 0.35, crystal.width * 2.1);
}

/** A place on edge `edge` (0 to 5), `share` of the way from the foot (0) to the shoulder (1). */
export function edgePoint(crystal: Crystal, edge: number, share: number, off = 0): Vec3 {
  const [a, b] = frameOf(crystal.direction);
  const far = (crystal.length - pointLength(crystal)) * share;
  const wide = crystal.width * (crystal.edges[edge] ?? 1) * (0.8 + 0.2 * share) + off;
  const turn = (edge / 6) * TAU;
  const at = along(crystal.foot, crystal.direction, far);
  return along(along(at, a, Math.cos(turn) * wide), b, Math.sin(turn) * wide);
}

export function apexOf(crystal: Crystal, off = 0): Vec3 {
  return along(crystal.foot, crystal.direction, crystal.length + off);
}

function cut(mesh: MeshBuilder, crystal: Crystal): void {
  const heart = along(crystal.foot, crystal.direction, crystal.length * 0.5);
  const apex = apexOf(crystal);
  for (let edge = 0; edge < 6; edge += 1) {
    const next = (edge + 1) % 6;
    const [low, lowNext] = [edgePoint(crystal, edge, 0), edgePoint(crystal, next, 0)];
    const [high, highNext] = [edgePoint(crystal, edge, 1), edgePoint(crystal, next, 1)];
    // Darker toward the rock, clear toward the point.
    facet(mesh, [low, lowNext, high], heart, [0.7, 0.7, 0]);
    facet(mesh, [lowNext, highNext, high], heart, [0.7, 0, 0]);
    facet(mesh, [high, highNext, apex], heart, [0.12, 0.12, 0]);
  }
}

export function crystalBody(crystals: readonly Crystal[], seed: string): BrainBody {
  const random = seededRandom(hashText(`${seed}\ncrystal-body`));
  const mesh = new MeshBuilder();
  mesh.use("stone");
  boulder(mesh, ROCK.middle, ROCK.radii, 8, 18, random);
  for (let stone = 0; stone < 7; stone += 1) {
    const turn = stone * GOLDEN + random();
    const size = 0.06 + random() * 0.07;
    const far = ROCK.radii[0] * (0.86 + random() * 0.18);
    const at: Vec3 = [Math.cos(turn) * far, -0.56 + random() * 0.03, Math.sin(turn) * far];
    boulder(mesh, at, [size, size * 0.75, size], 4, 8, random);
  }
  mesh.use("gem", CLEAR);
  for (const crystal of crystals) cut(mesh, crystal);
  const widest = Math.max(0.05, ...crystals.map((crystal) => crystal.width));
  for (let sprout = 0; sprout < SPROUTS; sprout += 1) {
    // Out of the rock all round, the longer the closer to the middle.
    const share = Math.sqrt((sprout + 0.5) / SPROUTS);
    const radius = ROCK.radii[0] * (0.28 + 0.6 * share);
    const turn = sprout * GOLDEN + random() * 0.4;
    const lean = 0.35 + share * 0.75 + (random() - 0.5) * 0.3;
    const length = (0.1 + random() * 0.17) * (1.25 - share * 0.5);
    const direction = unit(
      Math.cos(turn) * Math.sin(lean),
      Math.cos(lean),
      Math.sin(turn) * Math.sin(lean),
    );
    const foot: Vec3 = [Math.cos(turn) * radius, rockTop(radius) - 0.03, Math.sin(turn) * radius];
    cut(mesh, {
      foot: mix(foot, ROCK.middle, 0.04),
      direction,
      length: length + 0.03,
      width: Math.min(widest * 0.75, length * (0.13 + random() * 0.07)),
      edges: cutEdges(random),
    });
  }
  return mesh.build({ solid: false, ties: 0, links: 0.55 });
}
