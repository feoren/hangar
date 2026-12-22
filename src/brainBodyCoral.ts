// The coral reef's body (ADR 0040, "Bodies"): a rock in the sand with one coral per folder, of four
// kinds that take turns: branches, a fan, a brain coral and tubes. Each kind grows its mesh and
// hands out the perches where the polyps (the files) sit: the tips, the fan's rim, the folds of
// the dome, the mouths of the tubes. Smaller corals without a folder fill the gaps.

import { furrow } from "./brainBodyBrain";
import { along, ball, boulder, finger, headSpot, mix } from "./brainBodyParts";
import { frameOf, GOLDEN, TAU, unit } from "./brainForms";
import { hashText, seededRandom, type Vec3 } from "./brainLayout";
import { MeshBuilder, type BrainBody, type Material } from "./brainMesh";

const CORALS = ["branch", "dome", "fan", "tubes"] as const;
export type CoralKind = (typeof CORALS)[number];

export interface Colony {
  kind: CoralKind;
  material: Material;
  /** Where it stands, x and z. */
  x: number;
  z: number;
  /** Its height above the rock. */
  size: number;
  /** How many files it has to seat. */
  files: number;
}

/**
 * How finely a coral is grown: "coarse" is one of many small ones, "tiny" one of hundreds, a
 * thumbnail of its kind. Nobody sees the difference at that size, but the graphics card would.
 */
type Detail = "fine" | "coarse" | "tiny";
type Grown = Colony & { detail: Detail };

/** The sand, the reef's radius and how high the rock rises in the middle. */
export const SEABED = -0.42;
export const REEF_RADIUS = 0.82;
const MOUND = 0.24;
/** Corals a reef has at least, with or without a folder. */
const FEWEST = 13;
const PEBBLES = 14;
/** How far a polyp sits off its coral. */
const POLYP = 0.011;
/** Reefs of more corals than this grow coarse ones, and of more than this tiny ones. */
const MANY = 45;
const CROWDED = 180;

/** Which coral the folder of `rank` becomes; neighbors differ in kind and color. */
export function coralOf(rank: number): { kind: CoralKind; material: Material } {
  const materials: readonly Material[] = ["warm", "leaf", "bloom", "pale", "bloom", "gem", "warm"];
  return {
    kind: CORALS[rank % CORALS.length] ?? "branch",
    material: materials[rank % materials.length] ?? "warm",
  };
}

/** The ground at (x, z): a rock that rises out of flat sand, a little uneven. */
export function reefGround(x: number, z: number): number {
  const r = Math.hypot(x, z) / REEF_RADIUS;
  const rise = Math.max(0, 1 - (r / 0.86) ** 2) ** 0.8;
  const lumps =
    Math.sin(x * 11 + 1.3) * Math.cos(z * 9 - 0.6) * 0.5 + Math.sin(x * 23 - z * 17) * 0.22;
  return SEABED + MOUND * rise * (1 + 0.16 * lumps) + 0.006 * lumps;
}

interface Twig {
  from: Vec3;
  to: Vec3;
  wide: number;
}

/** Staghorn: stems that fork on their way up, every tip round. */
function growBranches(mesh: MeshBuilder, colony: Grown, foot: Vec3, random: () => number): Vec3[] {
  const twigs: Twig[] = [];
  const tips: { at: Vec3; way: Vec3; wide: number }[] = [];
  const tiny = colony.detail === "tiny";
  const levels = tiny ? 2 : colony.files > 60 ? 4 : 3;
  const sides = { fine: colony.size > 0.2 ? 8 : 6, coarse: 5, tiny: 3 }[colony.detail];
  const grow = (from: Vec3, way: Vec3, long: number, wide: number, level: number) => {
    const to = along(from, way, long);
    const [a] = frameOf(way);
    const bow = along(mix(from, to, 0.5), a, (random() - 0.5) * long * 0.3);
    const points = tiny
      ? [from, to]
      : [from, mix(mix(from, bow, 0.6), to, 0.12), mix(bow, to, 0.35), to];
    const radii = tiny ? [wide, wide * 0.76] : [wide, wide * 0.93, wide * 0.86, wide * 0.76];
    twigs.push({ from, to, wide });
    if (level === 0) {
      finger(mesh, points, radii, sides);
      tips.push({ at: to, way, wide: wide * 0.76 });
      return;
    }
    mesh.tube(points, radii, sides);
    const forks = level === levels ? 3 : 2;
    const [u, v] = frameOf(way);
    const start = random() * TAU;
    for (let fork = 0; fork < forks; fork += 1) {
      const turn = start + (fork / forks) * TAU + (random() - 0.5) * 0.5;
      const bend = 0.45 + random() * 0.25;
      const next = unit(
        way[0] * Math.cos(bend) + (u[0] * Math.cos(turn) + v[0] * Math.sin(turn)) * Math.sin(bend),
        way[1] * Math.cos(bend) +
          (u[1] * Math.cos(turn) + v[1] * Math.sin(turn)) * Math.sin(bend) +
          0.28,
        way[2] * Math.cos(bend) + (u[2] * Math.cos(turn) + v[2] * Math.sin(turn)) * Math.sin(bend),
      );
      grow(to, next, long * (0.72 + random() * 0.16), wide * 0.74, level - 1);
    }
  };
  const stems = 3;
  for (let stem = 0; stem < stems; stem += 1) {
    const turn = (stem / stems) * TAU + random();
    const way = unit(Math.cos(turn) * 0.55, 1, Math.sin(turn) * 0.55);
    // With fewer forks the twigs are longer, so the coral is as high.
    const long = colony.size * (tiny ? 0.5 : 0.36);
    grow(along(foot, way, -0.02), way, long, colony.size * 0.085, levels - 1);
  }
  const perches = tips.map(({ at, way, wide }) => along(at, way, wide + POLYP));
  // More files than tips: the others sit along the twigs, the youngest twigs first.
  for (let slot = 0; perches.length < colony.files; slot += 1) {
    const twig = twigs[twigs.length - 1 - (slot % twigs.length)];
    if (twig === undefined) break;
    const way = unit(
      twig.to[0] - twig.from[0],
      twig.to[1] - twig.from[1],
      twig.to[2] - twig.from[2],
    );
    const [a, b] = frameOf(way);
    const turn = slot * GOLDEN;
    const side = unit(
      a[0] * Math.cos(turn) + b[0] * Math.sin(turn),
      a[1] * Math.cos(turn) + b[1] * Math.sin(turn),
      a[2] * Math.cos(turn) + b[2] * Math.sin(turn),
    );
    const t = 0.25 + 0.7 * ((slot * 0.618) % 1);
    perches.push(along(mix(twig.from, twig.to, t), side, twig.wide + POLYP));
  }
  return perches;
}

const FANS = {
  fine: { ribs: 15, rings: 8, ribSteps: 8, arcSteps: 30, ribSides: 5, arcSides: 4 },
  coarse: { ribs: 9, rings: 5, ribSteps: 5, arcSteps: 14, ribSides: 3, arcSides: 3 },
  tiny: { ribs: 6, rings: 3, ribSteps: 2, arcSteps: 6, ribSides: 3, arcSides: 3 },
} as const;

/** A sea fan: flat, ribs that spread from one foot, joined by fine arcs like lace. */
function growFan(mesh: MeshBuilder, colony: Grown, foot: Vec3, random: () => number): Vec3[] {
  const { size } = colony;
  // Its flat side faces outward, so the fans in front are seen full on.
  const outward = Math.atan2(colony.z, colony.x) + (random() - 0.5) * 0.7;
  const across: Vec3 = [-Math.sin(outward), 0, Math.cos(outward)];
  const normal: Vec3 = [Math.cos(outward), 0, Math.sin(outward)];
  const { ribs, rings, ribSteps, arcSteps, ribSides, arcSides } = FANS[colony.detail];
  const bow = 0.1 + random() * 0.08;
  const waves = random() * TAU;
  const place = (share: number, far: number): Vec3 => {
    const angle = (share - 0.5) * 2.5;
    const reach =
      size * far * (1 - 0.13 * Math.abs(share - 0.5) * 2 + 0.05 * Math.sin(share * 19 + waves));
    const side = Math.sin(angle) * reach;
    const up = Math.cos(angle) * reach * 0.78 + size * 0.2 * Math.min(1, far * 4);
    const curl = bow * size * (far * far - 0.3) + 0.02 * size * Math.sin(far * 9 + share * 12);
    return [
      foot[0] + across[0] * side + normal[0] * curl,
      foot[1] + up,
      foot[2] + across[2] * side + normal[2] * curl,
    ];
  };
  const wide = Math.max(0.0022, size * 0.016);
  mesh.tube(
    [along(foot, [0, 1, 0], -0.02), along(foot, [0, 1, 0], size * 0.1), place(0.5, 0.25)],
    [wide * 3.6, wide * 2.6, wide * 1.4],
    7,
  );
  for (let rib = 0; rib < ribs; rib += 1) {
    const share = rib / (ribs - 1);
    const points = Array.from({ length: ribSteps + 1 }, (_, step) =>
      place(share, 0.03 + (step / ribSteps) * 0.97),
    );
    mesh.tube(
      points,
      points.map((_, step) => wide * (1.5 - (step / ribSteps) * 0.88)),
      ribSides,
    );
  }
  for (let ring = 2; ring <= rings; ring += 1) {
    const far = ring / rings;
    const points = Array.from({ length: arcSteps + 1 }, (_, step) => place(step / arcSteps, far));
    mesh.tube(
      points,
      new Array<number>(points.length).fill(wide * (ring === rings ? 1 : 0.6)),
      arcSides,
    );
  }
  const perches: Vec3[] = [];
  // Round the rim first, then ring by ring further in, on either side in turn.
  let left = colony.files;
  for (let ring: number = rings; ring >= 2 && left > 0; ring -= 1) {
    const room = ring === 2 ? left : Math.min(left, Math.round(4 + ring * 2.6));
    for (let slot = 0; slot < room; slot += 1) {
      const at = place((slot + 0.5) / room, ring === rings ? 1.015 : ring / rings);
      perches.push(along(at, normal, ring === rings ? 0 : (slot % 2 === 0 ? 1 : -1) * 0.012));
    }
    left -= room;
  }
  return perches;
}

/** A brain coral: a dome with winding folds. */
function growDome(mesh: MeshBuilder, colony: Grown, foot: Vec3, random: () => number): Vec3[] {
  const radius = colony.size * 0.56;
  const flat = 0.86;
  const center: Vec3 = [foot[0], foot[1] + radius * 0.22, foot[2]];
  const shift = random() * 9;
  // The folds keep one width on every dome, small or big.
  const fold = 0.15 + radius * 0.75;
  const deep = (d: Vec3) => furrow(d[0] * fold + shift, d[1] * fold, d[2] * fold - shift);
  const big = radius > 0.08;
  const [rows, columns] = (
    { fine: big ? [46, 84] : [24, 44], coarse: [15, 28], tiny: [8, 13] } as const
  )[colony.detail];
  mesh.surface(rows, columns, center, (row, column, out) => {
    const down = (row / (rows - 1)) * 2.15;
    const turn = (column / columns) * TAU;
    const d: Vec3 = [
      Math.cos(turn) * Math.sin(down),
      Math.cos(down),
      Math.sin(turn) * Math.sin(down),
    ];
    const depth = deep(d);
    const reach = radius * (1 - 0.1 * depth);
    out[0] = center[0] + d[0] * reach;
    out[1] = center[1] + d[1] * reach * flat;
    out[2] = center[2] + d[2] * reach;
    out[3] = Math.min(1, depth * 0.85 + Math.max(0, down - 1.4) * 0.5);
  });
  return Array.from({ length: colony.files }, (_, slot): Vec3 => {
    const { down, turn } = headSpot(slot, colony.files, 1.45);
    const far = radius + POLYP;
    return [
      center[0] + Math.cos(turn) * Math.sin(down) * far,
      center[1] + Math.cos(down) * far * flat,
      center[2] + Math.sin(turn) * Math.sin(down) * far,
    ];
  });
}

/** Tube sponges: a bundle of open pipes of different heights. */
function growTubes(mesh: MeshBuilder, colony: Grown, foot: Vec3, random: () => number): Vec3[] {
  const tiny = colony.detail === "tiny";
  const pipes = tiny ? 5 : 7;
  const sides = { fine: 12, coarse: 7, tiny: 5 }[colony.detail];
  const mouths: { at: Vec3; way: Vec3; wide: number; foot: Vec3 }[] = [];
  for (let pipe = 0; pipe < pipes; pipe += 1) {
    const turn = pipe * GOLDEN + random() * 0.4;
    const out = pipe === 0 ? 0 : 0.5 + 0.5 * Math.sqrt(pipe / pipes);
    const wide = colony.size * (0.105 - 0.03 * out) * (0.9 + random() * 0.25);
    const way = unit(Math.cos(turn) * out * 0.36, 1, Math.sin(turn) * out * 0.36);
    const start: Vec3 = [
      foot[0] + Math.cos(turn) * out * colony.size * 0.16,
      foot[1] - 0.02,
      foot[2] + Math.sin(turn) * out * colony.size * 0.16,
    ];
    const tall = colony.size * (1 - 0.48 * out * (0.7 + random() * 0.6));
    const line = (share: number) => along(start, way, tall * share);
    const ringed = tiny ? [0, 1] : [0, 0.2, 0.4, 0.6, 0.8, 0.95, 1];
    mesh.tube(
      ringed.map(line),
      ringed.map((share, step) => wide * (0.72 + 0.24 * share + (step % 2) * 0.07)),
      sides,
    );
    // Over the lip and down inside, where it turns dark.
    if (!tiny) {
      mesh.tube([line(1), line(1.012)], [wide * 0.96, wide * 0.8], sides, 0.05);
      mesh.tube([line(1.012), line(0.93)], [wide * 0.8, wide * 0.68], sides, 0.75);
    }
    mesh.tube([line(tiny ? 1 : 0.93), line(0.8)], [wide * (tiny ? 0.9 : 0.68), 0], sides, 1);
    mouths.push({ at: line(1), way, wide, foot: start });
  }
  const perches = mouths.map(({ at, way }) => along(at, way, 0.004));
  for (let slot = 0; perches.length < colony.files; slot += 1) {
    const mouth = mouths[slot % mouths.length];
    if (mouth === undefined) break;
    const round = Math.floor(slot / mouths.length);
    const [a, b] = frameOf(mouth.way);
    const turn = round * GOLDEN + slot;
    const layers = Math.max(1, Math.ceil((colony.files - pipes) / pipes));
    const at = mix(mouth.at, mouth.foot, 0.06 + (0.7 * round) / layers);
    const off = mouth.wide * 1.02 + POLYP;
    perches.push(along(along(at, a, Math.cos(turn) * off), b, Math.sin(turn) * off));
  }
  return perches;
}

const GROW = { branch: growBranches, dome: growDome, fan: growFan, tubes: growTubes } as const;

/** Seagrass: a few blades that lean the same way, as the current pulls them. */
function seagrass(mesh: MeshBuilder, at: Vec3, tall: number, random: () => number): void {
  for (let blade = 0; blade < 6; blade += 1) {
    const x = at[0] + (random() - 0.5) * 0.05;
    const z = at[2] + (random() - 0.5) * 0.05;
    const high = tall * (0.6 + random() * 0.5);
    const turn = random() * TAU;
    const [wx, wz] = [Math.cos(turn) * 0.0055, Math.sin(turn) * 0.0055];
    const n = unit(-Math.sin(turn), 0.5, Math.cos(turn));
    let before: [number, number] | null = null;
    for (let step = 0; step <= 5; step += 1) {
      const t = step / 5;
      const lean = high * 0.42 * t * t + Math.sin(t * 5 + turn) * 0.008 * t;
      const thin = 1 - t ** 2 * 0.95;
      const y = at[1] - 0.01 + high * t;
      const edge = (side: number) =>
        mesh.vertex(
          x + side * wx * thin + lean,
          y,
          z + side * wz * thin,
          n[0],
          n[1],
          n[2],
          0.5 - t * 0.5,
        );
      const left = edge(-1);
      const right = edge(1);
      if (before !== null) {
        mesh.triangle(before[0], before[1], right);
        mesh.triangle(before[0], right, left);
      }
      before = [left, right];
    }
  }
}

/** The reef with a coral per colony, and for each colony one place per file. */
export function reefBody(
  colonies: readonly Colony[],
  seed: string,
): { body: BrainBody; perches: Vec3[][] } {
  const random = seededRandom(hashText(`${seed}\ncoral-body`));
  const mesh = new MeshBuilder();
  const columns = 96;
  const rows = 34;
  const rim = (turn: number) =>
    REEF_RADIUS * (1 + 0.035 * Math.sin(turn * 3 + 0.7) + 0.02 * Math.sin(turn * 7));
  // Well below the ground: normals turn away from it, and one close by would flip the ripples'.
  const center: Vec3 = [0, SEABED - 0.25, 0];
  // The sand, then the rock over it: two grounds, so the edge between them stays sharp.
  mesh.use("pale").surface(rows, columns, center, (row, column, out) => {
    const turn = (column / columns) * TAU;
    const edge = row >= rows - 5 ? (row - (rows - 5)) / 4 : 0;
    const ring = Math.min(1, row / (rows - 5)) * (1 - 0.3 * edge * edge);
    const x = Math.cos(turn) * rim(turn) * ring;
    const z = Math.sin(turn) * rim(turn) * ring;
    out[0] = x;
    out[1] = SEABED + 0.005 * Math.sin(x * 40 + Math.sin(z * 14) * 2) * (1 - edge) - 0.12 * edge;
    out[2] = z;
    out[3] = 0.1 + 0.45 * edge;
  });
  mesh.use("stone").surface(rows, columns, center, (row, column, out) => {
    const turn = (column / columns) * TAU;
    const ring = row / (rows - 1);
    const reach =
      REEF_RADIUS * 0.77 * (1 + 0.07 * Math.sin(turn * 5) + 0.05 * Math.sin(turn * 8 + 2));
    const x = Math.cos(turn) * reach * ring;
    const z = Math.sin(turn) * reach * ring;
    const rough = 0.012 * Math.sin(x * 47 + z * 13) * Math.sin(z * 41 - x * 19);
    out[0] = x;
    out[1] = row === rows - 1 ? SEABED - 0.03 : reefGround(x, z) + rough - 0.05 * ring ** 10;
    out[2] = z;
    out[3] = Math.min(0.8, Math.max(0, 0.3 - rough * 26 + (ring > 0.93 ? 0.3 : 0)));
  });
  for (let pebble = 0; pebble < PEBBLES; pebble += 1) {
    const turn = pebble * GOLDEN + 0.4;
    const far = REEF_RADIUS * (0.72 + random() * 0.2);
    const size = 0.016 + random() * 0.035;
    boulder(
      mesh,
      [Math.cos(turn) * far, SEABED + size * 0.35, Math.sin(turn) * far],
      [size, size * 0.7, size],
      4,
      7,
      random,
    );
  }
  const perches: Vec3[][] = [];
  const crowd = colonies.length;
  const detail: Detail = crowd > CROWDED ? "tiny" : crowd > MANY ? "coarse" : "fine";
  for (const colony of colonies) {
    const foot: Vec3 = [colony.x, reefGround(colony.x, colony.z), colony.z];
    mesh.use(colony.material);
    perches.push(
      GROW[colony.kind](mesh, { ...colony, detail }, foot, random).slice(0, colony.files),
    );
  }
  // Small corals and grass in the gaps, so a small project is a reef too.
  const missing = Math.max(5, FEWEST - colonies.length + 3);
  const usual = colonies.length === 0 ? 0.3 : Math.min(0.3, colonies[0]?.size ?? 0.3);
  for (let extra = 0; extra < missing; extra += 1) {
    const turn = extra * GOLDEN + 1.1;
    const far = REEF_RADIUS * (0.5 + 0.3 * ((extra * 0.618) % 1));
    const x = Math.cos(turn) * far;
    const z = Math.sin(turn) * far;
    const { kind, material } = coralOf(extra * 3 + 1);
    mesh.use(material);
    const size = usual * (0.28 + random() * 0.22);
    const filler: Grown = { kind, material, x, z, size, files: 0, detail: "fine" };
    GROW[kind](mesh, filler, [x, reefGround(x, z), z], random);
  }
  mesh.use("leaf");
  for (let tuft = 0; tuft < 16; tuft += 1) {
    const turn = tuft * GOLDEN * 1.7;
    const far = REEF_RADIUS * (0.62 + 0.28 * ((tuft * 0.754) % 1));
    const x = Math.cos(turn) * far;
    const z = Math.sin(turn) * far;
    seagrass(mesh, [x, reefGround(x, z), z], 0.09 + random() * 0.09, random);
  }
  mesh.use("pale");
  for (let shell = 0; shell < 8; shell += 1) {
    const turn = shell * GOLDEN * 2.3 + 0.2;
    const far = REEF_RADIUS * (0.84 + random() * 0.08);
    ball(mesh, [Math.cos(turn) * far, SEABED + 0.004, Math.sin(turn) * far], 0.012, 5, 8, 0.6);
  }
  return { body: mesh.build({ solid: true, ties: 0, links: 0.55 }), perches };
}
