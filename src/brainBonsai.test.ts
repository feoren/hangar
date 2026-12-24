import { describe, expect, it } from "vitest";

import { parseBrainGraph } from "./brain";
import { growBonsai, mossAt, PADS, shareFiles, TRAY, trayEdge } from "./brainBonsai";
import { pointAt } from "./brainForms";

/** A project with as many files in each folder as `sizes` says, and `own` files at its top. */
function project(sizes: readonly number[], own = 0) {
  const nodes = [{ path: "", kind: "dir" }];
  for (const [folder, size] of sizes.entries()) {
    nodes.push({ path: `d${String(folder)}`, kind: "dir" });
    for (let file = 0; file < size; file += 1) {
      nodes.push({ path: `d${String(folder)}/f${String(file)}.ts`, kind: "file" });
    }
  }
  for (let file = 0; file < own; file += 1)
    nodes.push({ path: `own${String(file)}`, kind: "file" });
  const graph = parseBrainGraph({ root: "/b", repoRoot: null, nodes, synapses: [] });
  if (graph === null) throw new Error("no graph");
  return graph.neurons;
}

describe("the bonsai's pads", () => {
  it.each([
    ["an empty project", [], 0],
    ["one small folder", [3], 0],
    ["one huge folder", [1200], 0],
    ["many folders", Array.from({ length: 60 }, (_, index) => 1 + index), 0],
    ["one folder far bigger than the rest", [900, 4, 4, 4, 4, 4, 4, 4, 4], 5],
  ])("hold every file once, in a crown neither bare nor crowded: %s", (_, sizes, own) => {
    const neurons = project(sizes, own);
    const { pads, roots } = growBonsai(neurons, "/b");
    expect(pads.length).toBeGreaterThanOrEqual(PADS.least);
    expect(pads.length).toBeLessThanOrEqual(PADS.most);
    const held = [...pads.flatMap((pad) => pad.files), ...roots].sort((a, b) => a - b);
    const files = neurons.flatMap((neuron, index) => (neuron.kind === "dir" ? [] : [index]));
    expect(held).toEqual(files);
    expect(roots).toHaveLength(own);
  });

  it("splits a big folder between two of its folders where it can", () => {
    const nodes = [
      { path: "", kind: "dir" },
      { path: "a", kind: "dir" },
      ...["a/x", "a/y"].flatMap((path) => [
        { path, kind: "dir" },
        ...Array.from({ length: path === "a/x" ? 40 : 60 }, (_, index) => ({
          path: `${path}/f${String(index)}`,
          kind: "file",
        })),
      ]),
    ];
    const graph = parseBrainGraph({ root: "/b", repoRoot: null, nodes, synapses: [] });
    if (graph === null) throw new Error("no graph");
    const { neurons } = graph;
    const files = neurons.flatMap((neuron, index) => (neuron.kind === "dir" ? [] : [index]));
    files.sort((a, b) => (neurons[a]?.path ?? "").localeCompare(neurons[b]?.path ?? ""));
    for (const pad of shareFiles(neurons, [files])) {
      expect(new Set(pad.map((file) => neurons[file]?.parent)).size).toBeLessThanOrEqual(1);
    }
  });

  it("gives every folder of a deep chain a place of its own", () => {
    const parts = ["java", "com", "acme", "app", "core", "api"];
    const chain = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
    for (const others of [0, 12]) {
      const nodes = [
        { path: "", kind: "dir" },
        ...chain.map((path) => ({ path, kind: "dir" })),
        { path: `${chain[chain.length - 1] ?? ""}/a.ts`, kind: "file" },
        ...Array.from({ length: others }, (_, index) => ({
          path: `o${String(index)}`,
          kind: "dir",
        })),
        ...Array.from({ length: others }, (_, index) => ({
          path: `o${String(index)}/b.ts`,
          kind: "file",
        })),
      ];
      const graph = parseBrainGraph({ root: "/b", repoRoot: null, nodes, synapses: [] });
      if (graph === null) throw new Error("no graph");
      const { layout } = growBonsai(graph.neurons, "/b");
      const places = graph.neurons.flatMap((neuron, index) =>
        chain.includes(neuron.path) ? [pointAt(layout.positions, index)] : [],
      );
      for (const [index, a] of places.entries()) {
        for (const b of places.slice(index + 1)) {
          expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeGreaterThan(0.001);
        }
      }
    }
  });

  it("lays the project's own files on the moss, inside the tray", () => {
    const neurons = project([20, 20], 80);
    const { layout, roots } = growBonsai(neurons, "/b");
    for (const index of roots) {
      const [x, y, z] = pointAt(layout.positions, index);
      expect(y - mossAt(x, z)).toBeCloseTo(0.012, 4);
      const [ex, ez] = trayEdge(Math.atan2(z / TRAY.depth, x / TRAY.width), 0.95);
      expect(Math.hypot(x, z)).toBeLessThan(Math.hypot(ex, ez));
    }
  });
});
