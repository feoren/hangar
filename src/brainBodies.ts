// The second brain drawn with bodies (ADR 0040, "Bodies"): every shape is a digital model that
// carries its neurons. Loaded on demand (brainKit.ts).

import { ease, FLY_SECONDS } from "./brainCamera";
import { extentOf, FILL, frameExtent, homePitch, homeYaw, lowestPitch } from "./brainFit";
import { MORPH_SECONDS } from "./brainGlide";
import type { DrawingKit } from "./brainKit";
import { BrainScene } from "./brainRender";
import { bendFor, layoutShape, shapeCores, shapeDust } from "./brainShapes";

/** The minimap looks a little closer: the shape fills its small frame. */
const MINI_FILL = 1;

export const BODIES: DrawingKit = {
  name: "bodies",
  layoutShape,
  shapeCores,
  shapeDust,
  bendFor,
  createStage: (canvas) => BrainScene.create(canvas),
  camera: {
    homeYaw,
    homePitch,
    lowestPitch,
    frame: ({ shape, layout, cores, dust }, mini) => {
      const extent = extentOf(layout, cores, layout.body === undefined ? dust : null);
      return (aspect) => frameExtent(extent, aspect, homePitch(shape), mini ? MINI_FILL : FILL);
    },
    closest: 1.2,
    turnsToShape: true,
    depthOfField: false,
  },
  sizes: { core: 0.085, satellite: 0.026, orbit: 0.072, spark: 0.032, sparkStep: 0.006 },
  // In step with the camera's flight to the new shape, so they never leave the view on the way.
  coresAt: (t) => ease(Math.min(1, (t * MORPH_SECONDS) / FLY_SECONDS)),
  nearness: 8,
  names: true,
  halo: { dark: 0.5, light: 0.16 },
};
