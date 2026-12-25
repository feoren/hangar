// @vitest-environment happy-dom

// The controller across a switch of the drawing (ADR 0040, "Two drawings"): the new one takes up
// the person's view on the same canvas, and the old scene frees what it holds. The scenes are
// stand-ins, as there is no WebGL here.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseBrainGraph, type BrainGraph } from "./brain";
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

function open(
  kit: DrawingKit,
  view: KeptView | null = null,
  shape: BrainShape = "city",
  shown: BrainGraph | null = graph,
) {
  if (shown === null) throw new Error("no graph");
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
  const layout = kit.layoutShape(shape, shown.neurons, shown.synapses, "/p");
  const drawn = vi.spyOn(scene, "setGraph");
  controller.setGraph(shown, layout, palette, shape);
  const first = Array.from(drawn.mock.lastCall?.[1] ?? []);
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
  return { controller, scene, canvas, events, seen, drag, first };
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

describe("turning on its own", () => {
  /** Seconds of the loop, at 20 frames each. */
  function run(seconds: number): void {
    for (let step = 0; step < seconds * 20; step += 1) {
      vi.advanceTimersByTime(50);
      frame();
    }
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("goes round the shape at the chosen pace and stops when switched off", () => {
    const { controller, seen } = open(BODIES, null, "helix");
    controller.setMoving(true);
    run(5);
    const turned = (seconds: number) => {
      const before = seen().yaw;
      run(seconds);
      return seen().yaw - before;
    };
    const normal = turned(10);
    expect(normal).toBeGreaterThan(0.4);
    controller.setSpin({ on: true, pace: 3 });
    run(5);
    expect(turned(10) / normal).toBeCloseTo(3, 1);
    controller.setSpin({ on: false, pace: 3 });
    run(5);
    expect(turned(10)).toBe(0);
    controller.dispose();
  });

  it.each([
    ["bodies", BODIES],
    ["points", POINTS],
  ])("shows the galaxy (%s) from its first side after the camera went round a helix", (_, kit) => {
    if (graph === null) throw new Error("no graph");
    const galaxy = kit.layoutShape("galaxy", graph.neurons, graph.synapses, "/p");
    for (const zoomed of [false, true]) {
      for (const moving of [true, false]) {
        const { controller, canvas, seen } = open(kit, null, "helix");
        controller.setMoving(true);
        run(40);
        if (zoomed) canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
        controller.setMoving(moving);
        controller.setShape("galaxy", galaxy);
        run(5);
        const off = (seen().yaw - kit.camera.homeYaw("galaxy")) / (Math.PI * 2);
        // The last of the turn round the helix runs out: about one degree.
        expect(Math.abs(off - Math.round(off))).toBeLessThan(0.005);
        controller.dispose();
      }
    }
  });

  it("leaves the stars of the galaxy where they are when the project is read again", () => {
    if (graph === null) throw new Error("no graph");
    const paths = [...graph.neurons.map(({ path, kind }) => ({ path, kind }))];
    const more = parseBrainGraph({
      root: "/p",
      repoRoot: null,
      nodes: [...paths, { path: "src/new.ts", kind: "file" }],
      synapses: [],
    });
    if (more === null) throw new Error("no graph");
    const { controller, scene } = open(BODIES, null, "galaxy");
    const drawn = vi.spyOn(scene, "setGraph");
    const palette = readPalette(document.body, true, BODIES.halo, () => null);
    const positions = () => Float32Array.from(drawn.mock.lastCall?.[1] ?? []);
    const layout = (of: BrainGraph) => BODIES.layoutShape("galaxy", of.neurons, of.synapses, "/p");
    controller.setMoving(true);
    run(60);
    controller.setGraph(graph, layout(graph), palette, "galaxy");
    const before = positions();
    controller.setGraph(more, layout(more), palette, "galaxy");
    const after = positions();
    const moved = graph.neurons
      .map((neuron, index) => {
        const now = more.neurons.findIndex(({ path }) => path === neuron.path);
        const off = [0, 1, 2].map(
          (axis) => (after[now * 3 + axis] ?? 9) - (before[index * 3 + axis] ?? 0),
        );
        return Math.hypot(...off);
      })
      .sort((a, b) => a - b);
    expect(moved[Math.floor(moved.length / 2)]).toBeLessThan(0.05);
    controller.dispose();
  });

  it("leaves them there too when the drawing changes after that", () => {
    if (graph === null) throw new Error("no graph");
    const more = parseBrainGraph({
      root: "/p",
      repoRoot: null,
      nodes: [
        ...graph.neurons.map(({ path, kind }) => ({ path, kind })),
        ...Array.from({ length: 12 }, (_, index) => ({
          path: `src/new${String(index)}.ts`,
          kind: "file",
        })),
      ],
      synapses: [],
    });
    if (more === null) throw new Error("no graph");
    const { controller, scene } = open(BODIES, null, "galaxy");
    const drawn = vi.spyOn(scene, "setGraph");
    const palette = readPalette(document.body, true, BODIES.halo, () => null);
    controller.setMoving(true);
    run(60);
    const laid = BODIES.layoutShape("galaxy", more.neurons, more.synapses, "/p");
    controller.setGraph(more, laid, palette, "galaxy");
    const before = Array.from(drawn.mock.lastCall?.[1] ?? []);
    const next = open(BODIES, controller.view(), "galaxy", more);
    expect(before.length).toBe(more.neurons.length * 3);
    expect(next.first).toEqual(before);
    controller.dispose();
    next.controller.dispose();
  });

  it("turns the galaxy's disc, not the camera, and stops it too", () => {
    const { controller, seen, scene } = open(BODIES, null, "galaxy");
    const times: number[] = [];
    scene.setSpinTime = (time) => times.push(time);
    const last = () => times[times.length - 1] ?? 0;
    controller.setMoving(true);
    const yaw = seen().yaw;
    run(5);
    const from = last();
    run(10);
    expect(last() - from).toBeGreaterThan(9);
    expect(seen().yaw).toBe(yaw);
    controller.setSpin({ on: false, pace: 1 });
    run(5);
    const stopped = last();
    run(5);
    expect(last()).toBe(stopped);
    controller.dispose();
  });
});
