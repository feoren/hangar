import { describe, expect, it } from "vitest";

import { parseBrainGraph } from "./brain";
import { coresOf, freshTouches, neuronKeys, sameFolder, touchStamps } from "./brainActivity";
import type { ClaimsSnapshot, SessionClaims } from "./claims";

// The brain of a subfolder of a repository on Windows: claims name repository paths.
const graph = parseBrainGraph({
  root: "C:\\work\\shop\\app",
  repoRoot: "C:\\work\\shop",
  nodes: [
    { path: "", kind: "dir" },
    { path: "src", kind: "dir" },
    { path: "src/Cart.ts", kind: "file" },
    { path: "src/pay.ts", kind: "file" },
  ],
  synapses: [],
  truncated: false,
});
if (graph === null) throw new Error("no graph");
const keys = neuronKeys(graph);

function session(sessionId: number, paths: [string, string][]): SessionClaims {
  return {
    sessionId,
    state: { kind: "ready" },
    root: "C:/work/shop",
    base: null,
    sharedWith: [],
    claims: paths.map(([path, lines]) => ({
      path,
      kind: "modified",
      wholeFile: false,
      ranges: [{ start: Number(lines), end: Number(lines) + 2 }],
      area: null,
    })),
    truncated: false,
    level: "none",
    overlapCount: 0,
    overlapsTruncated: false,
  };
}

function snapshot(...sessions: SessionClaims[]): ClaimsSnapshot {
  return { enabled: true, sessions, overlaps: [] };
}

describe("cores", () => {
  it("map the claims' repository paths onto the brain's neurons", () => {
    const claims = snapshot(
      session(1, [
        ["app/src/cart.ts", "4"],
        ["app/src/pay.ts", "9"],
        ["other/x.ts", "1"],
        ["app/src/gone.ts", "1"],
      ]),
    );
    const cores = coresOf(
      graph,
      keys,
      [
        { id: 1, title: "Claude", look: "working", subAgents: 2 },
        { id: 2, title: "Shell", look: null, subAgents: 0 },
      ],
      claims,
    );
    // Case does not matter on Windows; paths outside the folder or graph are left out.
    expect(cores.map((core) => [core.id, core.held])).toEqual([
      [1, [2, 3]],
      [2, []],
    ]);
    expect(cores[0]?.subAgents).toBe(2);
  });
});

describe("touches", () => {
  it("fire for a new file and for new lines, not for the same claim again", () => {
    const ids = new Set([1]);
    const before = touchStamps(graph, keys, snapshot(session(1, [["app/src/Cart.ts", "4"]])), ids);
    const same = touchStamps(graph, keys, snapshot(session(1, [["app/src/Cart.ts", "4"]])), ids);
    expect(freshTouches(before, same)).toEqual([]);
    const after = touchStamps(
      graph,
      keys,
      snapshot(
        session(1, [
          ["app/src/Cart.ts", "7"],
          ["app/src/pay.ts", "1"],
        ]),
        session(9, [["app/src/pay.ts", "1"]]),
      ),
      ids,
    );
    expect(freshTouches(before, after)).toEqual([
      { sessionId: 1, neuron: 2 },
      { sessionId: 1, neuron: 3 },
    ]);
  });
});

describe("sameFolder", () => {
  it("compares folders as Windows and git spell them", () => {
    expect(sameFolder("C:\\work\\shop", "c:/work/shop/")).toBe(true);
    expect(sameFolder("C:\\work\\shop", "C:\\work\\shop2")).toBe(false);
    expect(sameFolder("/home/a/Shop", "/home/a/shop")).toBe(false);
  });
});
