import { describe, expect, it } from "vitest";

import { parseBrainGraph, type BrainGraph } from "./brain";
import { FIT_MAX, fitDistance, positionOf, type Vec3 } from "./brainLayout";
import { viewMatrix } from "./brainRender";
import {
  advanceMorph,
  blendBend,
  blendDust,
  blendPositions,
  BRAIN_SHAPES,
  bendFor,
  DUST_COUNT,
  layoutShape,
  MINI_SCALE,
  MORPH_SECONDS,
  parseBrainShape,
  previewSpecks,
  SHAPE_HEIGHT,
  SHAPE_RADIUS,
  shapeCores,
  shapeDust,
  type BrainShape,
} from "./brainShapes";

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
 * view is brainRender.ts's 38 degrees).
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

describe("shape names", () => {
  it("know six shapes and fall back to the brain for anything else", () => {
    expect(BRAIN_SHAPES).toEqual(["brain", "galaxy", "tree", "sphere", "helix", "nebula"]);
    for (const shape of BRAIN_SHAPES) expect(parseBrainShape(shape)).toBe(shape);
    for (const value of ["", "cube", 3, null, undefined, {}, "Galaxy"]) {
      expect(parseBrainShape(value)).toBe("brain");
    }
  });
});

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

describe("gliding from one shape into the next", () => {
  const from = new Float32Array([0, 0, 0, 1, 1, 1, -1, 0.5, 0.25, 0.2, 0.4, 0.6]);
  const to = new Float32Array([1, 2, 3, 1, 1, 1, 0, 0, 0, -0.2, -0.4, -0.6]);

  it("starts exactly at the old positions and ends exactly at the new ones", () => {
    const out = new Float32Array(from.length);
    blendPositions(from, to, 0, out);
    expect(Array.from(out)).toEqual(Array.from(from));
    blendPositions(from, to, 1, out);
    expect(Array.from(out)).toEqual(Array.from(to));
  });

  it("moves steadily and finitely in between", () => {
    const out = new Float32Array(from.length);
    let before = 0;
    for (let step = 0; step <= 20; step += 1) {
      blendPositions(from, to, step / 20, out);
      expect(Array.from(out).every((value) => Number.isFinite(value))).toBe(true);
      // The first neuron travels (0,0,0) to (1,2,3): its x never goes back.
      expect(out[0]).toBeGreaterThanOrEqual(before - 1e-6);
      before = out[0] ?? 0;
    }
  });

  it("blends dust and arcs the same way", () => {
    const a = new Float32Array([0, 0, 0, 1]);
    const b = new Float32Array([1, 1, 1, 3]);
    const out = new Float32Array(4);
    blendDust(a, b, 0, out);
    expect(Array.from(out)).toEqual([0, 0, 0, 1]);
    blendDust(a, b, 1, out);
    expect(Array.from(out)).toEqual([1, 1, 1, 3]);
    const rule = blendBend(bendFor("brain"), bendFor("sphere"), 0.5);
    const brain = bendFor("brain")("link", 0.5);
    const sphere = bendFor("sphere")("link", 0.5);
    expect(rule("link", 0.5)).toBeCloseTo((brain + sphere) / 2);
    expect(blendBend(bendFor("brain"), bendFor("tree"), 0)("link", 0.5)).toBeCloseTo(brain);
    expect(blendBend(bendFor("brain"), bendFor("tree"), 1)("link", 0.5)).toBeCloseTo(
      bendFor("tree")("link", 0.5),
    );
  });

  it("takes its time and never runs past the end", () => {
    expect(advanceMorph(0, 0)).toBe(0);
    expect(advanceMorph(0, MORPH_SECONDS / 2)).toBeCloseTo(0.5);
    expect(advanceMorph(0.9, 5)).toBe(1);
    expect(advanceMorph(0.3, -1)).toBeCloseTo(0.3);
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
