// The shapes of the second brain drawn as points of light (ADR 0040, "Two drawings"): which layout,
// cores and dust each takes, how the camera frames it, and its still picture for the settings. The
// layouts live in brainPointsForms.ts, brainPointsBuilt.ts, brainPointsLiving.ts and
// brainPointsSky.ts; the galaxy, the nebula, the arcs and the frame are the bodies' as well. Pure,
// tested in brainPointsShapes.test.ts.

import type { Neuron, Synapse } from "./brain";
import { bonsaiSpecks, growBonsai, treeCores, treeDust } from "./brainBonsai";
import { dustArray, dustOf, keepInside } from "./brainFormParts";
import {
  galaxyCores,
  galaxyDust,
  layoutGalaxy,
  layoutNebula,
  nebulaCores,
  nebulaDust,
  sphereDust,
  DUST_COUNT,
  type Dust,
} from "./brainForms";
import { helixCores, helixDust, layoutHelix } from "./brainHelix";
import { dustPoints, layoutBrain, type BrainLayout, type Vec3 } from "./brainLayout";
import {
  atomCores,
  atomDust,
  cityCores,
  cityDust,
  crystalCores,
  crystalDust,
  layoutAtom,
  layoutCity,
  layoutCrystal,
} from "./brainPointsBuilt";
import { brainCores, layoutSphere, POINTS_BRAIN, sphereCores } from "./brainPointsForms";
import {
  coralCores,
  coralDust,
  layoutCoral,
  layoutMycelium,
  layoutSwarm,
  myceliumCores,
  myceliumDust,
  swarmCores,
  swarmDust,
} from "./brainPointsLiving";
import {
  constellationsCores,
  constellationsDust,
  layoutConstellations,
  layoutSolar,
  solarCores,
  solarDust,
} from "./brainPointsSky";
import type { BrainShape } from "./brainShape";

/** From the side and a little above, the view that reads as a brain at once; every shape's first. */
export const HOME_YAW = 1.2;
export const HOME_PITCH = 0.16;

/** The view's width to height from which the brain fits from front to back at its distance. */
const FIT_ASPECT = 1.45;

/**
 * How far the camera may stand back to fit the whole brain, apart from how far the person may zoom
 * out: a narrow pane of the split view (ADR 0044, about 0.42 wide to high in three columns) needs
 * about 8.5, and down to the narrowest aspect `fitDistance` counts with (0.3) at most 11.9.
 */
export const FIT_MAX = 12;

/**
 * How far the camera stands so the whole brain fits a view of `aspect`: `base` for a wide view,
 * further back for a narrow one (the brain is longer than high), never beyond `max`.
 */
export function fitDistance(base: number, aspect: number, max: number = FIT_MAX): number {
  if (aspect >= FIT_ASPECT) return base;
  return Math.min(max, (base * FIT_ASPECT) / Math.max(0.3, aspect));
}

/**
 * How much further back the minimap's camera stands for each shape: it looks closer than the big
 * view on purpose so the brain fills its small frame, but a galaxy's wide disc or a sphere would
 * be cut off at the same distance.
 */
export const MINI_SCALE: Record<BrainShape, number> = {
  brain: 1,
  galaxy: 1.2,
  tree: 1,
  sphere: 1.2,
  helix: 1.12,
  nebula: 1.04,
  city: 1.1,
  solar: 1.15,
  coral: 1.14,
  mycelium: 1.15,
  crystal: 1.08,
  constellations: 1.15,
  atom: 1.1,
  swarm: 1.08,
};

type Layouter = (
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
) => BrainLayout;

const LAYOUTS: Record<Exclude<BrainShape, "brain">, Layouter> = {
  galaxy: layoutGalaxy,
  // Without a body the dust draws the tree the files hang on.
  tree: (neurons, _synapses, seed) => {
    const bonsai = growBonsai(neurons, seed);
    const dust = dustArray(bonsaiSpecks(bonsai, DUST_COUNT, `${seed}\ntree-dust`));
    return { ...bonsai.layout, dust };
  },
  sphere: (neurons) => layoutSphere(neurons),
  helix: (neurons, _synapses, seed) => layoutHelix(neurons, seed),
  nebula: layoutNebula,
  city: layoutCity,
  solar: layoutSolar,
  coral: layoutCoral,
  mycelium: layoutMycelium,
  crystal: layoutCrystal,
  constellations: layoutConstellations,
  atom: layoutAtom,
  swarm: layoutSwarm,
};

/**
 * Lays out the neurons (in the order brain.ts keeps) in `shape`; `seed` (the project's folder)
 * makes each project's layout its own and stable. The same input always gives the same positions.
 */
export function layoutShape(
  shape: BrainShape,
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
): BrainLayout {
  if (shape === "brain") return layoutBrain(neurons, synapses, seed, POINTS_BRAIN);
  const layout = LAYOUTS[shape](neurons, synapses, seed);
  keepInside(layout);
  return layout;
}

const CORES: Record<BrainShape, (count: number) => Vec3[]> = {
  brain: brainCores,
  galaxy: galaxyCores,
  tree: treeCores,
  sphere: sphereCores,
  helix: helixCores,
  nebula: nebulaCores,
  city: cityCores,
  solar: solarCores,
  coral: coralCores,
  mycelium: myceliumCores,
  crystal: crystalCores,
  constellations: constellationsCores,
  atom: atomCores,
  swarm: swarmCores,
};

/** Where the cores of `count` sessions float in `shape`. */
export function shapeCores(shape: BrainShape, count: number): Vec3[] {
  return CORES[shape](count);
}

const DUSTS: Record<Exclude<BrainShape, "brain">, Dust> = {
  galaxy: galaxyDust,
  tree: treeDust,
  sphere: sphereDust,
  helix: helixDust,
  nebula: nebulaDust,
  city: cityDust,
  solar: solarDust,
  coral: coralDust,
  mycelium: myceliumDust,
  crystal: crystalDust,
  constellations: constellationsDust,
  atom: atomDust,
  swarm: swarmDust,
};

/** The dust of `shape`; shapes that draw it from the project use this one for the picture only. */
export const shapeDust = dustOf((shape, count) =>
  shape === "brain" ? dustPoints(count, POINTS_BRAIN) : DUSTS[shape](count),
);

export { arcOf as bendFor } from "./brainFormParts";

/** One speck of a shape's still picture: a place in a square from -1 to 1, a size and a depth. */
export interface PreviewSpeck {
  x: number;
  y: number;
  /** 0.4 to 1.6, relative to the others. */
  size: number;
  /** 0 far, 1 near. */
  depth: number;
}

/**
 * About `count` specks of the shape's dust seen from the big view's default side, far ones first,
 * for a small still picture in the settings (no second WebGL context). The same turn as the
 * camera's start.
 */
export function previewSpecks(shape: BrainShape, count: number = 260): PreviewSpeck[] {
  const dust = shapeDust(shape);
  const total = Math.floor(dust.length / 4);
  const step = Math.max(1, Math.floor(total / count));
  const [yaw, pitch] = [HOME_YAW, HOME_PITCH];
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const specks: PreviewSpeck[] = [];
  for (let index = 0; index < total; index += step) {
    const x = dust[index * 4] ?? 0;
    const y = dust[index * 4 + 1] ?? 0;
    const z = dust[index * 4 + 2] ?? 0;
    const across = cy * x + sy * z;
    const up = sp * sy * x + cp * y - sp * cy * z;
    const near = -cp * sy * x + sp * y + cp * cy * z;
    specks.push({
      x: across,
      y: -up,
      size: 0.4 + 1.2 * Math.min(1, Math.max(0, ((dust[index * 4 + 3] ?? 1) - 0.4) / 1.2)),
      depth: Math.min(1, Math.max(0, (near + 1) / 2)),
    });
  }
  return specks.sort((a, b) => a.depth - b.depth);
}
