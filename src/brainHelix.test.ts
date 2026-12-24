import { describe, expect, it } from "vitest";

import {
  HELIX_HEIGHT,
  HELIX_RADIUS,
  HELIX_RUNGS,
  HELIX_TUBE,
  HELIX_TURNS,
  onRung,
  rungAt,
  strandPoint,
} from "./brainHelix";

describe("the double helix", () => {
  it("has the molecule's measures, not a coiled spring's", () => {
    // DNA: a turn is 3.4 nm high, the helix 2 nm wide, with about ten base pairs in a turn.
    const pitch = (2 * HELIX_HEIGHT) / HELIX_TURNS;
    expect(pitch / (2 * HELIX_RADIUS)).toBeGreaterThan(1.4);
    expect(pitch / (2 * HELIX_RADIUS)).toBeLessThan(1.8);
    expect(HELIX_RUNGS / HELIX_TURNS).toBeGreaterThan(9);
    expect(HELIX_RUNGS / HELIX_TURNS).toBeLessThan(12);
    expect(HELIX_TUBE).toBeLessThan(HELIX_RADIUS / 5);
  });

  it("joins the two strands with every rung, straight through the axis", () => {
    for (let rung = 0; rung < HELIX_RUNGS; rung += 1) {
      const u = rungAt(rung);
      for (const [t, strand] of [
        [0, 0],
        [1, 1],
      ] as const) {
        for (const [axis, value] of onRung(rung, t).entries()) {
          expect(value).toBeCloseTo(strandPoint(strand, u)[axis] ?? NaN, 9);
        }
      }
      const [x, , z] = onRung(rung, 0.5);
      expect(Math.hypot(x, z)).toBeLessThan(1e-9);
    }
  });
});
