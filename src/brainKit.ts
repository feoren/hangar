// What a drawing of the second brain (ADR 0040, "Two drawings") brings along, behind one small
// interface: where the neurons, the cores and the dust sit, the scene that draws them, how the
// camera frames a shape, and a few sizes. The loop (brainController.ts) and the view
// (BrainView.tsx) know only this interface; `loadDrawing` is the one place that turns the setting
// into code, and it loads only the drawing that is asked for.

import type { Neuron, Synapse } from "./brain";
import type { BrainDrawing } from "./brainDrawing";
import type { BendRule } from "./brainGlide";
import type { BrainLayout, Vec3 } from "./brainLayout";
import type { BrainShape } from "./brainShape";
import type { BrainStage } from "./brainStage";

/** Where the camera looks (a height on the vertical axis) and from how far. */
export interface Framing {
  middle: number;
  distance: number;
}

/** What the camera has to fit: a shape with its layout, its cores and the dust it draws. */
export interface Subject {
  shape: BrainShape;
  layout: BrainLayout;
  cores: readonly Vec3[];
  dust: Float32Array;
}

export interface DrawingKit {
  readonly name: BrainDrawing;
  /** The neurons' places in a shape; the same input always gives the same ones. */
  layoutShape: (
    shape: BrainShape,
    neurons: readonly Neuron[],
    synapses: readonly Synapse[],
    seed: string,
  ) => BrainLayout;
  shapeCores: (shape: BrainShape, count: number) => Vec3[];
  shapeDust: (shape: BrainShape) => Float32Array;
  bendFor: (shape: BrainShape) => BendRule;
  /** The scene on a canvas; `null` when WebGL2 is not there. */
  createStage: (canvas: HTMLCanvasElement) => BrainStage | null;
  camera: {
    /** The side and the height a shape is first seen from. */
    homeYaw: (shape: BrainShape) => number;
    homePitch: (shape: BrainShape) => number;
    lowestPitch: (shape: BrainShape, limit: number) => number;
    /** How the camera frames the subject in a view of an aspect (width to height). */
    frame: (subject: Subject, mini: boolean) => (aspect: number) => Framing;
    /** The nearest the person may zoom in. */
    closest: number;
    /** Another shape brings its own first view; otherwise the camera stays where it is. */
    turnsToShape: boolean;
    /** What the person looks at is sharp and the rest softer: the scene reads `Camera.focus`. */
    depthOfField: boolean;
  };
  /** Diameters in brain units; `orbit`: how far from its core a sub-agent circles. */
  sizes: { core: number; satellite: number; orbit: number; spark: number; sparkStep: number };
  /** How far the cores are on their way at `t` (0 to 1) of a glide into another shape. */
  coresAt: (t: number) => number;
  /** Where several neurons lie under the pointer: how much more a near one counts than a far one. */
  nearness: number;
  /** The names of the top folders stand beside the shape. */
  names: boolean;
  /** The halo round each point in the standard design. */
  halo: { dark: number; light: number };
}

const LOADERS: Record<BrainDrawing, () => Promise<DrawingKit>> = {
  bodies: () => import("./brainBodies").then((module) => module.BODIES),
  points: () => import("./brainPoints").then((module) => module.POINTS),
};

/** The code of a drawing, loaded on first use. */
export function loadDrawing(name: BrainDrawing): Promise<DrawingKit> {
  return LOADERS[name]();
}
