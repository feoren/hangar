import { describe, expect, it } from "vitest";

import { parseBrainGraph, type BrainGraph } from "./brain";
import {
  bendOf,
  CORE,
  CORTEX_INNER,
  CORTEX_OUTER,
  corePositions,
  curvePoint,
  FIT_MAX,
  fitDistance,
  hashText,
  layoutBrain,
  lobeDirections,
  positionOf,
  seededRandom,
  shareOf,
  surfaceDistance,
} from "./brainLayout";

/** A project with a few folders, notes linking each other and root files. */
function project(files: number): BrainGraph {
  const nodes: { path: string; kind: string }[] = [{ path: "", kind: "dir" }];
  for (const folder of ["src", "docs", "tests", "tools"]) nodes.push({ path: folder, kind: "dir" });
  nodes.push({ path: "src/ui", kind: "dir" });
  nodes.push({ path: "README.md", kind: "note" }, { path: "package.json", kind: "file" });
  for (let index = 0; index < files; index += 1) {
    const folder = ["src", "src/ui", "docs", "tests", "tools"][index % 5] ?? "src";
    const note = folder === "docs";
    nodes.push({
      path: `${folder}/f${String(index)}.${note ? "md" : "ts"}`,
      kind: note ? "note" : "file",
    });
  }
  const synapses = [];
  for (let index = 10; index + 5 < nodes.length; index += 7) {
    synapses.push({ from: index, to: index + 5, kind: "link", weight: 1 });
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

describe("seeded randomness", () => {
  it("repeats for the same seed and differs for another", () => {
    const a = seededRandom(hashText("acme"));
    const b = seededRandom(hashText("acme"));
    const c = seededRandom(hashText("other"));
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect([c(), c(), c()]).not.toEqual(first);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe("the brain's shape", () => {
  it("has a flat inner wall, so the hemispheres leave a fissure", () => {
    const outward = surfaceDistance(1, [1, 0, 0]);
    const inward = surfaceDistance(1, [-1, 0, 0]);
    expect(inward).toBeLessThan(outward * 0.75);
    // The inner wall stays right of the middle: the halves never touch.
    expect(0.3 - inward).toBeGreaterThan(0);
  });

  it("puts the lobes on the outer side of their hemisphere", () => {
    for (const side of [-1, 1] as const) {
      const directions = lobeDirections(6, side);
      expect(directions).toHaveLength(6);
      for (const d of directions) expect(d[0] * side).toBeGreaterThan(-0.16);
    }
    expect(lobeDirections(0, 1)).toEqual([]);
  });
});

describe("layoutBrain", () => {
  it("is the same for the same project and changes with the project", () => {
    const graph = project(60);
    const a = layoutBrain(graph.neurons, graph.synapses, "C:\\p");
    const b = layoutBrain(graph.neurons, graph.synapses, "C:\\p");
    const c = layoutBrain(graph.neurons, graph.synapses, "D:\\q");
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(Array.from(a.positions)).not.toEqual(Array.from(c.positions));
  });

  it("keeps files in the cortex, root files in the cerebellum and the root in the middle", () => {
    const graph = project(240);
    const layout = layoutBrain(graph.neurons, graph.synapses, "seed");
    expect(positionOf(layout.positions, 0)).toEqual(CORE.map((v) => Math.fround(v)));
    for (const [index, neuron] of graph.neurons.entries()) {
      const point = positionOf(layout.positions, index);
      expect(point.every((value) => Number.isFinite(value))).toBe(true);
      const region = layout.regions[index] ?? 2;
      if (index === 0) continue;
      if (neuron.parent === 0 && neuron.kind !== "dir") {
        expect(region).toBe(0);
        continue;
      }
      expect(region === -1 || region === 1).toBe(true);
      // Never across the middle.
      expect(point[0] * region).toBeGreaterThan(0);
      const share = shareOf(region, point);
      if (neuron.kind === "dir") expect(share).toBeLessThanOrEqual(0.87);
      else {
        expect(share).toBeGreaterThanOrEqual(CORTEX_INNER - 1e-3);
        expect(share).toBeLessThanOrEqual(CORTEX_OUTER + 1e-3);
      }
    }
  });

  it("balances the top folders over both hemispheres and keeps a folder's files together", () => {
    const graph = project(200);
    const layout = layoutBrain(graph.neurons, graph.synapses, "seed");
    const sides = graph.neurons
      .map((neuron, index) =>
        neuron.depth === 1 && neuron.kind === "dir" ? layout.regions[index] : null,
      )
      .filter((region) => region !== null);
    expect(sides).toContain(-1);
    expect(sides).toContain(1);
    // Every file shares its folder's hemisphere.
    for (const [index, neuron] of graph.neurons.entries()) {
      if (neuron.depth < 2) continue;
      expect(layout.regions[index]).toBe(layout.regions[neuron.parent]);
    }
  });

  it("handles a project of one neuron", () => {
    const graph = parseBrainGraph({
      root: "/x",
      repoRoot: null,
      nodes: [{ path: "", kind: "dir" }],
      synapses: [],
    });
    if (graph === null) throw new Error("no graph");
    const layout = layoutBrain(graph.neurons, graph.synapses, "/x");
    expect(layout.positions).toHaveLength(3);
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

describe("synapse arcs and cores", () => {
  it("start and end at the neurons and bend toward the middle", () => {
    const a = [0.6, 0.2, 0.5] as const;
    const b = [0.6, 0.2, -0.5] as const;
    expect(curvePoint(a, b, 0.4, 0)).toEqual([...a]);
    expect(curvePoint(a, b, 0.4, 1)).toEqual([...b]);
    const middle = curvePoint(a, b, bendOf("link", 1), 0.5);
    expect(Math.hypot(...middle)).toBeLessThan(Math.hypot(0.6, 0.2, 0));
    expect(bendOf("tree", 1)).toBeLessThan(bendOf("link", 1));
  });

  it("float the cores along the middle", () => {
    const cores = corePositions(3);
    expect(cores).toHaveLength(3);
    for (const core of cores) expect(core[0]).toBe(0);
    expect(cores[0]?.[2]).toBeGreaterThan(cores[2]?.[2] ?? 0);
    expect(corePositions(0)).toEqual([]);
  });
});
