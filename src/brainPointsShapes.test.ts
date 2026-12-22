// The layouts of the points of light (ADR 0040, "Two drawings"): the rules they had before the
// shapes got bodies, kept so this drawing stays what it was.

import { describe, expect, it } from "vitest";

import { parseBrainGraph, type BrainGraph } from "./brain";
import { positionOf, shareOf, type Vec3 } from "./brainLayout";
import { cutLots } from "./brainPointsBuilt";
import { siblingSlots } from "./brainPointsLiving";
import { dodgeSwarm, moveInto, SWARM_CLEARING } from "./brainOrbits";
import { POINTS_BRAIN } from "./brainPointsForms";
import { treeOrder } from "./brainForms";
import { viewMatrix } from "./brainStage";
import { SHAPE_HEIGHT, SHAPE_RADIUS } from "./brainFormParts";
import { DUST_COUNT } from "./brainForms";
import {
  bendFor,
  FIT_MAX,
  fitDistance,
  layoutShape,
  MINI_SCALE,
  previewSpecks,
  shapeCores,
  shapeDust,
} from "./brainPointsShapes";
import { BRAIN_SHAPES, type BrainShape } from "./brainShape";

const FOLDERS = ["src", "docs", "tests", "tools", "src/ui", "src/ui/forms", "scripts", "notes"];

/** A project of about `files` files below a few folders, with notes, links and shared commits. */
function project(files: number, options: { times?: boolean; flat?: boolean } = {}): BrainGraph {
  const nodes: { path: string; kind: string; time?: number }[] = [{ path: "", kind: "dir" }];
  if (options.flat !== true) {
    for (const folder of FOLDERS) nodes.push({ path: folder, kind: "dir" });
  }
  nodes.push({ path: "README.md", kind: "note" }, { path: "package.json", kind: "file" });
  const count = nodes.length;
  for (let index = 0; index < files; index += 1) {
    const folder = options.flat === true ? "" : (FOLDERS[index % FOLDERS.length] ?? "src");
    const note = folder === "docs" || folder === "notes";
    const name = `f${String(index)}.${note ? "md" : "ts"}`;
    nodes.push({
      path: folder === "" ? name : `${folder}/${name}`,
      kind: note ? "note" : "file",
      ...(options.times === false ? {} : { time: 1_700_000_000 + ((index * 7919) % 10_000) * 60 }),
    });
  }
  const synapses = [];
  for (let index = count; index + 5 < nodes.length; index += 7) {
    synapses.push({ from: index, to: index + 5, kind: "link", weight: 1 });
  }
  for (let index = count; index + 3 < nodes.length; index += 5) {
    synapses.push({ from: index, to: index + 3, kind: "together", weight: 2 + (index % 4) });
  }
  const graph = parseBrainGraph({
    root: "C:\\p",
    repoRoot: null,
    nodes,
    synapses,
    truncated: false,
  });
  if (graph === null) throw new Error("no graph");
  return graph;
}

const layout = (shape: BrainShape, graph: BrainGraph, seed = "C:\\p") =>
  layoutShape(shape, graph.neurons, graph.synapses, seed);

/**
 * How far from the middle of a screen of `aspect` a point lands, 1 being the edge (the field of
 * view is brainStage.ts's 38 degrees).
 */
function reach(point: Vec3, yaw: number, distance: number, aspect: number): number {
  const view = viewMatrix({ yaw, pitch: 0.16, distance });
  const at = (index: number) => view[index] ?? 0;
  const x = at(0) * point[0] + at(4) * point[1] + at(8) * point[2] + at(12);
  const y = at(1) * point[0] + at(5) * point[1] + at(9) * point[2] + at(13);
  const z = at(2) * point[0] + at(6) * point[1] + at(10) * point[2] + at(14);
  const depth = -z;
  if (depth <= 0.05) return Infinity;
  const focal = 1 / Math.tan((38 * Math.PI) / 180 / 2);
  return Math.max(Math.abs((x * focal) / aspect / depth), Math.abs((y * focal) / depth));
}

describe.each(BRAIN_SHAPES)("the %s shape", (shape) => {
  it("is the same for the same project and changes with the project", () => {
    const graph = project(150);
    const a = layout(shape, graph);
    const b = layout(shape, graph);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(a.regions).toHaveLength(graph.neurons.length);
    if (shape !== "sphere" && shape !== "helix") {
      const other = layout(shape, graph, "D:\\q");
      expect(Array.from(other.positions)).not.toEqual(Array.from(a.positions));
    }
  });

  it("gives every neuron a finite place inside the frame", () => {
    for (const graph of [project(1), project(40), project(400), project(300, { flat: true })]) {
      const { positions } = layout(shape, graph);
      expect(positions).toHaveLength(graph.neurons.length * 3);
      for (let index = 0; index < graph.neurons.length; index += 1) {
        const point = positionOf(positions, index);
        expect(point.every((value) => Number.isFinite(value))).toBe(true);
        expect(Math.hypot(point[0], point[2])).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
        expect(Math.abs(point[1])).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
      }
    }
  });

  it("fits the view at the camera's distance, from every side", () => {
    const graph = project(400);
    const { positions } = layout(shape, graph);
    const things: Vec3[] = [...shapeCores(shape, 3)];
    for (let index = 0; index < graph.neurons.length; index += 1) {
      things.push(positionOf(positions, index));
    }
    const dust = shapeDust(shape);
    const haze: Vec3[] = [];
    for (let index = 0; index < DUST_COUNT; index += 3) {
      haze.push([dust[index * 4] ?? 0, dust[index * 4 + 1] ?? 0, dust[index * 4 + 2] ?? 0]);
    }
    // The big view shows everything whole; the minimap looks a little closer on purpose (the
    // brain itself reaches 1.04 there), so only the neurons are held to a loose limit.
    const worst = (points: Vec3[], base: number) => {
      let most = 0;
      // 0.35 and 0.5: narrow panes of the split view, such as one of three columns (ADR 0044).
      for (const aspect of [0.35, 0.5, 0.7, 1, 1.45, 2]) {
        const distance = fitDistance(base, aspect, FIT_MAX);
        for (let step = 0; step < 24; step += 1) {
          const yaw = (step / 24) * Math.PI * 2;
          for (const point of points) most = Math.max(most, reach(point, yaw, distance, aspect));
        }
      }
      return most;
    };
    expect(worst(things, 2.45)).toBeLessThanOrEqual(0.97);
    expect(worst(haze, 2.45)).toBeLessThanOrEqual(1);
    expect(worst(things, 1.95 * MINI_SCALE[shape])).toBeLessThanOrEqual(1.08);
  });

  it("handles a project of one neuron and an empty list", () => {
    const one = parseBrainGraph({
      root: "/x",
      repoRoot: null,
      nodes: [{ path: "", kind: "dir" }],
      synapses: [],
    });
    if (one === null) throw new Error("no graph");
    expect(layout(shape, one, "/x").positions).toHaveLength(3);
    expect(layoutShape(shape, [], [], "/x").positions).toHaveLength(0);
  });

  it("lays out 1500 neurons within the time budget", () => {
    const graph = project(1480);
    expect(graph.neurons.length).toBeGreaterThanOrEqual(1480);
    // Warm up, then take the best of a few runs so a busy machine does not fail the budget.
    layout(shape, graph);
    let best = Infinity;
    for (let run = 0; run < 3; run += 1) {
      const start = performance.now();
      layout(shape, graph);
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(300);
  });

  it("puts the cores inside the frame, apart from each other", () => {
    expect(shapeCores(shape, 0)).toEqual([]);
    const cores = shapeCores(shape, 5);
    expect(cores).toHaveLength(5);
    for (const core of cores) {
      expect(core.every((value) => Number.isFinite(value))).toBe(true);
      expect(Math.hypot(core[0], core[2])).toBeLessThan(SHAPE_RADIUS);
      expect(Math.abs(core[1])).toBeLessThan(SHAPE_HEIGHT);
    }
    for (const [index, core] of cores.entries()) {
      for (const other of cores.slice(index + 1)) {
        expect(
          Math.hypot(core[0] - other[0], core[1] - other[1], core[2] - other[2]),
        ).toBeGreaterThan(0.02);
      }
    }
  });

  it("has dust of a fixed count, finite and inside the frame", () => {
    const dust = shapeDust(shape);
    expect(dust).toHaveLength(DUST_COUNT * 4);
    expect(shapeDust(shape)).toBe(dust);
    for (let index = 0; index < DUST_COUNT; index += 1) {
      const x = dust[index * 4] ?? NaN;
      const y = dust[index * 4 + 1] ?? NaN;
      const z = dust[index * 4 + 2] ?? NaN;
      const scale = dust[index * 4 + 3] ?? NaN;
      expect([x, y, z, scale].every((value) => Number.isFinite(value))).toBe(true);
      expect(scale).toBeGreaterThan(0);
      expect(Math.hypot(x, z)).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
      expect(Math.abs(y)).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
    }
  });

  it("draws its own dust from the project, if any, inside the frame and the view", () => {
    for (const graph of [project(1), project(60), project(900)]) {
      const { dust } = layout(shape, graph);
      if (dust === undefined) continue;
      expect(dust).toHaveLength(DUST_COUNT * 4);
      const haze: Vec3[] = [];
      for (let index = 0; index < DUST_COUNT; index += 1) {
        const point: Vec3 = [
          dust[index * 4] ?? NaN,
          dust[index * 4 + 1] ?? NaN,
          dust[index * 4 + 2] ?? NaN,
        ];
        expect(
          [...point, dust[index * 4 + 3] ?? NaN].every((value) => Number.isFinite(value)),
        ).toBe(true);
        expect(dust[index * 4 + 3] ?? 0).toBeGreaterThan(0);
        expect(Math.hypot(point[0], point[2])).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
        expect(Math.abs(point[1])).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
        if (index % 3 === 0) haze.push(point);
      }
      let most = 0;
      for (const aspect of [0.5, 1, 1.45, 2]) {
        const distance = fitDistance(2.45, aspect, FIT_MAX);
        for (let step = 0; step < 12; step += 1) {
          const yaw = (step / 12) * Math.PI * 2;
          for (const point of haze) most = Math.max(most, reach(point, yaw, distance, aspect));
        }
      }
      expect(most).toBeLessThanOrEqual(1);
    }
  });

  it("bends every kind of synapse by a finite amount that keeps arcs in the frame", () => {
    const rule = bendFor(shape);
    for (const kind of ["tree", "link", "together", "thought"] as const) {
      for (const length of [0, 0.1, 0.5, 1, 1.6]) {
        const bend = rule(kind, length);
        expect(Number.isFinite(bend)).toBe(true);
        expect(bend).toBeLessThanOrEqual(0.6);
        expect(bend).toBeGreaterThanOrEqual(-2.4);
      }
    }
  });
});

describe("the brain of points", () => {
  it("keeps files in the thickness of the cortex and root files in the cerebellum", () => {
    const graph = project(240);
    const { positions, regions } = layout("brain", graph);
    for (const [index, neuron] of graph.neurons.entries()) {
      if (index === 0) continue;
      const region = regions[index] ?? 2;
      if (neuron.parent === 0 && neuron.kind !== "dir") {
        expect(region).toBe(0);
        continue;
      }
      expect(region === -1 || region === 1).toBe(true);
      const point = positionOf(positions, index);
      expect(point[0] * region).toBeGreaterThan(0);
      const share = shareOf(region, point, POINTS_BRAIN);
      if (neuron.kind === "dir") expect(share).toBeLessThanOrEqual(0.87);
      else {
        expect(share).toBeGreaterThanOrEqual(0.8 - 1e-3);
        expect(share).toBeLessThanOrEqual(1.02 + 1e-3);
      }
    }
  });

  it("floats the cores along the middle, inside the brain", () => {
    const cores = shapeCores("brain", 3);
    for (const core of cores) {
      expect(core[0]).toBe(0);
      expect(core[1]).toBeLessThan(0.3);
    }
    expect(cores[0]?.[2]).toBeGreaterThan(cores[2]?.[2] ?? 0);
    expect(shapeCores("brain", 0)).toEqual([]);
  });
});

describe("fitDistance", () => {
  it("keeps the distance in a wide view and steps back in a narrow one, up to the limit", () => {
    expect(fitDistance(2.45, 1.6, 4.6)).toBe(2.45);
    expect(fitDistance(2.45, 1.45, 4.6)).toBe(2.45);
    expect(fitDistance(2.45, 1.0, 4.6)).toBeCloseTo(2.45 * 1.45);
    expect(fitDistance(2.45, 0.2, 4.6)).toBe(4.6);
    // A pane of three columns (285 by 680 px) needs far more than the zoom allows.
    expect(fitDistance(2.45, 285 / 680, FIT_MAX)).toBeCloseTo((2.45 * 1.45) / (285 / 680));
    expect(fitDistance(2.45, 0.2, FIT_MAX)).toBeLessThanOrEqual(FIT_MAX);
  });
});

describe("bodies and motion", () => {
  it("has no body anywhere, and moves only the galaxy, the solar system and the atom", () => {
    const graph = project(120);
    for (const shape of BRAIN_SHAPES) {
      const laid = layout(shape, graph);
      expect(laid.body, shape).toBeUndefined();
      expect(laid.scales, shape).toBeUndefined();
      const moves = ["galaxy", "solar", "atom"].includes(shape);
      expect(laid.motion !== undefined, shape).toBe(moves);
      if (laid.motion === undefined) continue;
      const out = new Float32Array(laid.positions.length);
      for (const time of [7, 600, 86_400]) {
        moveInto(laid.motion, laid.positions, time, out);
        for (let index = 0; index < graph.neurons.length; index += 1) {
          const [x, y, z] = positionOf(out, index);
          expect(Math.hypot(x, z)).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
          expect(Math.abs(y)).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
        }
      }
    }
  });
});

describe("siblingSlots", () => {
  it("numbers each parent's folders or files in tree order, and counts them", () => {
    const { neurons } = project(60);
    const order = treeOrder(neurons);
    const folders = siblingSlots(neurons, order, (kind) => kind === "dir");
    const files = siblingSlots(neurons, order, (kind) => kind !== "dir");
    for (const [parent, children] of order.children.entries()) {
      const mine = (want: boolean) =>
        children.filter((child) => (neurons[child]?.kind === "dir") === want);
      expect(folders.size[parent]).toBe(mine(true).length);
      expect(files.size[parent]).toBe(mine(false).length);
      for (const [place, child] of mine(false).entries()) expect(files.slot[child]).toBe(place);
    }
  });
});

describe("what each shape shows", () => {
  it("puts the root files of a galaxy in the core and keeps folders on their arms", () => {
    const graph = project(300);
    const { positions } = layout("galaxy", graph);
    for (const [index, neuron] of graph.neurons.entries()) {
      if (neuron.parent === 0 && neuron.kind !== "dir") {
        expect(Math.hypot(...positionOf(positions, index))).toBeLessThan(0.3);
      }
    }
  });

  it("keeps every file of a sphere on one shell and its folders inside", () => {
    const graph = project(300);
    const { positions } = layout("sphere", graph);
    const radii = graph.neurons.map((_, index) => Math.hypot(...positionOf(positions, index)));
    for (const [index, neuron] of graph.neurons.entries()) {
      if (neuron.kind === "dir") expect(radii[index]).toBeLessThan(0.72);
      else expect(radii[index]).toBeCloseTo(0.72, 3);
    }
    expect(radii[0]).toBe(0);
    // Cores lie inside the shell.
    for (const core of shapeCores("sphere", 4)) expect(Math.hypot(...core)).toBeLessThan(0.3);
  });

  it("orders a helix by time, the oldest below, files without a time at the very bottom", () => {
    const graph = project(200);
    const times = graph.neurons.map((neuron) => neuron.time);
    const { positions } = layout("helix", graph);
    const files = graph.neurons
      .map((neuron, index) => ({ neuron, index }))
      .filter(({ neuron }) => neuron.kind !== "dir");
    // On the way up the time never falls much: compare each file with a far newer one.
    for (const a of files) {
      for (const b of files) {
        const ta = times[a.index];
        const tb = times[b.index];
        if (ta === null || tb === null || ta === undefined || tb === undefined) continue;
        if (tb - ta > 3_000_000) {
          expect(positionOf(positions, b.index)[1]).toBeGreaterThan(
            positionOf(positions, a.index)[1] - 0.06,
          );
        }
      }
    }
    const without = project(120, { times: false });
    const mixed = parseBrainGraph({
      root: "C:\\p",
      repoRoot: null,
      nodes: without.neurons.map((neuron, index) => ({
        path: neuron.path,
        kind: neuron.kind,
        ...(index % 3 === 0 && neuron.kind !== "dir" ? { time: 1_700_000_000 + index } : {}),
      })),
      synapses: [],
    });
    if (mixed === null) throw new Error("no graph");
    const spots = layout("helix", mixed).positions;
    const lowest = mixed.neurons
      .map((neuron, index) => ({ neuron, y: positionOf(spots, index)[1] }))
      .filter(({ neuron }) => neuron.kind !== "dir" && neuron.time === null);
    const highest = mixed.neurons
      .map((neuron, index) => ({ neuron, y: positionOf(spots, index)[1] }))
      .filter(({ neuron }) => neuron.kind !== "dir" && neuron.time !== null);
    const meanOf = (list: { y: number }[]) => list.reduce((sum, { y }) => sum + y, 0) / list.length;
    expect(meanOf(lowest)).toBeLessThan(meanOf(highest));
    // The sessions sit at the top, where the present is.
    expect(shapeCores("helix", 1)[0]?.[1]).toBeGreaterThan(0.5);
  });

  it("keeps a nebula finite and quick for many files in one deep folder", () => {
    // Found in review: 1480 files in one folder below a chain of 11 folders, no synapses. The
    // folder's 1480 tree springs pushed it past its files every round until the coordinates
    // overflowed (4476 of them NaN or Infinity) and the grid put everything in one cell (13 s).
    const chain = Array.from({ length: 11 }, (_, level) =>
      Array.from({ length: level + 1 }, (_, part) => `d${String(part)}`).join("/"),
    );
    for (const folder of ["d0", chain[chain.length - 1] ?? "d0"]) {
      const nodes = [
        { path: "", kind: "dir" },
        ...chain.map((path) => ({ path, kind: "dir" })),
        ...Array.from({ length: 1480 }, (_, index) => ({
          path: `${folder}/f${String(index)}.ts`,
          kind: "file",
        })),
      ];
      const graph = parseBrainGraph({ root: "C:\\p", repoRoot: null, nodes, synapses: [] });
      if (graph === null) throw new Error("no graph");
      const started = performance.now();
      const { positions } = layout("nebula", graph);
      const took = performance.now() - started;
      expect(Array.from(positions).filter((value) => !Number.isFinite(value))).toEqual([]);
      for (let index = 0; index < graph.neurons.length; index += 1) {
        const [x, y, z] = positionOf(positions, index);
        expect(Math.hypot(x, z)).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
        expect(Math.abs(y)).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
      }
      // Generous for a slow CI machine; the broken layout took seconds.
      expect(took).toBeLessThan(1500);
    }
  });

  it("parts neurons that start on the same spot in a nebula", () => {
    const nodes = [
      { path: "", kind: "dir" },
      { path: "a", kind: "dir" },
      ...Array.from({ length: 40 }, (_, index) => ({
        path: `a/f${String(index)}.ts`,
        kind: "file",
      })),
    ];
    const graph = parseBrainGraph({ root: "C:\\p", repoRoot: null, nodes, synapses: [] });
    if (graph === null) throw new Error("no graph");
    const { positions } = layout("nebula", graph);
    const spots = new Set<string>();
    for (let index = 2; index < graph.neurons.length; index += 1) {
      spots.add(
        positionOf(positions, index)
          .map((value) => value.toFixed(4))
          .join(","),
      );
    }
    expect(spots.size).toBe(graph.neurons.length - 2);
  });

  it("pulls files that change together closer in a nebula", () => {
    const graph = project(240);
    const crowd = layout("nebula", graph).positions;
    const without = parseBrainGraph({
      root: "C:\\p",
      repoRoot: null,
      nodes: graph.neurons.map((neuron) => ({ path: neuron.path, kind: neuron.kind })),
      synapses: [],
    });
    if (without === null) throw new Error("no graph");
    const apart = layout("nebula", without).positions;
    const together = graph.synapses.filter((synapse) => synapse.kind === "together");
    const mean = (positions: Float32Array) =>
      together.reduce((sum, { from, to }) => {
        const a = positionOf(positions, from);
        const b = positionOf(positions, to);
        return sum + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      }, 0) / together.length;
    expect(together.length).toBeGreaterThan(10);
    expect(mean(crowd)).toBeLessThan(mean(apart) * 0.8);
  });

  it("puts a tree's root files below its foot and its folders above", () => {
    const graph = project(300);
    const { positions } = layout("tree", graph);
    const foot = positionOf(positions, 0);
    for (const [index, neuron] of graph.neurons.entries()) {
      if (index === 0) continue;
      const point = positionOf(positions, index);
      if (neuron.parent === 0 && neuron.kind !== "dir")
        expect(point[1]).toBeLessThan(foot[1] + 0.02);
      if (neuron.kind === "dir") expect(point[1]).toBeGreaterThan(foot[1]);
    }
  });

  it("arcs over the surface of the sphere and straight along a tree's branches", () => {
    expect(bendFor("sphere")("link", 0.5)).toBeLessThan(0);
    expect(bendFor("sphere")("link", 1.2)).toBeLessThan(bendFor("sphere")("link", 0.3));
    expect(bendFor("tree")("tree", 0.2)).toBe(0);
    expect(bendFor("galaxy")("link", 0.8)).toBeGreaterThan(bendFor("galaxy")("tree", 0.8));
  });
});

describe("what the later shapes show", () => {
  const find = (graph: BrainGraph, path: string) =>
    graph.neurons.findIndex((neuron) => neuron.path === path);

  it("builds a city: folders on the ground, files as buildings, the most active the tallest", () => {
    const graph = project(200);
    const { positions } = layout("city", graph);
    const ground = positionOf(positions, find(graph, "src"))[1];
    for (const [index, neuron] of graph.neurons.entries()) {
      const y = positionOf(positions, index)[1];
      if (neuron.kind === "dir") expect(y).toBeCloseTo(ground, 5);
      else expect(y).toBeGreaterThan(ground + 0.01);
    }
    // The newest file of the project stands taller than the oldest.
    const files = graph.neurons
      .map((neuron, index) => ({ index, time: neuron.time }))
      .filter((entry): entry is { index: number; time: number } => entry.time !== null)
      .sort((a, b) => a.time - b.time);
    const oldest = positionOf(positions, files[0]?.index ?? 0)[1];
    const newest = positionOf(positions, files[files.length - 1]?.index ?? 0)[1];
    expect(newest).toBeGreaterThan(oldest);
  });

  it("cuts the city's ground into lots as large as their share, without overlaps", () => {
    const rect = { x: -1, z: -1, w: 2, d: 2 };
    const weights = [9, 5, 3, 3, 1, 1];
    const lots = cutLots(weights, rect);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    for (const [index, lot] of lots.entries()) {
      expect((lot.w * lot.d) / 4).toBeCloseTo((weights[index] ?? 0) / total, 6);
      expect(lot.x).toBeGreaterThanOrEqual(-1 - 1e-9);
      expect(lot.x + lot.w).toBeLessThanOrEqual(1 + 1e-9);
      for (const other of lots.slice(index + 1)) {
        const apart =
          lot.x + lot.w <= other.x + 1e-9 ||
          other.x + other.w <= lot.x + 1e-9 ||
          lot.z + lot.d <= other.z + 1e-9 ||
          other.z + other.d <= lot.z + 1e-9;
        expect(apart).toBe(true);
      }
    }
    expect(cutLots([], rect)).toEqual([]);
  });

  it("puts the most active folder of a solar system on the innermost orbit", () => {
    const nodes = [
      { path: "", kind: "dir" },
      { path: "old", kind: "dir" },
      { path: "old/a.ts", kind: "file", time: 1_000 },
      { path: "new", kind: "dir" },
      { path: "new/b.ts", kind: "file", time: 9_000 },
      { path: "mid", kind: "dir" },
      { path: "mid/c.ts", kind: "file", time: 5_000 },
    ];
    const graph = parseBrainGraph({ root: "/s", repoRoot: null, nodes, synapses: [] });
    if (graph === null) throw new Error("no graph");
    const { positions } = layout("solar", graph, "/s");
    const radius = (path: string) => Math.hypot(...positionOf(positions, find(graph, path)));
    expect(radius("new")).toBeLessThan(radius("mid"));
    expect(radius("mid")).toBeLessThan(radius("old"));
  });

  it("grows coral up from the floor, deeper folders higher", () => {
    const graph = project(300);
    const { positions } = layout("coral", graph);
    const floor = positionOf(positions, 0)[1];
    for (let index = 1; index < graph.neurons.length; index += 1) {
      expect(positionOf(positions, index)[1]).toBeGreaterThanOrEqual(floor - 1e-6);
    }
    expect(positionOf(positions, find(graph, "src/ui/forms"))[1]).toBeGreaterThan(
      positionOf(positions, find(graph, "src"))[1],
    );
  });

  it.each(["mycelium", "constellations"] as const)("keeps the %s flat", (shape) => {
    const graph = project(400);
    const { positions } = layout(shape, graph);
    // The plane leans about the z axis: measure the spread along its normal.
    let low = Infinity;
    let high = -Infinity;
    for (const tilt of [0.6, 0.62]) {
      const normal: Vec3 = [-Math.sin(tilt), Math.cos(tilt), 0];
      low = Infinity;
      high = -Infinity;
      for (let index = 0; index < graph.neurons.length; index += 1) {
        const [x, y, z] = positionOf(positions, index);
        const along = x * normal[0] + y * normal[1] + z * normal[2];
        low = Math.min(low, along);
        high = Math.max(high, along);
      }
      if (high - low < 0.25) break;
    }
    expect(high - low).toBeLessThan(0.25);
  });

  it("puts a crystal's files further out than their folder, at its column's tip", () => {
    const graph = project(200);
    const { positions } = layout("crystal", graph);
    for (const [index, neuron] of graph.neurons.entries()) {
      if (neuron.kind === "dir" || neuron.parent === 0) continue;
      const file = Math.hypot(...positionOf(positions, index));
      const folder = Math.hypot(...positionOf(positions, neuron.parent));
      expect(file).toBeGreaterThan(folder);
    }
  });

  it("keeps a constellation's stars closer together than to other figures", () => {
    const graph = project(160);
    const { positions } = layout("constellations", graph);
    const stars = (folder: string) =>
      graph.neurons
        .map((neuron, index) => ({ neuron, index }))
        .filter(
          ({ neuron }) =>
            neuron.kind !== "dir" && neuron.path.startsWith(`${folder}/`) && neuron.depth === 2,
        )
        .map(({ index }) => positionOf(positions, index));
    const middle = (points: Vec3[]): Vec3 => {
      const sum = points.reduce<[number, number, number]>(
        (acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]],
        [0, 0, 0],
      );
      return [sum[0] / points.length, sum[1] / points.length, sum[2] / points.length];
    };
    const a = stars("src");
    const b = stars("tests");
    const ca = middle(a);
    const cb = middle(b);
    const spread = Math.max(...a.map((p) => Math.hypot(p[0] - ca[0], p[1] - ca[1], p[2] - ca[2])));
    expect(Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2])).toBeGreaterThan(spread * 0.5);
  });

  it("puts an atom's own files in the nucleus and deeper neurons on outer shells", () => {
    const graph = project(200);
    const { positions } = layout("atom", graph);
    expect(Math.hypot(...positionOf(positions, find(graph, "package.json")))).toBeLessThan(0.12);
    const shell = (path: string) => Math.hypot(...positionOf(positions, find(graph, path)));
    expect(shell("src")).toBeLessThan(shell("src/ui"));
    expect(shell("src/ui")).toBeLessThan(shell("src/ui/forms"));
  });
});

describe("the swarm making room", () => {
  it("floats its cores inside the flock, so the flock parts round them", () => {
    const graph = project(400);
    const { positions } = layout("swarm", graph);
    const [core] = shapeCores("swarm", 1);
    if (core === undefined) throw new Error("no core");
    let near = 0;
    for (let index = 0; index < graph.neurons.length; index += 1) {
      const [x, y, z] = positionOf(positions, index);
      if (Math.hypot(x - core[0], y - core[1], z - core[2]) < SWARM_CLEARING) near += 1;
    }
    expect(near).toBeGreaterThan(0);
    const cleared = dodgeSwarm(positions, [core]);
    for (let index = 0; index < graph.neurons.length; index += 1) {
      const [x, y, z] = positionOf(cleared, index);
      expect(Math.hypot(x - core[0], y - core[1], z - core[2])).toBeGreaterThanOrEqual(
        SWARM_CLEARING * 0.8 - 1e-6,
      );
    }
  });
});

describe("the still pictures of the settings", () => {
  it.each(BRAIN_SHAPES)("show the %s as specks inside the square, far ones first", (shape) => {
    const specks = previewSpecks(shape);
    expect(specks.length).toBeGreaterThan(150);
    expect(specks.length).toBeLessThan(400);
    for (const speck of specks) {
      expect([speck.x, speck.y, speck.size, speck.depth].every((v) => Number.isFinite(v))).toBe(
        true,
      );
      expect(Math.abs(speck.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(speck.y)).toBeLessThanOrEqual(1);
      expect(speck.size).toBeGreaterThanOrEqual(0.4);
      expect(speck.size).toBeLessThanOrEqual(1.6);
    }
    const depths = specks.map((speck) => speck.depth);
    expect(depths).toEqual([...depths].sort((a, b) => a - b));
  });

  it("differ from shape to shape", () => {
    const sums = BRAIN_SHAPES.map((shape) =>
      previewSpecks(shape)
        .slice(0, 40)
        .reduce((sum, speck) => sum + speck.x * 3 + speck.y, 0),
    );
    expect(new Set(sums.map((sum) => sum.toFixed(4))).size).toBe(BRAIN_SHAPES.length);
  });
});
