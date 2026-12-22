// The galaxy and the nebula of the second brain as soft gas (ADR 0040, "Bodies"): puffs of cloud
// instead of a mesh. The galaxy's arms wind out of a glowing bulge with dark lanes of dust along
// their inner edges, and lie in the disc they turn with; the nebula gathers layered clouds round
// the project's own neurons, hot in the middle and cool at the edge. Pure and deterministic;
// tested in brainShapes.test.ts.

import type { Neuron } from "./brain";
import {
  armPoint,
  ARMS,
  bell,
  GALAXY_TILT,
  GOLDEN,
  pointAt,
  TAU,
  tiltGalaxy,
  turnZ,
} from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { gasOf, PUFF_REACH, type BrainBody, type Material, type Puff } from "./brainMesh";

const NO_MESH = { vertices: new Float32Array(0), indices: new Uint32Array(0) } as const;

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Puffs along one arm. */
const ARM_STEPS = 24;

/** The galaxy's gas, the same for every project; its neurons are the stars in it. */
export function galaxyBody(): BrainBody {
  const random = seededRandom(hashText("hangar-galaxy-gas"));
  const normal = turnZ([0, 1, 0], GALAXY_TILT);
  // The frame the shader lays a puff out in (brainShaders.ts GAS_VS), to turn it along its arm.
  const size = Math.hypot(normal[0], normal[1]);
  const right: Vec3 = [normal[1] / size, -normal[0] / size, 0];
  const up = cross(normal, right);
  const puffs: Puff[] = [];
  const onArm = (arm: number, t: number, aside: number, look: Omit<Puff, "at" | "turn">) => {
    const at = tiltGalaxy(armPoint(arm, t, aside, 0));
    const next = tiltGalaxy(armPoint(arm, t + 0.01, aside, 0));
    const along: Vec3 = [next[0] - at[0], next[1] - at[1], next[2] - at[2]];
    puffs.push({ at, turn: Math.atan2(dot(along, up), dot(along, right)), normal, ...look });
  };
  // The faint disc between the arms.
  for (let ring = 0; ring < 14; ring += 1) {
    const turn = ring * GOLDEN;
    const r = 0.16 + 0.4 * Math.sqrt(ring / 14);
    const at = tiltGalaxy([Math.cos(turn) * r, 0, Math.sin(turn) * r]);
    puffs.push({ at, radius: 0.34, material: "sea", density: 0.26, turn, normal });
  }
  for (let arm = 0; arm < ARMS; arm += 1) {
    for (let step = 0; step < ARM_STEPS; step += 1) {
      const t = (step + 0.5) / ARM_STEPS;
      const radius = 0.07 + 0.075 * t;
      const material: Material = t < 0.2 ? "sun" : t < 0.42 ? "bloom" : "sea";
      const density = 0.95 - 0.35 * t;
      onArm(arm, t, bell(random) * 0.012, { radius, material, density, stretch: 1.7 });
      // The bright ridge, and now and then a knot where new stars are born.
      onArm(arm, t, 0, {
        radius: radius * 0.5,
        material: t < 0.3 ? "sun" : "gem",
        density: 0.75 - 0.3 * t,
        stretch: 2.4,
      });
      if (step % 4 === 2) {
        onArm(arm, t, bell(random) * 0.03, { radius: 0.05, material: "warm", density: 0.85 });
      }
    }
  }
  // The dust lanes run along the arms' inner edges, over their light.
  for (let arm = 0; arm < ARMS; arm += 1) {
    for (let step = 3; step < 20; step += 1) {
      const t = step / 22;
      onArm(arm, t, -0.035 - 0.035 * t, {
        radius: 0.04 + 0.034 * t,
        material: "soil",
        density: -1.3 + 0.4 * t,
        stretch: 2.8,
      });
    }
  }
  // The bulge, a ball of old stars, seen alike from every side.
  for (const [radius, density] of [
    [0.62, 0.6],
    [0.5, 0.7],
    [0.38, 0.8],
    [0.3, 0.9],
    [0.22, 1],
    [0.16, 1],
  ] as const) {
    // A hair off the middle: each takes another piece of cloud.
    const at: Vec3 = [radius * 0.02, radius * 0.013, radius * 0.017];
    puffs.push({ at, radius, material: "sun", density, turn: radius * 9 });
  }
  return { ...NO_MESH, solid: false, ties: 0.25, dust: 0.7, gas: gasOf(puffs) };
}

/** Puffs that follow the project's neurons, and those every nebula has. */
const NEBULA_OWN = 64;
const NEBULA_BASE = 54;

/** What burns at a distance from the middle: hot at the heart, cool at the edge. */
function heatOf(r: number): Material {
  if (r < 0.2) return "sun";
  if (r < 0.34) return "warm";
  if (r < 0.56) return "bloom";
  return r < 0.72 ? "gem" : "sea";
}

export function nebulaBody(
  neurons: readonly Neuron[],
  positions: Float32Array,
  seed: string,
): BrainBody {
  const random = seededRandom(hashText(`${seed}\nnebula-gas`));
  const puffs: Puff[] = [];
  const add = (at: Vec3, radius: number, density: number) => {
    const r = Math.hypot(...at) + bell(random) * 0.09;
    // The frame is wider than high: what would leave it is drawn in.
    const wide = Math.hypot(at[0], at[2]);
    const keep = Math.min(1, (0.93 - radius * PUFF_REACH) / Math.max(1e-6, wide));
    const high = Math.max(0.05, 0.72 - radius * PUFF_REACH);
    const y = Math.max(-high, Math.min(high, at[1]));
    puffs.push({
      at: [at[0] * keep, y, at[2] * keep],
      radius,
      material: heatOf(r),
      density,
      turn: random() * TAU,
      stretch: 1.1 + 0.5 * random(),
    });
  };
  // Three arms of cloud wind out of the heart, so even a project of one file is a nebula.
  for (let index = 0; index < NEBULA_BASE; index += 1) {
    const u = (index + 0.5) / NEBULA_BASE;
    const turn = ((index % 3) * TAU) / 3 + 2.6 * u + bell(random) * 0.25;
    const r = 0.04 + 0.74 * u;
    add(
      [Math.cos(turn) * r, bell(random) * (0.3 - 0.16 * u), Math.sin(turn) * r],
      // Wisps at the ends, so the cloud thins out instead of stopping at an edge.
      (0.2 + 0.16 * random()) * (1.1 - 0.45 * u),
      0.5 - 0.1 * u,
    );
  }
  const step = Math.max(1, (neurons.length - 1) / NEBULA_OWN);
  for (let at = 1; at < neurons.length; at += step) {
    const point = pointAt(positions, Math.floor(at));
    const loose = 0.05;
    add(
      [
        point[0] + bell(random) * loose,
        point[1] + bell(random) * loose,
        point[2] + bell(random) * loose,
      ],
      0.13 + 0.14 * random(),
      0.34,
    );
  }
  // Dark clouds in front of the light give the gas its depth.
  for (let index = 0; index < 26; index += 1) {
    const turn = index * GOLDEN;
    const r = 0.16 + 0.5 * random();
    puffs.push({
      at: [Math.cos(turn) * r, bell(random) * 0.28, Math.sin(turn) * r],
      radius: 0.1 + 0.12 * random(),
      material: "soil",
      density: -0.95,
      turn: random() * TAU,
      stretch: 2,
    });
  }
  return { ...NO_MESH, solid: false, ties: 0.3, links: 0.7, dust: 0.35, gas: gasOf(puffs) };
}
