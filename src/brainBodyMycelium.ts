// The mycelium's body (ADR 0040, "Bodies"): mushrooms on a piece of forest floor, one per folder
// that holds files, and below the floor, open to the eye, the web of threads that joins the
// folders. The files sit on the caps like the spots of a fly agaric; the layout
// (brainFormsLiving.ts `layoutMycelium`) plans where everything stands, this file builds it.

import { along, ball, headSpot, mix, thread } from "./brainBodyParts";
import { frameOf, GOLDEN, TAU, unit } from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { MeshBuilder, type BrainBody, type Material } from "./brainMesh";

export interface Mushroom {
  /** Where its stem leaves the floor, and the middle of its cap's rim. */
  foot: Vec3;
  head: Vec3;
  /** Half its cap's width. */
  cap: number;
  /** How high the cap is for its width: flat like a bolete or tall like a bell. */
  dome: number;
  material: Material;
  /** Its knot in the web below. */
  knot: Vec3;
}

/** The floor, and how far it reaches. */
export const FLOOR = -0.16;
export const FLOOR_RADIUS = 0.8;
const FLOOR_THICK = 0.075;
/** Where the web's middle hangs. */
export const WEB: Vec3 = [0, -0.52, 0];
const LEAVES = 420;
/** Warts of a cap, and the mushrooms that get them at most: beyond, the files are spots enough. */
const WARTS = 15;
const WARTED = 24;
/** Woods of more mushrooms, or webs of more joints, than this are built of the fewest faces. */
const CROWDED = 180;
/** How finely a mushroom is built: one of few, of many or of hundreds. */
type Detail = "fine" | "coarse" | "tiny";
const PARTS = {
  fine: { stem: 14, blades: 36, gills: 6, cap: [13, 34] },
  coarse: { stem: 8, blades: 14, gills: 4, cap: [7, 16] },
  tiny: { stem: 5, blades: 5, gills: 2, cap: [6, 10] },
} as const;

/** The floor's height: soft humps, a little higher in the middle. */
export function floorAt(x: number, z: number): number {
  const r = Math.hypot(x, z) / FLOOR_RADIUS;
  return (
    FLOOR +
    0.03 * (1 - r * r) +
    0.012 * Math.sin(x * 9 + 0.5) * Math.cos(z * 8) +
    0.004 * Math.sin(x * 31 + z * 27)
  );
}

/** A place on the cap at `down` from its top (0) to its rim (1) and at `turn` round it. */
export function capPoint(mushroom: Mushroom, down: number, turn: number, off = 0): Vec3 {
  const { head, cap, dome } = mushroom;
  const angle = (down * Math.PI) / 2;
  const reach = Math.sin(angle) * (cap + off);
  return [
    head[0] + Math.cos(turn) * reach,
    head[1] + Math.max(0, Math.cos(angle)) ** 0.85 * (cap * dome + off),
    head[2] + Math.sin(turn) * reach,
  ];
}

/** Where file `slot` of `count` sits on its mushroom. */
export function capSpot(mushroom: Mushroom, slot: number, count: number): Vec3 {
  const { down, turn } = headSpot(slot, count, 0.94);
  return capPoint(mushroom, down, turn, 0.014);
}

function sprout(mesh: MeshBuilder, mushroom: Mushroom, detail: Detail, random: () => number): void {
  const parts = PARTS[detail];
  const fine = detail === "fine";
  const { foot, head, cap, dome, material } = mushroom;
  const tall = head[1] - foot[1];
  const wide = cap * 0.2;
  const way = unit(head[0] - foot[0], tall, head[2] - foot[2]);
  // The stem: a bulb in the moss, slender above, wider again under the cap.
  const bend = (t: number): Vec3 => {
    const at = mix(foot, head, t);
    const bow = Math.sin(t * Math.PI) * cap * 0.12;
    return [at[0] + bow, at[1], at[2] - bow * 0.6];
  };
  const tiny = detail === "tiny";
  const shares = tiny ? [-0.06, 0.1, 0.5, 1.08] : [-0.06, 0.02, 0.1, 0.25, 0.5, 0.75, 0.95, 1.08];
  const widths = tiny ? [1.35, 1.5, 0.9, 1.15] : [1.35, 1.75, 1.5, 1.08, 0.9, 0.86, 0.98, 1.15];
  mesh.use("pale").tube(
    shares.map(bend),
    widths.map((share) => share * wide),
    parts.stem,
    0.08,
  );
  if (fine) {
    // The skirt the cap left on the stem.
    const at = bend(0.7);
    mesh.tube(
      [along(at, way, cap * 0.04), along(at, way, -cap * 0.03), along(at, way, -cap * 0.12)],
      [wide * 0.85, wide * 1.6, wide * 1.95],
      18,
      0.12,
    );
  }
  // The gills: blades that run from the stem to the rim, seen from below.
  const { blades, gills } = parts;
  const rim = cap * 0.97;
  mesh.surface(gills, blades * 2, [head[0], head[1] + cap, head[2]], (row, column, out) => {
    const share = row / (gills - 1);
    const turn = (column / (blades * 2)) * TAU;
    const reach = wide * 0.8 + (rim - wide * 0.8) * share;
    const blade = column % 2;
    out[0] = head[0] + Math.cos(turn) * reach;
    out[1] =
      head[1] +
      cap * dome * 0.3 * (1 - share) ** 1.5 -
      blade * cap * 0.09 * Math.sin(Math.min(1, share * 1.1) * Math.PI) -
      cap * 0.02;
    out[2] = head[2] + Math.sin(turn) * reach;
    out[3] = blade === 0 ? 0.75 : 0.12;
  });
  const [rows, columns] = parts.cap;
  mesh.use(material).surface(rows, columns, head, (row, column, out) => {
    const turn = (column / columns) * TAU;
    // The last row folds in under the rim, so the cap has an edge and not a cut.
    const last = row === rows - 1;
    const down = Math.min(1, row / (rows - 2));
    const wave = 1 + 0.018 * Math.sin(turn * 5 + cap * 40) * down;
    const at = capPoint(mushroom, down, turn);
    const fold = last ? 0.94 : 1;
    out[0] = head[0] + (at[0] - head[0]) * wave * fold;
    out[1] = last ? head[1] - cap * 0.035 : at[1];
    out[2] = head[2] + (at[2] - head[2]) * wave * fold;
    out[3] = last ? 0.5 : 0.28 * down ** 4;
  });
  if (!fine || material !== "warm") return;
  mesh.use("pale");
  for (let wart = 0; wart < WARTS; wart += 1) {
    const { down, turn } = headSpot(wart, WARTS, 0.9);
    const at = capPoint(mushroom, down, turn + 1.2 + random() * 0.3, -cap * 0.012);
    ball(mesh, at, cap * (0.05 + random() * 0.045), 5, 8, 0.7);
  }
}

/** The floor: moss over dark earth that breaks off at its edge, with fallen leaves. */
function forestFloor(mesh: MeshBuilder, random: () => number): void {
  const columns = 88;
  const rim = (turn: number) =>
    FLOOR_RADIUS *
    (1 + 0.045 * Math.sin(turn * 3 + 2) + 0.03 * Math.sin(turn * 7) + 0.012 * Math.sin(turn * 17));
  const center: Vec3 = [0, FLOOR - FLOOR_THICK, 0];
  // Normals turn away from this point; one close below would flip those of the moss's humps.
  const deep: Vec3 = [0, FLOOR - 0.35, 0];
  mesh.use("leaf").surface(22, columns, deep, (row, column, out) => {
    const turn = (column / columns) * TAU;
    const ring = Math.min(1, row / 20);
    const last = row === 21;
    const x = Math.cos(turn) * rim(turn) * ring;
    const z = Math.sin(turn) * rim(turn) * ring;
    const tuft = 0.5 + 0.5 * Math.sin(x * 38 + Math.sin(z * 33) * 2) * Math.sin(z * 36);
    out[0] = x;
    out[1] = floorAt(x, z) + tuft * 0.008 - (last ? 0.03 + 0.012 * Math.sin(turn * 23) : 0);
    out[2] = z;
    out[3] = 0.3 + 0.35 * (1 - tuft) + (last ? 0.2 : 0);
  });
  mesh.use("soil").surface(12, columns, center, (row, column, out) => {
    const turn = (column / columns) * TAU;
    const down = row / 11;
    const rough = 1 + 0.03 * Math.sin(turn * 11 + row * 1.9) + 0.025 * Math.sin(turn * 5 - row);
    const reach = rim(turn) * 0.975 * Math.sqrt(1 - down ** 2.4) * (row === 11 ? 1 : rough);
    out[0] = Math.cos(turn) * reach;
    out[1] = FLOOR - 0.015 - FLOOR_THICK * down - 0.01 * Math.sin(turn * 7 + row) * (1 - down);
    out[2] = Math.sin(turn) * reach;
    out[3] = 0.25 + 0.3 * (0.5 + 0.5 * Math.sin(row * 2.6 + turn * 4));
  });
  for (let leaf = 0; leaf < LEAVES; leaf += 1) {
    const far = FLOOR_RADIUS * 0.95 * Math.sqrt(random());
    const spin = random() * TAU;
    const x = Math.cos(spin) * far;
    const z = Math.sin(spin) * far;
    const n = unit((random() - 0.5) * 0.9, 1, (random() - 0.5) * 0.9);
    const [a, b] = frameOf(n);
    const turn = random() * TAU;
    const long = 0.013 + random() * 0.015;
    const [c, s] = [Math.cos(turn) * long, Math.sin(turn) * long];
    const y = floorAt(x, z) + 0.013;
    const corner = (p: number, q: number) =>
      mesh.vertex(
        x + a[0] * p + b[0] * q,
        y + a[1] * p + b[1] * q,
        z + a[2] * p + b[2] * q,
        n[0],
        n[1],
        n[2],
        0.05 + random() * 0.2,
      );
    mesh.use(leaf % 5 === 0 ? "warm" : "wood");
    const first = corner(-c, -s);
    const left = corner(s * 0.45, -c * 0.45);
    const last = corner(c, s);
    const right = corner(-s * 0.45, c * 0.45);
    mesh.triangle(first, left, last);
    mesh.triangle(first, last, right);
  }
}

/** One joint of the web: from a folder's knot to its parent's, thicker where it carries more. */
export interface Joint {
  from: Vec3;
  to: Vec3;
  wide: number;
}

export function myceliumBody(
  mushrooms: readonly Mushroom[],
  joints: readonly Joint[],
  ends: readonly Vec3[],
  seed: string,
): BrainBody {
  const random = seededRandom(hashText(`${seed}\nmycelium-body`));
  const mesh = new MeshBuilder();
  forestFloor(mesh, random);
  const crowded = Math.max(mushrooms.length, joints.length) > CROWDED;
  const detail: Detail = crowded ? "tiny" : mushrooms.length > WARTED ? "coarse" : "fine";
  for (const mushroom of mushrooms) sprout(mesh, mushroom, detail, random);
  // Little ones between the big ones, so even one folder stands in a wood.
  const usual = Math.min(0.07, (mushrooms[0]?.cap ?? 0.16) * 0.42);
  for (let small = 0; small < 9; small += 1) {
    const turn = small * GOLDEN * 1.4 + 2.4;
    const far = FLOOR_RADIUS * (0.55 + 0.34 * ((small * 0.618) % 1));
    const x = Math.cos(turn) * far;
    const z = Math.sin(turn) * far;
    const cap = usual * (0.5 + random() * 0.5);
    const foot: Vec3 = [x, floorAt(x, z), z];
    const mushroom: Mushroom = {
      foot,
      head: [x + cap * 0.2, foot[1] + cap * (1.9 + random()), z],
      cap,
      dome: 0.7 + random() * 0.6,
      material: small % 3 === 0 ? "wood" : "warm",
      knot: foot,
    };
    sprout(mesh, mushroom, "coarse", random);
  }

  // The web: from every foot down to its knot, from knot to knot, and hairs that run out.
  mesh.use("pale");
  const hair = (from: Vec3, reach: number, wide: number, many: number) => {
    for (let index = 0; index < many; index += 1) {
      const turn = random() * TAU;
      const end: Vec3 = [
        from[0] + Math.cos(turn) * reach * (0.5 + random() * 0.7),
        from[1] + (random() - 0.62) * reach * 0.8,
        from[2] + Math.sin(turn) * reach * (0.5 + random() * 0.7),
      ];
      const line = thread(mesh, from, end, [wide, 0.0006], reach * 0.2, random, {
        steps: 6,
        sides: 4,
      });
      const fork = line[3];
      if (fork === undefined) continue;
      const side: Vec3 = [
        fork[0] + (random() - 0.5) * reach,
        fork[1] - random() * reach * 0.5,
        fork[2] + (random() - 0.5) * reach,
      ];
      thread(mesh, fork, side, [wide * 0.6, 0.0005], reach * 0.12, random, { steps: 4, sides: 3 });
    }
  };
  const crowd = Math.min(1, Math.sqrt(12 / Math.max(1, joints.length)));
  for (const { foot, knot } of mushrooms) {
    const start = along(foot, [0, 1, 0], -0.03);
    const bends = crowded ? { steps: 4, sides: 3 } : {};
    thread(mesh, start, knot, [0.011 * crowd, 0.006 * crowd], 0.045, random, bends);
  }
  const many = mushrooms.length > 40 ? 1 : 4;
  for (const { from, to, wide } of joints) {
    const line = thread(mesh, to, from, [wide * crowd, wide * 0.5 * crowd], 0.09, random, {
      steps: crowded ? 6 : 11,
      sides: crowded ? 3 : 6,
      sag: 0.03,
    });
    // Between hundreds of threads the hairs would only be noise.
    if (crowded) continue;
    const middle = line[5];
    if (middle !== undefined) hair(middle, 0.12, 0.0026, many > 1 ? 2 : 1);
    hair(from, 0.15, 0.0034, many);
  }
  for (const end of ends) {
    thread(mesh, WEB, end, [0.0075, 0.0016], 0.06, random, { steps: 9 });
  }
  hair(WEB, 0.26, 0.005, 7);
  return mesh.build({ solid: true, ties: 0, links: 0.55 });
}
