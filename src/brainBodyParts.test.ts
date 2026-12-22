import { describe, expect, it } from "vitest";

import { bodySpecks, facet, finger, headSpot, sampleNeurons, thread } from "./brainBodyParts";
import { fishBody, flockSpecks, turnFish } from "./brainBodySwarm";
import { layoutSwarm } from "./brainFormsLiving";
import type { Vec3 } from "./brainLayout";
import { BODY_FLOATS, MeshBuilder } from "./brainMesh";

describe("the pieces of a body", () => {
  it("turns a facet's normal away from the inside, whichever way its corners run", () => {
    const corners: [Vec3, Vec3, Vec3] = [
      [1, 0, 0],
      [1, 1, 0],
      [1, 0, 1],
    ];
    for (const order of [corners, [corners[0], corners[2], corners[1]] as const]) {
      const mesh = new MeshBuilder();
      facet(mesh, order, [0, 0, 0]);
      const { vertices } = mesh.build({ solid: true, ties: 0 });
      expect(vertices[3]).toBe(1);
      expect(Math.hypot(vertices[4] ?? 1, vertices[5] ?? 1)).toBe(0);
    }
  });

  it("runs a thread from its start to its end, thinner all the way", () => {
    const mesh = new MeshBuilder();
    const points = thread(mesh, [0, 0, 0], [1, 0.5, 0], [0.02, 0.001], 0.1, () => 0.3);
    const [first, last] = [points[0] ?? [9, 9, 9], points[points.length - 1] ?? [9, 9, 9]];
    for (const [axis, value] of [0, 0, 0].entries()) expect(first[axis]).toBeCloseTo(value, 6);
    for (const [axis, value] of [1, 0.5, 0].entries()) expect(last[axis]).toBeCloseTo(value, 6);
  });

  it("rounds a finger's end off instead of cutting it", () => {
    const mesh = new MeshBuilder();
    finger(
      mesh,
      [
        [0, 0, 0],
        [0, 1, 0],
      ],
      [0.1, 0.1],
      6,
    );
    const { vertices } = mesh.build({ solid: true, ties: 0 });
    let top = 0;
    for (let at = 1; at < vertices.length; at += BODY_FLOATS)
      top = Math.max(top, vertices[at] ?? 0);
    expect(top).toBeGreaterThan(1.08);
  });

  it("spreads places over a head from its top to its rim", () => {
    const downs = Array.from({ length: 30 }, (_, slot) => headSpot(slot, 30, 1.2).down);
    expect(downs[0]).toBeLessThan(0.15);
    expect(Math.max(...downs)).toBeLessThan(1.2);
    expect(Math.max(...downs)).toBeGreaterThan(1.1);
    expect(headSpot(0, 1, 1).down).toBeLessThan(0.5);
  });

  it("strews specks on the body only, and none without a body", () => {
    const mesh = new MeshBuilder();
    facet(
      mesh,
      [
        [0.5, 0, 0],
        [0.5, 0.5, 0],
        [0.5, 0, 0.5],
      ],
      [0, 0, 0],
    );
    const layout = { positions: new Float32Array(0), regions: [] };
    const body = mesh.build({ solid: true, ties: 0 });
    const specks = bodySpecks({ ...layout, body }, 50, "s");
    expect(specks).toHaveLength(50);
    for (const { point } of specks) {
      expect(point[0]).toBeCloseTo(0.5, 6);
      expect(point[1] + point[2]).toBeLessThanOrEqual(0.5 + 1e-6);
    }
    expect(bodySpecks(layout, 50, "s")).toEqual([]);
  });
});

describe("the swarm's fish", () => {
  it("swims nose first: its heading follows yaw and pitch", () => {
    const nose: Vec3 = [1, 0, 0];
    const near = (a: Vec3, b: Vec3) => {
      for (const axis of [0, 1, 2] as const) expect(a[axis]).toBeCloseTo(b[axis], 6);
    };
    near(turnFish(nose, [0, 0, 0.5]), [0.5, 0, 0]);
    near(turnFish(nose, [Math.PI / 2, 0, 1]), [0, 0, -1]);
    near(turnFish(nose, [0, Math.PI / 2, 1]), [0, 1, 0]);
  });

  it("has fewer faces in a big school, and vertices of its own for every layout", () => {
    expect(fishBody(1500).indices.length).toBeLessThan(fishBody(50).indices.length / 2);
    const first = fishBody(50);
    first.vertices.fill(0);
    expect(fishBody(50).vertices.some((value) => value !== 0)).toBe(true);
  });

  it("strews the dust's specks over the whole school", () => {
    const layout = layoutSwarm(sampleNeurons(), [], "s");
    const specks = flockSpecks(layout, 400, "s");
    expect(specks).toHaveLength(400);
    const across = specks.map(({ point }) => Math.hypot(point[0], point[2]));
    expect(Math.max(...across)).toBeGreaterThan(0.5);
  });
});
