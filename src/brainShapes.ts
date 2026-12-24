// The shapes the second brain can take (ADR 0040, "Shapes"). A shape decides only where the
// neurons, the cores and the dust sit, how the synapses arc and which body it has (brainMesh.ts);
// the synapses themselves, the impulses, the minimap and the live activity are the same in every
// shape. The brain keeps its own layout (brainLayout.ts); the galaxy, tree, sphere, helix and
// nebula live in brainForms.ts, the city, crystal and atom in brainFormsBuilt.ts, the coral reef,
// mycelium and swarm in brainFormsLiving.ts, the solar system and the constellations in
// brainFormsSky.ts. The drawing without bodies has its own (brainPointsShapes.ts). Pure, tested in
// brainShapes.test.ts.

import type { Neuron, Synapse } from "./brain";
import { brainBody } from "./brainBodyBrain";
import { galaxyBody, nebulaBody } from "./brainBodyGas";
import { globeBody, helixBody } from "./brainBodyGlobe";
import { treeBody } from "./brainBodyTree";
import { growBonsai, treeCores, treeDust } from "./brainBonsai";
import { helixCores, helixDust, layoutHelix } from "./brainHelix";
import { bodyReach, scaleBody } from "./brainMesh";
import { corePositions, dustPoints, layoutBrain, type BrainLayout, type Vec3 } from "./brainLayout";
import { arcOf, dustOf, keepInside } from "./brainFormParts";
import {
  galaxyCores,
  galaxyDust,
  layoutGalaxy,
  layoutNebula,
  layoutSphere,
  nebulaCores,
  nebulaDust,
  sphereCores,
  sphereDust,
  treeOrder,
  type Dust,
} from "./brainForms";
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
} from "./brainFormsBuilt";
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
} from "./brainFormsLiving";
import {
  constellationsCores,
  constellationsDust,
  layoutConstellations,
  layoutSolar,
  solarCores,
  solarDust,
} from "./brainFormsSky";
import type { BendRule } from "./brainGlide";
import type { BrainShape } from "./brainShape";

type Layouter = (
  neurons: readonly Neuron[],
  synapses: readonly Synapse[],
  seed: string,
) => BrainLayout;

const LAYOUTS: Record<Exclude<BrainShape, "brain">, Layouter> = {
  galaxy: (neurons, synapses, seed) => ({
    ...layoutGalaxy(neurons, synapses, seed),
    body: galaxyBody(),
  }),
  tree: (neurons, _synapses, seed) => {
    const bonsai = growBonsai(neurons, seed);
    return { ...bonsai.layout, body: treeBody(bonsai, seed) };
  },
  sphere: (neurons) => {
    const layout = layoutSphere(neurons);
    return { ...layout, body: globeBody(neurons, treeOrder(neurons).files, layout.positions) };
  },
  helix: (neurons, _synapses, seed) => ({
    ...layoutHelix(neurons, seed),
    body: helixBody(),
  }),
  nebula: (neurons, synapses, seed) => {
    const layout = layoutNebula(neurons, synapses, seed);
    return { ...layout, body: nebulaBody(neurons, layout.positions, seed) };
  },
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
  if (shape === "brain") return { ...layoutBrain(neurons, synapses, seed), body: brainBody() };
  const layout = LAYOUTS[shape](neurons, synapses, seed);
  const { body } = layout;
  const scale = keepInside(layout, body === undefined ? [] : bodyReach(body));
  if (body !== undefined && scale < 1) scaleBody(body, scale);
  return layout;
}

const CORES: Record<BrainShape, (count: number) => Vec3[]> = {
  brain: corePositions,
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

/** The dust of `shape`; shapes with a body or a dust of their own do not draw it. */
export const shapeDust = dustOf((shape, count) =>
  shape === "brain" ? dustPoints(count) : DUSTS[shape](count),
);

/** A link in the tree longer than this joins a root and the crown. */
const TRUNK_LINK = 0.8;

/** The arc of a synapse for `shape` (brainFormParts.ts `arcOf`), round the tree's own trunk. */
export function bendFor(shape: BrainShape): BendRule {
  const arc = arcOf(shape);
  if (shape !== "tree") return arc;
  return (kind, length) =>
    // From a root into the crown: through the trunk, like the sap, not in front of it.
    kind !== "tree" && kind !== "thought" && length > TRUNK_LINK ? 1.6 : arc(kind, length);
}
