// The second brain drawn as points of light and fine lines (ADR 0040, "Two drawings"): the look it
// had before each shape got a body. Loaded on demand (brainKit.ts).

import type { DrawingKit } from "./brainKit";
import { PointsScene } from "./brainPointsRender";
import {
  bendFor,
  fitDistance,
  HOME_PITCH,
  HOME_YAW,
  MINI_SCALE,
  layoutShape,
  shapeCores,
  shapeDust,
} from "./brainPointsShapes";

/** The distance that shows a whole shape in a wide view. */
const DISTANCE = 2.45;
/** The minimap looks a little closer: the brain fills its small frame. */
const MINI_DISTANCE = 1.95;

export const POINTS: DrawingKit = {
  name: "points",
  layoutShape,
  shapeCores,
  shapeDust,
  bendFor,
  createStage: (canvas) => PointsScene.create(canvas),
  camera: {
    homeYaw: () => HOME_YAW,
    homePitch: () => HOME_PITCH,
    lowestPitch: (_shape, limit) => -limit,
    frame: ({ shape }, mini) => {
      const base = mini ? MINI_DISTANCE * MINI_SCALE[shape] : DISTANCE;
      return (aspect) => ({ middle: 0, distance: fitDistance(base, aspect) });
    },
    closest: 1.5,
    turnsToShape: false,
    depthOfField: true,
  },
  sizes: { core: 0.13, satellite: 0.05, orbit: 0.085, spark: 0.07, sparkStep: 0.013 },
  coresAt: (t) => t * t * (3 - 2 * t),
  nearness: 2,
  names: false,
  halo: { dark: 0.55, light: 0.14 },
};
