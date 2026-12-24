// The galaxy and the nebula of the second brain as soft gas (ADR 0040, "Bodies"): puffs of cloud
// instead of a mesh. The galaxy's puffs circle a glowing bulge, each at the speed of its distance,
// and crowd in the spiral arms; the nebula gathers layered clouds round the project's own neurons,
// hot in the middle and cool at the edge. Pure and deterministic; tested in brainShapes.test.ts.

import type { Neuron } from "./brain";
import { bell, GALAXY_DISC, galaxyReach, GOLDEN, pointAt, TAU } from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { wavePoint } from "./brainOrbits";
import { gasOf, PUFF_REACH, type BrainBody, type Material, type Puff } from "./brainMesh";

const NO_MESH = { vertices: new Float32Array(0), indices: new Uint32Array(0) } as const;

/** Puffs of the disc. */
const DISC_PUFFS = 230;

/** The galaxy's gas, the same for every project; its neurons are the stars in it. */
export function galaxyBody(): BrainBody {
  const random = seededRandom(hashText("hangar-galaxy-gas"));
  const normal = GALAXY_DISC.axis;
  const puffs: Puff[] = [];
  // Every puff runs on its own orbit like the stars, the inner ones the fastest; the arms are where
  // they crowd, and they light up there (brainShaders.ts GAS_VS).
  for (let index = 0; index < DISC_PUFFS; index += 1) {
    const u = (index + 0.5) / DISC_PUFFS;
    const r = galaxyReach(u) * 0.95;
    const material: Material =
      r < 0.2 ? "sun" : r < 0.34 ? "bloom" : index % 3 === 0 ? "gem" : "sea";
    puffs.push({
      at: wavePoint(GALAXY_DISC, r, index * GOLDEN, 0),
      radius: 0.085 + 0.075 * u,
      material,
      density: 0.75 - 0.2 * u,
      turn: random() * TAU,
      normal,
    });
    // Now and then a knot where new stars are born.
    if (index % 9 === 4) {
      const at = wavePoint(GALAXY_DISC, r, random() * TAU, 0);
      puffs.push({ at, radius: 0.045, material: "warm", density: 0.6, turn: 0, normal });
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
  return {
    ...NO_MESH,
    solid: false,
    ties: 0.12,
    links: 0.25,
    dust: 0.9,
    disc: GALAXY_DISC,
    gas: gasOf(puffs),
  };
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
