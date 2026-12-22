// The atom's body (ADR 0040, "Bodies"): a nucleus of protons and neutrons packed tightly round a
// dark middle and a thin tube per orbit. The electrons are the neurons: they run along the tubes
// (brainOrbits.ts), so a tube is exactly the circle its neurons turn on, squashed like theirs.

import { ball } from "./brainBodyParts";
import { fibonacciSphere, frameOf, TAU, unit } from "./brainForms";
import { circlePoint } from "./brainFormParts";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { MeshBuilder, type BrainBody } from "./brainMesh";

export interface Ring {
  normal: Vec3;
  radius: number;
}

/** Protons and neutrons on the outside of the nucleus. */
const NUCLEONS = 30;
/** Half an orbit's thickness, and the pieces it is made of. */
const WIRE = 0.0037;
const WIRE_STEPS = 144;

/** `flat` squashes the orbits in height, as the layout squashes the electrons. */
export function atomBody(
  nucleus: number,
  rings: readonly Ring[],
  flat: number,
  seed: string,
): BrainBody {
  const random = seededRandom(hashText(`${seed}\natom-body`));
  const mesh = new MeshBuilder();
  mesh.use("soil");
  ball(mesh, [0, 0, 0], nucleus * 0.62, 8, 12, 1, () => 0.8);
  const size = nucleus * 0.31;
  for (const [index, d] of fibonacciSphere(NUCLEONS).entries()) {
    // A little in and out, so they lie packed and not in rows.
    const far = nucleus * (0.66 + random() * 0.07);
    const turned = unit(
      d[0] + (random() - 0.5) * 0.16,
      d[1] + (random() - 0.5) * 0.16,
      d[2] + (random() - 0.5) * 0.16,
    );
    mesh.use((index * 7) % 13 < 6 ? "warm" : "scale");
    ball(
      mesh,
      [turned[0] * far, turned[1] * far, turned[2] * far],
      size * (0.96 + random() * 0.1),
      10,
      14,
      1,
      // Dark where it sinks between its neighbors.
      (way) =>
        Math.min(
          0.85,
          Math.max(0, 0.3 - (way[0] * turned[0] + way[1] * turned[1] + way[2] * turned[2]) * 0.75),
        ),
    );
  }
  mesh.use("stone");
  for (const ring of rings) {
    const [a, b] = frameOf(ring.normal);
    const points = Array.from({ length: WIRE_STEPS + 1 }, (_, step): Vec3 => {
      const at = circlePoint([0, 0, 0], a, b, ring.radius, (step / WIRE_STEPS) * TAU);
      return [at[0], at[1] * flat, at[2]];
    });
    mesh.tube(points, new Array<number>(points.length).fill(WIRE), 6);
  }
  return mesh.build({ solid: true, ties: 0, links: 0.55 });
}
