// @vitest-environment happy-dom

// The controller across a switch of the drawing (ADR 0040, "Two drawings"): the new one takes up
// the person's view on the same canvas, and the old scene frees what it holds. The scenes are
// stand-ins, as there is no WebGL here.

import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseBrainGraph } from "./brain";
import { BODIES } from "./brainBodies";
import { BrainController, readPalette, type KeptView } from "./brainController";
import type { DrawingKit } from "./brainKit";
import { POINTS } from "./brainPoints";
import type { BrainShape } from "./brainShape";
import type { BrainStage, Camera } from "./brainStage";

const graph = parseBrainGraph({
  root: "/p",
  repoRoot: null,
  nodes: [
    { path: "", kind: "dir" },
    { path: "src", kind: "dir" },
    { path: "docs", kind: "dir" },
    ...Array.from({ length: 30 }, (_, index) => ({
      path: `${index % 2 === 0 ? "src" : "docs"}/f${String(index)}.ts`,
      kind: "file",
    })),
  ],
  synapses: [],
});

/** The frames asked for; the tests run them by hand. */
let frames: FrameRequestCallback[] = [];

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames[id - 1] = () => undefined;
  });
});

function frame(): void {
  for (const callback of frames.splice(0)) callback(performance.now());
}

function stage(): BrainStage & {
  cameras: Camera[];
  dispose: ReturnType<typeof vi.fn<() => void>>;
} {
  const cameras: Camera[] = [];
  return {
    cameras,
    mvp: new Float32Array(16),
    size: () => ({ width: 800, height: 500 }),
    resize: () => undefined,
    setBody: () => undefined,
    setGraph: () => undefined,
    moveNeurons: () => undefined,
    setSpinTime: () => undefined,
    setDustMotion: () => undefined,
    setFocus: () => undefined,
    setThoughts: () => undefined,
    render: (camera) => {
      cameras.push(camera);
    },
    dispose: vi.fn<() => void>(),
  };
}

function open(kit: DrawingKit, view: KeptView | null = null, shape: BrainShape = "city") {
  if (graph === null) throw new Error("no graph");
  const canvas = document.createElement("canvas");
  canvas.setPointerCapture = () => undefined;
  canvas.hasPointerCapture = () => false;
  const scene = stage();
  const events = {
    onHover: vi.fn(),
    onHoverMove: vi.fn(),
    onClick: vi.fn(),
    onSelectedMove: vi.fn(),
    onLabels: vi.fn(),
    onLost: vi.fn(),
  };
  const controller = BrainController.create(
    canvas,
    events,
    { ...kit, createStage: () => scene },
    { mini: false, view },
  );
  if (controller === null) throw new Error("no controller");
  const palette = readPalette(document.body, true, kit.halo, () => null);
  const layout = kit.layoutShape(shape, graph.neurons, graph.synapses, "/p");
  controller.setGraph(graph, layout, palette, shape);
  frame();
  const seen = (): Camera => {
    const camera = scene.cameras[scene.cameras.length - 1];
    if (camera === undefined) throw new Error("nothing drawn");
    return camera;
  };
  const drag = (button: number, dx: number, dy: number) => {
    const at = (type: string, x: number, y: number) =>
      canvas.dispatchEvent(
        new PointerEvent(type, { button, pointerId: 1, clientX: x, clientY: y }),
      );
    at("pointerdown", 100, 100);
    at("pointermove", 100 + dx, 100 + dy);
    at("pointerup", 100 + dx, 100 + dy);
    frame();
  };
  return { controller, scene, canvas, events, seen, drag };
}

describe("switching the drawing", () => {
  it("shows the first view of each drawing when nobody touched the camera", () => {
    const bodies = open(BODIES);
    expect(bodies.seen().pitch).toBeCloseTo(BODIES.camera.homePitch("city"));
    const points = open(POINTS, bodies.controller.view());
    expect(points.seen().pitch).toBeCloseTo(0.16);
    expect(points.seen().yaw).toBeCloseTo(1.2);
    expect(points.seen().distance).toBeCloseTo(2.45);
  });

  it("keeps the side, the height, the zoom and the shift the person chose", () => {
    const bodies = open(BODIES);
    bodies.drag(0, 90, 40);
    bodies.canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, cancelable: true }));
    bodies.drag(2, 30, 10);
    const before = bodies.seen();
    const points = open(POINTS, bodies.controller.view());
    const after = points.seen();
    expect(after.yaw).toBeCloseTo(before.yaw);
    expect(after.pitch).toBeCloseTo(before.pitch);
    expect(after.distance).toBeCloseTo(before.distance);
    expect(after.pan).toEqual(before.pan);
  });

  it("keeps the view within what the new drawing allows", () => {
    const points = open(POINTS);
    // From below the ground, where only the points may be seen from.
    points.drag(0, 0, -150);
    expect(points.seen().pitch).toBeLessThan(0);
    const bodies = open(BODIES, points.controller.view());
    expect(bodies.seen().pitch).toBeCloseTo(BODIES.camera.lowestPitch("city", 1.15));
  });

  it("frees the scene, stops the frames and lets go of the canvas", () => {
    const { controller, scene, canvas, events } = open(BODIES);
    controller.setMoving(true);
    controller.dispose();
    expect(scene.dispose).toHaveBeenCalledOnce();
    const drawn = scene.cameras.length;
    frame();
    expect(scene.cameras).toHaveLength(drawn);
    canvas.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 1 }));
    canvas.dispatchEvent(new PointerEvent("pointerup", { button: 0, pointerId: 1 }));
    expect(events.onClick).not.toHaveBeenCalled();
  });

  it("names folders beside the bodies only, and focuses by depth among the points only", () => {
    const bodies = open(BODIES);
    const points = open(POINTS);
    expect(bodies.events.onLabels).toHaveBeenCalled();
    expect(points.events.onLabels).not.toHaveBeenCalled();
    expect(bodies.seen().focus).toBeUndefined();
    expect(points.seen().focus).toBeCloseTo(points.seen().distance);
  });
});
