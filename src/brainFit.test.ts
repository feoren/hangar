import { describe, expect, it } from "vitest";

import { extentOf, FIT_MAX, frameExtent, homePitch, homeYaw, lowestPitch } from "./brainFit";
import type { Vec3 } from "./brainLayout";
import { viewMatrix } from "./brainRender";

const layout = (points: readonly Vec3[]) => ({
  positions: Float32Array.from(points.flat()),
  regions: points.map(() => 0 as const),
});

/** How far up a point lands on the screen, 1 being the top edge. */
function heightOf(point: Vec3, pitch: number, distance: number, middle: number): number {
  const view = viewMatrix({ yaw: 0, pitch, distance, pan: [0, middle, 0] });
  const at = (index: number) => view[index] ?? 0;
  const y = at(1) * point[0] + at(5) * point[1] + at(9) * point[2] + at(13);
  const z = at(2) * point[0] + at(6) * point[1] + at(10) * point[2] + at(14);
  return y / -z / Math.tan((38 * Math.PI) / 360);
}

describe("extentOf", () => {
  it("measures neurons, cores, body and dust", () => {
    const body = {
      vertices: Float32Array.from([0, -0.9, 0, 0, 1, 0, 0, 0, 1]),
      indices: new Uint32Array(0),
      solid: true,
      ties: 0,
    };
    const extent = extentOf(
      { ...layout([[0.3, 0, 0.4]]), body },
      [[0, 0.7, 0]],
      Float32Array.from([0.8, 0.1, 0, 1]),
    );
    expect(extent.bottom).toBeCloseTo(-0.9);
    expect(extent.top).toBeCloseTo(0.7);
    expect(Math.max(...extent.rings.map((ring) => ring.radius))).toBeCloseTo(0.8);
  });

  it("keeps some room round a project of one neuron and an empty one", () => {
    const origin: Vec3 = [0, 0, 0];
    for (const points of [[origin], []]) {
      const { distance } = frameExtent(extentOf(layout(points), []), 1.4, 0.16);
      expect(distance).toBeGreaterThan(0.8);
      expect(distance).toBeLessThan(2);
    }
  });
});

describe("frameExtent", () => {
  const tall = extentOf(
    layout([
      [0.1, -0.7, 0],
      [0.5, 0.6, 0],
    ]),
    [],
  );

  it("steps back for a narrow pane, up to its limit, and no closer for a wide one", () => {
    const wide = frameExtent(tall, 2, 0.16).distance;
    expect(frameExtent(tall, 3, 0.16).distance).toBeCloseTo(wide);
    expect(frameExtent(tall, 0.5, 0.16).distance).toBeGreaterThan(wide);
    expect(frameExtent(tall, 0.001, 0.16).distance).toBeLessThanOrEqual(FIT_MAX);
    expect(frameExtent(tall, 2, 0.16, 1).distance).toBeLessThan(wide);
  });

  it("leaves as much room above the shape as below it, also from above", () => {
    for (const pitch of [0, 0.16, 0.46]) {
      const { middle, distance } = frameExtent(tall, 1.4, pitch);
      const heights = tall.rings.flatMap(({ y, radius }) =>
        Array.from({ length: 48 }, (_, step) => {
          const turn = (step / 48) * Math.PI * 2;
          const point: Vec3 = [Math.cos(turn) * radius, y, Math.sin(turn) * radius];
          return heightOf(point, pitch, distance, middle);
        }),
      );
      expect(Math.max(...heights)).toBeLessThanOrEqual(0.95);
      expect(Math.max(...heights) + Math.min(...heights)).toBeCloseTo(0, 1);
    }
  });
});

describe("the first view", () => {
  it("looks at a city from higher up, and never from below its ground", () => {
    expect(homePitch("city")).toBeGreaterThan(homePitch("tree"));
    expect(homePitch("galaxy")).toBeGreaterThan(0);
    // The flat shapes lean toward one side, the brain shows its back and its cerebellum.
    expect(homeYaw("galaxy")).toBe(homeYaw("solar"));
    expect(homeYaw("brain")).not.toBe(homeYaw("galaxy"));
    expect(lowestPitch("city", 1.15)).toBeGreaterThan(0);
    expect(lowestPitch("brain", 1.15)).toBe(-1.15);
  });
});
