import { describe, expect, it } from "vitest";

import { parseBrainGraph, type BrainGraph } from "./brain";
import { DUST_COUNT, treeOrder } from "./brainForms";
import {
  activity,
  dustArray,
  linkCounts,
  newestBelow,
  packBall,
  shareOut,
  siblingSlots,
} from "./brainFormParts";

function graph(): BrainGraph {
  const value = parseBrainGraph({
    root: "/p",
    repoRoot: null,
    nodes: [
      { path: "", kind: "dir" },
      { path: "a", kind: "dir" },
      { path: "a/old.ts", kind: "file", time: 100 },
      { path: "a/new.ts", kind: "file", time: 900 },
      { path: "b", kind: "dir" },
      { path: "b/linked.md", kind: "note", time: 100 },
      { path: "b/plain.ts", kind: "file" },
    ],
    synapses: [
      { from: 5, to: 2, kind: "link", weight: 1 },
      { from: 5, to: 3, kind: "together", weight: 2 },
    ],
  });
  if (value === null) throw new Error("no graph");
  return value;
}

describe("activity", () => {
  it("counts the newest time below each folder", () => {
    const { neurons } = graph();
    expect(newestBelow(neurons)).toEqual([900, 900, 100, 900, 100, 100, -1]);
  });

  it("counts links and shared commits, not the folder synapses", () => {
    const { neurons, synapses } = graph();
    expect(linkCounts(neurons.length, synapses)).toEqual([0, 0, 1, 1, 0, 2, 0]);
  });

  it("ranks the newest and the most connected files highest, folders at 0", () => {
    const { neurons, synapses } = graph();
    const active = activity(neurons, synapses);
    expect(active[0]).toBe(0);
    expect(active[1]).toBe(0);
    expect(active[3] ?? 0).toBeGreaterThan(active[2] ?? 0);
    expect(active[5] ?? 0).toBeGreaterThan(active[6] ?? 0);
    for (const value of active) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });
});

describe("siblingSlots", () => {
  it("numbers each parent's folders or files in tree order, and counts them", () => {
    const { neurons } = graph();
    const order = treeOrder(neurons);
    const folders = siblingSlots(neurons, order, (kind) => kind === "dir");
    const files = siblingSlots(neurons, order, (kind) => kind !== "dir");
    expect(folders.size[0]).toBe(2);
    expect([folders.slot[1], folders.slot[4]].sort()).toEqual([0, 1]);
    expect(files.size[1]).toBe(2);
    expect(files.size[4]).toBe(2);
    for (const parent of [1, 4]) {
      const mine = (order.children[parent] ?? []).filter((child) => neurons[child]?.kind !== "dir");
      for (const [place, child] of mine.entries()) expect(files.slot[child]).toBe(place);
    }
  });
});

describe("dust parts", () => {
  it("shares a budget out by weight, never more than the cap, all of it if it can", () => {
    expect(shareOut([1, 1, 2], 8)).toEqual([2, 2, 4]);
    expect(shareOut([1, 1, 1], 10).reduce((sum, value) => sum + value, 0)).toBe(10);
    expect(shareOut([5, 1], 100, 10)).toEqual([10, 10]);
    expect(shareOut([0, 3], 6)).toEqual([0, 6]);
    expect(shareOut([], 6)).toEqual([]);
    expect(shareOut([0, 0], 6)).toEqual([0, 0]);
  });

  it("packs a ball round its center, inside its radius", () => {
    const ball = packBall([1, 2, 3], 50, 0.1);
    expect(ball).toHaveLength(50);
    for (const [x, y, z] of ball) {
      expect(Math.hypot(x - 1, y - 2, z - 3)).toBeLessThanOrEqual(0.1 + 1e-9);
    }
  });

  it("makes a cloud of exactly the dust count, topped up, empty when nothing is given", () => {
    const cloud = dustArray([{ point: [1, 2, 3], scale: 0.5 }]);
    expect(cloud).toHaveLength(DUST_COUNT * 4);
    expect(Array.from(cloud.slice(-4))).toEqual([1, 2, 3, 0.5]);
    expect(Array.from(dustArray([], 2))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
});
