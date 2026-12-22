import { describe, expect, it } from "vitest";

import { BODY_FLOATS, MATERIALS, MeshBuilder, scaleBody, type BrainBody } from "./brainMesh";

const LOOK = { solid: true, ties: 0 };

/** The vertices of a body as objects, easier to ask. */
function vertices(body: BrainBody) {
  return Array.from({ length: body.vertices.length / BODY_FLOATS }, (_, index) => {
    const at = (offset: number) => body.vertices[index * BODY_FLOATS + offset] ?? NaN;
    return {
      point: [at(0), at(1), at(2)] as const,
      normal: [at(3), at(4), at(5)] as const,
      crease: at(6),
      material: MATERIALS[at(7)],
      opacity: at(8),
    };
  });
}

describe("MeshBuilder", () => {
  it("builds a box with outward walls and a roof, without a floor", () => {
    const body = new MeshBuilder().use("stone");
    body.box(1, 2, 0.5, 0.25, 0, 3, 0.6);
    const built = body.build(LOOK);
    expect(built.indices).toHaveLength(5 * 6);
    for (const { point, normal, material, opacity, crease } of vertices(built)) {
      expect(material).toBe("stone");
      expect(opacity).toBe(1);
      // Away from the middle of the box, never into it.
      const out =
        (point[0] - 1) * normal[0] + (point[1] - 1.5) * normal[1] + (point[2] - 2) * normal[2];
      expect(out).toBeGreaterThan(0);
      expect(normal[1]).toBeGreaterThanOrEqual(0);
      expect(crease).toBeCloseTo(point[1] === 0 && normal[1] === 0 ? 0.6 : 0);
    }
  });

  it("draws a tube of the given radii round its line, also where it runs straight up", () => {
    const line = [
      [0, 0, 0],
      [0, 1, 0],
      [1, 2, 0],
    ] as const;
    const mesh = new MeshBuilder().use("wood", 0.5);
    mesh.tube(line, [0.3, 0.2, 0.1], 8);
    const built = mesh.build(LOOK);
    const all = vertices(built);
    expect(all).toHaveLength(24);
    expect(built.indices).toHaveLength(2 * 8 * 6);
    for (const [index, { point, normal, opacity }] of all.entries()) {
      const ring = Math.floor(index / 8);
      const at = line[ring] ?? [0, 0, 0];
      const far = Math.hypot(point[0] - at[0], point[1] - at[1], point[2] - at[2]);
      expect(far).toBeCloseTo([0.3, 0.2, 0.1][ring] ?? 0);
      expect(Math.hypot(...normal)).toBeCloseTo(1);
      expect(opacity).toBe(0.5);
    }
    // A line of one point is nothing.
    const none = new MeshBuilder();
    none.tube([[0, 0, 0]], [1], 8);
    expect(none.build(LOOK).indices).toHaveLength(0);
  });

  it("gives a ball normals that point away from its center, at the poles too", () => {
    const mesh = new MeshBuilder().use("cortex");
    mesh.surface(9, 16, [0, 0, 1], (row, column, out) => {
      const along = (row / 8) * Math.PI;
      const around = (column / 16) * Math.PI * 2;
      out[0] = Math.cos(around) * Math.sin(along);
      out[1] = Math.sin(around) * Math.sin(along);
      out[2] = 1 + Math.cos(along);
      out[3] = 0.25;
    });
    for (const { point, normal, crease } of vertices(mesh.build(LOOK))) {
      const out = point[0] * normal[0] + point[1] * normal[1] + (point[2] - 1) * normal[2];
      expect(out).toBeGreaterThan(0.9);
      expect(crease).toBe(0.25);
    }
  });

  it("grows past its first arrays and keeps every index valid", () => {
    const mesh = new MeshBuilder().use("light");
    for (let index = 0; index < 3000; index += 1) {
      mesh.face([index, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]);
    }
    const built = mesh.build(LOOK);
    expect(built.vertices).toHaveLength(3000 * 4 * BODY_FLOATS);
    expect(built.indices).toHaveLength(3000 * 6);
    expect(Math.max(...built.indices)).toBe(3000 * 4 - 1);
    expect(built.vertices[2999 * 4 * BODY_FLOATS]).toBe(2999);
  });
});

describe("scaleBody", () => {
  it("scales the points alone", () => {
    const mesh = new MeshBuilder().use("leaf");
    mesh.vertex(1, 2, 3, 0, 1, 0, 0.5);
    const body = mesh.build(LOOK);
    scaleBody(body, 0.5);
    expect(Array.from(body.vertices)).toEqual([0.5, 1, 1.5, 0, 1, 0, 0.5, 3, 1]);
  });
});
