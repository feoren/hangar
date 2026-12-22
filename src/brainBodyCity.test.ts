import { describe, expect, it } from "vitest";

import { cityBody, type Building, type CityPlan } from "./brainBodyCity";
import { BODY_FLOATS, MATERIALS, type Material } from "./brainMesh";

const GROUND = -0.3;

function plan(buildings: readonly Building[], gardens: CityPlan["gardens"] = []): CityPlan {
  return { ground: GROUND, half: 0.6, street: 0.05, quarters: [], buildings, gardens, grain: 1 };
}

function building(height: number, x = 0): Building {
  return { x, z: 0, w: 0.04, d: 0.05, height, active: 1 };
}

/** The highest point of the body, and every material above the pavement. */
function look(body: { vertices: Float32Array }): { top: number; materials: Set<Material> } {
  let top = -Infinity;
  const materials = new Set<Material>();
  for (let at = 0; at < body.vertices.length; at += BODY_FLOATS) {
    const y = body.vertices[at + 1] ?? 0;
    top = Math.max(top, y);
    const material = MATERIALS[body.vertices[at + 7] ?? 0];
    if (y > GROUND && material !== undefined) materials.add(material);
  }
  return { top, materials };
}

describe("the city's buildings", () => {
  it("reach exactly their height, whatever their style, so the file sits on the roof", () => {
    for (const height of [0.06, 0.1, 0.18, 0.3, 0.6]) {
      for (let seed = 0; seed < 25; seed += 1) {
        const { top } = look(cityBody(plan([building(height)]), String(seed)));
        expect(top).toBeCloseTo(GROUND + height, 5);
      }
    }
  });

  it("differ: gabled houses only among the low ones, several kinds of walls", () => {
    const roofs = (height: number) => {
      let count = 0;
      for (let seed = 0; seed < 40; seed += 1) {
        if (look(cityBody(plan([building(height)]), String(seed))).materials.has("warm"))
          count += 1;
      }
      return count;
    };
    expect(roofs(0.08)).toBeGreaterThan(15);
    expect(roofs(0.08)).toBeLessThan(40);
    expect(roofs(0.4)).toBe(0);
    const row = Array.from({ length: 40 }, (_, index) => building(0.05 + index * 0.014, index));
    const { materials } = look(cityBody(plan(row), "row"));
    for (const wall of ["stone", "pale", "scale"] as const) expect(materials).toContain(wall);
  });

  it("plants trees on the places without a building", () => {
    const garden = { x: 0.2, z: 0.2, w: 0.1, d: 0.1 };
    expect(look(cityBody(plan([building(0.1)]), "a")).materials).not.toContain("leaf");
    expect(look(cityBody(plan([building(0.1)], [garden]), "a")).materials).toContain("leaf");
  });
});
