import { describe, expect, it } from "vitest";

import {
  brainCounts,
  folderOf,
  otherEnd,
  parseBrainGraph,
  parseCssColor,
  searchNeurons,
  stepMatch,
  synapsesByNeuron,
} from "./brain";

const answer = {
  root: "C:\\work\\acme",
  repoRoot: "C:\\work\\acme",
  nodes: [
    { path: "", kind: "dir" },
    { path: "docs", kind: "dir" },
    { path: "README.md", kind: "note" },
    { path: "src", kind: "dir" },
    { path: "docs/plan.md", kind: "note" },
    { path: "src/cart.ts", kind: "file" },
  ],
  synapses: [
    { from: 2, to: 4, kind: "link", weight: 2 },
    { from: 4, to: 5, kind: "together", weight: 3 },
  ],
  truncated: false,
};

describe("parseBrainGraph", () => {
  it("keeps the time a file last changed and ignores anything else", () => {
    const graph = parseBrainGraph({
      ...answer,
      nodes: [
        { path: "", kind: "dir", time: 5 },
        { path: "docs", kind: "dir", time: 1_700_000_000 },
        { path: "README.md", kind: "note", time: 1_700_000_100 },
        { path: "src", kind: "dir" },
        { path: "docs/plan.md", kind: "note", time: -3 },
        { path: "src/cart.ts", kind: "file", time: "yesterday" },
      ],
    });
    expect(graph?.neurons.map((neuron) => neuron.time)).toEqual([
      null,
      null,
      1_700_000_100,
      null,
      null,
      null,
    ]);
    // A backend that sends no times at all still gives a graph.
    expect(parseBrainGraph(answer)?.neurons.every((neuron) => neuron.time === null)).toBe(true);
  });

  it("adds the folder synapses and names each neuron", () => {
    const graph = parseBrainGraph(answer);
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(graph.neurons.map((neuron) => [neuron.name, neuron.depth, neuron.parent])).toEqual([
      ["acme", 0, -1],
      ["docs", 1, 0],
      ["README.md", 1, 0],
      ["src", 1, 0],
      ["plan.md", 2, 1],
      ["cart.ts", 2, 3],
    ]);
    const tree = graph.synapses.filter((synapse) => synapse.kind === "tree");
    expect(tree.map((synapse) => [synapse.from, synapse.to])).toEqual([
      [0, 1],
      [0, 2],
      [0, 3],
      [1, 4],
      [3, 5],
    ]);
    expect(graph.synapses.filter((synapse) => synapse.kind !== "tree")).toEqual([
      { from: 2, to: 4, kind: "link", weight: 2 },
      { from: 4, to: 5, kind: "together", weight: 3 },
    ]);
    expect(brainCounts(graph)).toEqual({ files: 1, notes: 2, links: 2 });
  });

  it("drops neurons without their folder, doubles and synapses to them", () => {
    const graph = parseBrainGraph({
      root: "/home/a/p",
      repoRoot: null,
      nodes: [
        { path: "", kind: "dir" },
        { path: "lost/file.ts", kind: "file" },
        { path: "a.ts", kind: "file" },
        { path: "a.ts", kind: "note" },
        { path: "b.ts", kind: "weird" },
        { path: "c.md", kind: "note" },
      ],
      synapses: [
        { from: 1, to: 2, kind: "link", weight: 1 },
        { from: 2, to: 5, kind: "link", weight: 0 },
        { from: 2, to: 2, kind: "link", weight: 1 },
        { from: 2, to: 5, kind: "other", weight: 1 },
      ],
      truncated: true,
    });
    expect(graph?.neurons.map((neuron) => neuron.path)).toEqual(["", "a.ts", "c.md"]);
    expect(graph?.synapses.filter((synapse) => synapse.kind === "link")).toEqual([
      { from: 1, to: 2, kind: "link", weight: 1 },
    ]);
    expect(graph?.truncated).toBe(true);
    expect(graph?.repoRoot).toBeNull();
  });

  it("refuses answers that are no graph", () => {
    expect(parseBrainGraph(null)).toBeNull();
    expect(parseBrainGraph({ root: 1, nodes: [], synapses: [] })).toBeNull();
    expect(parseBrainGraph({ root: "x", nodes: [], synapses: [] })).toBeNull();
    // The first neuron must be the root.
    expect(
      parseBrainGraph({ root: "x", nodes: [{ path: "a", kind: "file" }], synapses: [] }),
    ).toBeNull();
  });
});

describe("synapses by neuron", () => {
  it("lists each synapse at both ends", () => {
    const synapses = [
      { from: 0, to: 1 },
      { from: 1, to: 2 },
    ];
    expect(synapsesByNeuron(3, synapses)).toEqual([[0], [0, 1], [1]]);
    expect(otherEnd({ from: 0, to: 1, kind: "tree", weight: 1 }, 1)).toBe(0);
  });
});

describe("searchNeurons", () => {
  const graph = parseBrainGraph(answer);
  const neurons = graph?.neurons ?? [];
  const paths = (query: string) => searchNeurons(neurons, query).map((i) => neurons[i]?.path);

  it("finds every word in the path, names before paths", () => {
    expect(paths("plan")).toEqual(["docs/plan.md"]);
    // The folder named "docs" is the best match for "docs", before the files inside it.
    expect(paths("DOCS")).toEqual(["docs", "docs/plan.md"]);
    expect(paths("src cart")).toEqual(["src/cart.ts"]);
    expect(paths("  ")).toEqual([]);
    expect(paths("missing")).toEqual([]);
  });

  it("ranks the name itself, then a name that starts with the query, then one that holds it", () => {
    const shop = parseBrainGraph({
      root: "C:\\work\\shop",
      repoRoot: null,
      nodes: [
        { path: "", kind: "dir" },
        { path: "cart", kind: "dir" },
        { path: "cart/minicart.ts", kind: "file" },
        { path: "cart/cart.test.ts", kind: "file" },
        { path: "cart/cart.ts", kind: "file" },
        { path: "lib", kind: "dir" },
        { path: "lib/cart", kind: "dir" },
      ],
      synapses: [],
      truncated: false,
    });
    const all = shop?.neurons ?? [];
    const found = searchNeurons(all, "cart").map((i) => all[i]?.path);
    expect(found).toEqual([
      "cart/cart.ts",
      "cart",
      "lib/cart",
      "cart/cart.test.ts",
      "cart/minicart.ts",
    ]);
    // A file's whole name, extension and all, is as good as its name without it.
    expect(searchNeurons(all, "cart.test.ts").map((i) => all[i]?.path)).toEqual([
      "cart/cart.test.ts",
    ]);
  });

  it("names a neuron's folder", () => {
    expect(neurons.map(folderOf)).toEqual(["", "", "", "", "docs", "src"]);
  });
});

describe("stepMatch", () => {
  it("goes round the matches both ways and starts at the first", () => {
    expect(stepMatch(3, null, 1)).toBe(0);
    expect(stepMatch(3, null, -1)).toBe(2);
    expect(stepMatch(3, 0, 1)).toBe(1);
    expect(stepMatch(3, 2, 1)).toBe(0);
    expect(stepMatch(3, 0, -1)).toBe(2);
    expect(stepMatch(1, 0, 1)).toBe(0);
    expect(stepMatch(0, null, 1)).toBeNull();
  });
});

describe("parseCssColor", () => {
  it("reads the forms a browser computes", () => {
    expect(parseCssColor("rgb(255, 0, 51)")).toEqual([1, 0, 0.2]);
    expect(parseCssColor("rgba(0, 255, 0, 0.5)")).toEqual([0, 1, 0]);
    expect(parseCssColor("rgb(0 0 255 / 50%)")).toEqual([0, 0, 1]);
    expect(parseCssColor("color(srgb 0.5 0.25 1.2)")).toEqual([0.5, 0.25, 1]);
    expect(parseCssColor("#5aa9ff")).toEqual([0x5a / 255, 0xa9 / 255, 1]);
    expect(parseCssColor("var(--accent)")).toBeNull();
    expect(parseCssColor("")).toBeNull();
  });
});
