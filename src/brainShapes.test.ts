import { describe, expect, it } from "vitest";

import { parseBrainGraph, type BrainGraph } from "./brain";
import { extentOf, frameExtent, homePitch } from "./brainFit";
import { hashText, positionOf, seededRandom, type Vec3 } from "./brainLayout";
import {
  BODY_FLOATS,
  bodyReach,
  FLOCK_FLOATS,
  MATERIALS,
  partsOf,
  PUFF_FLOATS,
  type BrainBody,
} from "./brainMesh";
import { DOME } from "./brainBodySky";
import { dodgeSwarm, moveInto, SWARM_CLEARING } from "./brainOrbits";
import { growBonsai, padSkin, TREE_FOOT } from "./brainBonsai";
import { DUST_COUNT } from "./brainForms";
import { cutLots } from "./brainFormsBuilt";
import { figureOf } from "./brainFormsSky";
import { FLOOR_RADIUS, floorAt } from "./brainBodyMycelium";
import { turnFish } from "./brainBodySwarm";
import { viewMatrix, type Camera } from "./brainStage";
import { bendFor, layoutShape, shapeCores, shapeDust } from "./brainShapes";
import { SHAPE_HEIGHT, SHAPE_RADIUS } from "./brainFormParts";
import { BRAIN_SHAPES, parseBrainShape, type BrainShape } from "./brainShape";
import { advanceMorph, blendBend, blendDust, blendPositions, MORPH_SECONDS } from "./brainGlide";

const FOLDERS = ["src", "docs", "tests", "tools", "src/ui", "src/ui/forms", "scripts", "notes"];

/** A project of about `files` files below a few folders, with notes, links and shared commits. */
function project(files: number, options: { times?: boolean; flat?: boolean } = {}): BrainGraph {
  const nodes: { path: string; kind: string; time?: number }[] = [{ path: "", kind: "dir" }];
  if (options.flat !== true) {
    for (const folder of FOLDERS) nodes.push({ path: folder, kind: "dir" });
  }
  nodes.push({ path: "README.md", kind: "note" }, { path: "package.json", kind: "file" });
  const count = nodes.length;
  for (let index = 0; index < files; index += 1) {
    const folder = options.flat === true ? "" : (FOLDERS[index % FOLDERS.length] ?? "src");
    const note = folder === "docs" || folder === "notes";
    const name = `f${String(index)}.${note ? "md" : "ts"}`;
    nodes.push({
      path: folder === "" ? name : `${folder}/${name}`,
      kind: note ? "note" : "file",
      ...(options.times === false ? {} : { time: 1_700_000_000 + ((index * 7919) % 10_000) * 60 }),
    });
  }
  const synapses = [];
  for (let index = count; index + 5 < nodes.length; index += 7) {
    synapses.push({ from: index, to: index + 5, kind: "link", weight: 1 });
  }
  for (let index = count; index + 3 < nodes.length; index += 5) {
    synapses.push({ from: index, to: index + 3, kind: "together", weight: 2 + (index % 4) });
  }
  const graph = parseBrainGraph({
    root: "C:\\p",
    repoRoot: null,
    nodes,
    synapses,
    truncated: false,
  });
  if (graph === null) throw new Error("no graph");
  return graph;
}

/** A project of 1490 neurons whose `folders` all lie at the top, its files spread over them. */
function manyFolders(folders: number): BrainGraph {
  const nodes: { path: string; kind: string; time?: number }[] = [{ path: "", kind: "dir" }];
  for (let folder = 0; folder < folders; folder += 1) {
    nodes.push({ path: `d${String(folder)}`, kind: "dir" });
  }
  for (let file = 0; nodes.length < 1490; file += 1) {
    const path = `d${String(file % folders)}/f${String(file)}.ts`;
    nodes.push({ path, kind: "file", time: 1_700_000_000 + ((file * 7919) % 10_000) * 60 });
  }
  const graph = parseBrainGraph({
    root: "C:\\p",
    repoRoot: null,
    nodes,
    synapses: [],
    truncated: false,
  });
  if (graph === null) throw new Error("no graph");
  return graph;
}

/** What the graphics card draws for a body: a flock's animal counts once per neuron it carries. */
function bodyCost(body: BrainBody | undefined): { triangles: number; parts: number } {
  if (body === undefined) return { triangles: 0, parts: 0 };
  const { flock } = body;
  // The third value of a pose is the animal's size; 0 for a neuron without one.
  const animals =
    flock === undefined
      ? 1
      : flock.filter((size, at) => at % FLOCK_FLOATS === 2 && size > 0).length;
  return { triangles: (body.indices.length / 3) * animals, parts: partsOf(body).length };
}

const layout = (shape: BrainShape, graph: BrainGraph, seed = "C:\\p") =>
  layoutShape(shape, graph.neurons, graph.synapses, seed);

/**
 * How far from the middle of a screen of `aspect` a point lands, 1 being the edge (the field of
 * view is brainRender.ts's 38 degrees).
 */
function reach(point: Vec3, camera: Camera, aspect: number): number {
  const view = viewMatrix(camera);
  const at = (index: number) => view[index] ?? 0;
  const x = at(0) * point[0] + at(4) * point[1] + at(8) * point[2] + at(12);
  const y = at(1) * point[0] + at(5) * point[1] + at(9) * point[2] + at(13);
  const z = at(2) * point[0] + at(6) * point[1] + at(10) * point[2] + at(14);
  const depth = -z;
  if (depth <= 0.05) return Infinity;
  const focal = 1 / Math.tan((38 * Math.PI) / 180 / 2);
  return Math.max(Math.abs((x * focal) / aspect / depth), Math.abs((y * focal) / depth));
}

describe("shape names", () => {
  it("know fourteen shapes and fall back to the brain for anything else", () => {
    expect(BRAIN_SHAPES).toEqual([
      "brain",
      "galaxy",
      "tree",
      "sphere",
      "helix",
      "nebula",
      "city",
      "solar",
      "coral",
      "mycelium",
      "crystal",
      "constellations",
      "atom",
      "swarm",
    ]);
    for (const shape of BRAIN_SHAPES) expect(parseBrainShape(shape)).toBe(shape);
    for (const value of ["", "cube", 3, null, undefined, {}, "Galaxy"]) {
      expect(parseBrainShape(value)).toBe("brain");
    }
  });
});

describe.each(BRAIN_SHAPES)("the %s shape", (shape) => {
  it("is the same for the same project and changes with the project", () => {
    const graph = project(150);
    const a = layout(shape, graph);
    const b = layout(shape, graph);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(a.regions).toHaveLength(graph.neurons.length);
    if (shape !== "sphere" && shape !== "helix") {
      const other = layout(shape, graph, "D:\\q");
      expect(Array.from(other.positions)).not.toEqual(Array.from(a.positions));
    }
  });

  it("gives every neuron a finite place inside the frame", () => {
    for (const graph of [project(1), project(40), project(400), project(300, { flat: true })]) {
      const { positions } = layout(shape, graph);
      expect(positions).toHaveLength(graph.neurons.length * 3);
      for (let index = 0; index < graph.neurons.length; index += 1) {
        const point = positionOf(positions, index);
        expect(point.every((value) => Number.isFinite(value))).toBe(true);
        expect(Math.hypot(point[0], point[2])).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
        expect(Math.abs(point[1])).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
      }
    }
  });

  it("fills the view without leaving it, from every side and while it moves", () => {
    for (const graph of [project(30), project(400)]) {
      const laid = layout(shape, graph);
      const things: Vec3[] = [...shapeCores(shape, 8)];
      const add = (values: Float32Array, stride: number, every: number) => {
        for (let at = 0; at + 2 < values.length; at += stride * every) {
          things.push([values[at] ?? 0, values[at + 1] ?? 0, values[at + 2] ?? 0]);
        }
      };
      add(laid.positions, 3, 1);
      const dust = laid.body === undefined ? (laid.dust ?? shapeDust(shape)) : null;
      if (dust !== null) add(dust, 4, 3);
      const flock = laid.body?.flock;
      if (flock !== undefined) {
        // The body is one animal: its nose, tail and lowest fin where each of the flock swims.
        for (let index = 0; index < graph.neurons.length; index += 1) {
          const of = (value: number) => flock[index * FLOCK_FLOATS + value] ?? 0;
          const at = positionOf(laid.positions, index);
          const ends: Vec3[] = [
            [0.5, -0.23, 0],
            [-0.56, -0.23, 0],
            [-0.15, -0.44, 0],
          ];
          for (const end of ends) {
            const point = turnFish(end, [of(0), of(1), of(2)]);
            things.push([at[0] + point[0], at[1] + point[1], at[2] + point[2]]);
          }
        }
      } else if (laid.body !== undefined) {
        for (const [values, stride] of bodyReach(laid.body)) {
          add(values, stride, stride === BODY_FLOATS ? 37 : 1);
        }
      }
      if (laid.motion !== undefined) {
        const moved = new Float32Array(laid.positions.length);
        for (const time of [11, 97, 333]) {
          moveInto(laid.motion, laid.positions, time, moved);
          add(moved, 3, 1);
        }
      }
      const extent = extentOf(laid, shapeCores(shape, 8), dust);
      const pitch = homePitch(shape);
      const worst = (aspect: number, fill?: number) => {
        const { middle, distance } = frameExtent(extent, aspect, pitch, fill);
        let most = 0;
        for (let step = 0; step < 12; step += 1) {
          const camera = { yaw: (step / 12) * Math.PI * 2, pitch, distance };
          for (const point of things) {
            most = Math.max(most, reach(point, { ...camera, pan: [0, middle, 0] }, aspect));
          }
        }
        return most;
      };
      // 0.35 and 0.5: narrow panes of the split view, such as one of three columns (ADR 0044).
      for (const aspect of [0.35, 0.5, 0.7, 1, 1.45, 2]) {
        expect(worst(aspect)).toBeLessThanOrEqual(0.98);
        expect(worst(aspect)).toBeGreaterThan(0.8);
      }
      // The minimap, filled to its edge.
      expect(worst(1.4, 1)).toBeLessThanOrEqual(1.04);
    }
  });

  it("has a sound body, if any, inside the frame", () => {
    for (const graph of [project(1), project(60), project(300, { flat: true }), project(900)]) {
      const { body } = layout(shape, graph);
      if (body === undefined) continue;
      const count = body.vertices.length / BODY_FLOATS;
      expect(body.indices.length % 3).toBe(0);
      // Triangles, or gas alone.
      expect(body.indices.length + (body.gas?.length ?? 0)).toBeGreaterThan(0);
      expect((body.gas?.length ?? 0) % PUFF_FLOATS).toBe(0);
      expect(body.gas?.every((value) => Number.isFinite(value)) ?? true).toBe(true);
      for (const part of body.parts ?? []) {
        expect(part.count).toBeGreaterThan(0);
        expect(part.first + part.count).toBeLessThanOrEqual(body.indices.length);
      }
      expect(body.ties).toBeGreaterThanOrEqual(0);
      expect(body.ties).toBeLessThanOrEqual(1);
      // Counted instead of one `expect` per vertex, which would take minutes.
      let bad = body.indices.reduce((sum, index) => sum + (index < count ? 0 : 1), 0);
      for (let index = 0; index < count; index += 1) {
        const at = (offset: number) => body.vertices[index * BODY_FLOATS + offset] ?? NaN;
        const sound =
          Math.hypot(at(0), at(2)) <= SHAPE_RADIUS + 1e-3 &&
          Math.abs(at(1)) <= SHAPE_HEIGHT + 1e-3 &&
          Math.abs(Math.hypot(at(3), at(4), at(5)) - 1) < 1e-3 &&
          at(6) >= 0 &&
          at(6) <= 1 &&
          MATERIALS[at(7)] !== undefined &&
          at(8) > 0 &&
          at(8) <= 1;
        if (!sound) bad += 1;
      }
      expect(bad).toBe(0);
    }
  });

  it("handles a project of one neuron and an empty list", () => {
    const one = parseBrainGraph({
      root: "/x",
      repoRoot: null,
      nodes: [{ path: "", kind: "dir" }],
      synapses: [],
    });
    if (one === null) throw new Error("no graph");
    expect(layout(shape, one, "/x").positions).toHaveLength(3);
    expect(layoutShape(shape, [], [], "/x").positions).toHaveLength(0);
  });

  it("lays out 1500 neurons within the time budget", () => {
    const graph = project(1480);
    expect(graph.neurons.length).toBeGreaterThanOrEqual(1480);
    // Warm up, then take the best of a few runs so a busy machine does not fail the budget.
    layout(shape, graph);
    let best = Infinity;
    for (let run = 0; run < 3; run += 1) {
      const start = performance.now();
      layout(shape, graph);
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(300);
  });

  it("puts the cores inside the frame, apart from each other", () => {
    expect(shapeCores(shape, 0)).toEqual([]);
    const cores = shapeCores(shape, 5);
    expect(cores).toHaveLength(5);
    for (const core of cores) {
      expect(core.every((value) => Number.isFinite(value))).toBe(true);
      expect(Math.hypot(core[0], core[2])).toBeLessThan(SHAPE_RADIUS);
      expect(Math.abs(core[1])).toBeLessThan(SHAPE_HEIGHT);
    }
    for (const [index, core] of cores.entries()) {
      for (const other of cores.slice(index + 1)) {
        expect(
          Math.hypot(core[0] - other[0], core[1] - other[1], core[2] - other[2]),
        ).toBeGreaterThan(0.02);
      }
    }
  });

  it("has dust of a fixed count, finite and inside the frame", () => {
    const dust = shapeDust(shape);
    expect(dust).toHaveLength(DUST_COUNT * 4);
    expect(shapeDust(shape)).toBe(dust);
    for (let index = 0; index < DUST_COUNT; index += 1) {
      const x = dust[index * 4] ?? NaN;
      const y = dust[index * 4 + 1] ?? NaN;
      const z = dust[index * 4 + 2] ?? NaN;
      const scale = dust[index * 4 + 3] ?? NaN;
      expect([x, y, z, scale].every((value) => Number.isFinite(value))).toBe(true);
      expect(scale).toBeGreaterThan(0);
      expect(Math.hypot(x, z)).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
      expect(Math.abs(y)).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
    }
  });

  it("draws its own dust from the project, if any, inside the frame", () => {
    for (const graph of [project(1), project(60), project(900)]) {
      const { dust } = layout(shape, graph);
      if (dust === undefined) continue;
      expect(dust).toHaveLength(DUST_COUNT * 4);
      for (let index = 0; index < DUST_COUNT; index += 1) {
        const point: Vec3 = [
          dust[index * 4] ?? NaN,
          dust[index * 4 + 1] ?? NaN,
          dust[index * 4 + 2] ?? NaN,
        ];
        expect(
          [...point, dust[index * 4 + 3] ?? NaN].every((value) => Number.isFinite(value)),
        ).toBe(true);
        expect(dust[index * 4 + 3] ?? 0).toBeGreaterThan(0);
        expect(Math.hypot(point[0], point[2])).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
        expect(Math.abs(point[1])).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
      }
    }
  });

  it("bends every kind of synapse by a finite amount that keeps arcs in the frame", () => {
    const rule = bendFor(shape);
    for (const kind of ["tree", "link", "together", "thought"] as const) {
      for (const length of [0, 0.1, 0.5, 1, 1.6]) {
        const bend = rule(kind, length);
        expect(Number.isFinite(bend)).toBe(true);
        // Up to 2 an arc's middle only comes nearer to the frame's middle: a tree's long links
        // run through the trunk.
        expect(bend).toBeLessThanOrEqual(shape === "tree" ? 2 : 0.6);
        expect(bend).toBeGreaterThanOrEqual(-2.4);
      }
    }
  });
});

describe("what each shape shows", () => {
  it("puts the root files of a galaxy in the core and keeps folders on their arms", () => {
    const graph = project(300);
    const { positions } = layout("galaxy", graph);
    for (const [index, neuron] of graph.neurons.entries()) {
      if (neuron.parent === 0 && neuron.kind !== "dir") {
        expect(Math.hypot(...positionOf(positions, index))).toBeLessThan(0.3);
      }
    }
  });

  it("keeps every file of a sphere on one shell, its folders just above and its back hidden", () => {
    const graph = project(300);
    const { positions, body } = layout("sphere", graph);
    expect(body?.solid).toBe(true);
    const radii = graph.neurons.map((_, index) => Math.hypot(...positionOf(positions, index)));
    for (const [index, neuron] of graph.neurons.entries()) {
      if (neuron.kind === "dir") {
        expect(radii[index]).toBeGreaterThan(0.72);
        expect(radii[index]).toBeLessThan(0.75);
      } else expect(radii[index]).toBeCloseTo(0.72, 3);
    }
    // The globe hides its inside: the sessions float round it.
    for (const core of shapeCores("sphere", 8)) expect(Math.hypot(...core)).toBeGreaterThan(0.8);
  });

  it("gives every folder of a sphere a field of its own color next to its files", () => {
    const graph = project(60);
    const { positions, body } = layout("sphere", graph);
    if (body === undefined) throw new Error("no body");
    const materials = new Set<number>();
    for (const [index, neuron] of graph.neurons.entries()) {
      if (neuron.kind === "dir") continue;
      const [x, y, z] = positionOf(positions, index);
      let least = Infinity;
      let material = -1;
      for (let at = 0; at < body.vertices.length; at += BODY_FLOATS) {
        const away = Math.hypot(
          (body.vertices[at] ?? 0) - x,
          (body.vertices[at + 1] ?? 0) - y,
          (body.vertices[at + 2] ?? 0) - z,
        );
        if (away >= least) continue;
        least = away;
        material = body.vertices[at + 7] ?? -1;
      }
      expect(least).toBeLessThan(0.04);
      materials.add(material);
    }
    expect(materials.size).toBeGreaterThanOrEqual(FOLDERS.length - 1);
  });

  it("floats the cores of a city close above its roofs, however high they are", () => {
    for (const laid of [layout("city", project(30)), layout("city", project(1480))]) {
      const roofs = Math.max(
        ...Array.from({ length: laid.positions.length / 3 }, (_, index) => {
          const [x, y, z] = positionOf(laid.positions, index);
          return Math.hypot(x, z) < 0.3 ? y : -1;
        }),
      );
      for (const core of shapeCores("city", 5)) {
        const above = core[1] - (laid.coreDrop ?? 0) - roofs;
        expect(above).toBeGreaterThan(0.03);
        expect(above).toBeLessThan(0.2);
      }
    }
  });

  it("orders a helix by time, the oldest below, files without a time at the very bottom", () => {
    const graph = project(200);
    const times = graph.neurons.map((neuron) => neuron.time);
    const { positions } = layout("helix", graph);
    const files = graph.neurons
      .map((neuron, index) => ({ neuron, index }))
      .filter(({ neuron }) => neuron.kind !== "dir");
    // On the way up the time never falls much: compare each file with a far newer one.
    for (const a of files) {
      for (const b of files) {
        const ta = times[a.index];
        const tb = times[b.index];
        if (ta === null || tb === null || ta === undefined || tb === undefined) continue;
        if (tb - ta > 3_000_000) {
          expect(positionOf(positions, b.index)[1]).toBeGreaterThan(
            positionOf(positions, a.index)[1] - 0.06,
          );
        }
      }
    }
    const without = project(120, { times: false });
    const mixed = parseBrainGraph({
      root: "C:\\p",
      repoRoot: null,
      nodes: without.neurons.map((neuron, index) => ({
        path: neuron.path,
        kind: neuron.kind,
        ...(index % 3 === 0 && neuron.kind !== "dir" ? { time: 1_700_000_000 + index } : {}),
      })),
      synapses: [],
    });
    if (mixed === null) throw new Error("no graph");
    const spots = layout("helix", mixed).positions;
    const lowest = mixed.neurons
      .map((neuron, index) => ({ neuron, y: positionOf(spots, index)[1] }))
      .filter(({ neuron }) => neuron.kind !== "dir" && neuron.time === null);
    const highest = mixed.neurons
      .map((neuron, index) => ({ neuron, y: positionOf(spots, index)[1] }))
      .filter(({ neuron }) => neuron.kind !== "dir" && neuron.time !== null);
    const meanOf = (list: { y: number }[]) => list.reduce((sum, { y }) => sum + y, 0) / list.length;
    expect(meanOf(lowest)).toBeLessThan(meanOf(highest));
    // The sessions sit at the top, where the present is.
    expect(shapeCores("helix", 1)[0]?.[1]).toBeGreaterThan(0.5);
  });

  it("keeps a nebula finite and quick for many files in one deep folder", () => {
    // Found in review: 1480 files in one folder below a chain of 11 folders, no synapses. The
    // folder's 1480 tree springs pushed it past its files every round until the coordinates
    // overflowed (4476 of them NaN or Infinity) and the grid put everything in one cell (13 s).
    const chain = Array.from({ length: 11 }, (_, level) =>
      Array.from({ length: level + 1 }, (_, part) => `d${String(part)}`).join("/"),
    );
    for (const folder of ["d0", chain[chain.length - 1] ?? "d0"]) {
      const nodes = [
        { path: "", kind: "dir" },
        ...chain.map((path) => ({ path, kind: "dir" })),
        ...Array.from({ length: 1480 }, (_, index) => ({
          path: `${folder}/f${String(index)}.ts`,
          kind: "file",
        })),
      ];
      const graph = parseBrainGraph({ root: "C:\\p", repoRoot: null, nodes, synapses: [] });
      if (graph === null) throw new Error("no graph");
      const started = performance.now();
      const { positions } = layout("nebula", graph);
      const took = performance.now() - started;
      expect(Array.from(positions).filter((value) => !Number.isFinite(value))).toEqual([]);
      for (let index = 0; index < graph.neurons.length; index += 1) {
        const [x, y, z] = positionOf(positions, index);
        expect(Math.hypot(x, z)).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
        expect(Math.abs(y)).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
      }
      // Generous for a slow CI machine; the broken layout took seconds.
      expect(took).toBeLessThan(1500);
    }
  });

  it("parts neurons that start on the same spot in a nebula", () => {
    const nodes = [
      { path: "", kind: "dir" },
      { path: "a", kind: "dir" },
      ...Array.from({ length: 40 }, (_, index) => ({
        path: `a/f${String(index)}.ts`,
        kind: "file",
      })),
    ];
    const graph = parseBrainGraph({ root: "C:\\p", repoRoot: null, nodes, synapses: [] });
    if (graph === null) throw new Error("no graph");
    const { positions } = layout("nebula", graph);
    const spots = new Set<string>();
    for (let index = 2; index < graph.neurons.length; index += 1) {
      spots.add(
        positionOf(positions, index)
          .map((value) => value.toFixed(4))
          .join(","),
      );
    }
    expect(spots.size).toBe(graph.neurons.length - 2);
  });

  it("pulls files that change together closer in a nebula", () => {
    const graph = project(240);
    const crowd = layout("nebula", graph).positions;
    const without = parseBrainGraph({
      root: "C:\\p",
      repoRoot: null,
      nodes: graph.neurons.map((neuron) => ({ path: neuron.path, kind: neuron.kind })),
      synapses: [],
    });
    if (without === null) throw new Error("no graph");
    const apart = layout("nebula", without).positions;
    const together = graph.synapses.filter((synapse) => synapse.kind === "together");
    const mean = (positions: Float32Array) =>
      together.reduce((sum, { from, to }) => {
        const a = positionOf(positions, from);
        const b = positionOf(positions, to);
        return sum + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      }, 0) / together.length;
    expect(together.length).toBeGreaterThan(10);
    expect(mean(crowd)).toBeLessThan(mean(apart) * 0.8);
  });

  it("puts a bonsai's root files on the moss below its foot and its folders above", () => {
    const graph = project(300);
    const { positions } = layout("tree", graph);
    const foot = positionOf(positions, 0);
    for (const [index, neuron] of graph.neurons.entries()) {
      if (index === 0) continue;
      const point = positionOf(positions, index);
      if (neuron.parent === 0 && neuron.kind !== "dir")
        expect(point[1]).toBeLessThan(foot[1] + 0.02);
      if (neuron.kind === "dir") expect(point[1]).toBeGreaterThan(foot[1]);
    }
  });

  it("arcs over the surface of the sphere and straight along a tree's branches", () => {
    expect(bendFor("sphere")("link", 0.5)).toBeLessThan(0);
    expect(bendFor("sphere")("link", 1.2)).toBeLessThan(bendFor("sphere")("link", 0.3));
    expect(bendFor("tree")("tree", 0.2)).toBe(0);
    expect(bendFor("galaxy")("link", 0.8)).toBeGreaterThan(bendFor("galaxy")("tree", 0.8));
  });
});

describe("what the later shapes show", () => {
  const find = (graph: BrainGraph, path: string) =>
    graph.neurons.findIndex((neuron) => neuron.path === path);

  it("builds a city: folders on the ground, files as buildings, the most active the tallest", () => {
    const graph = project(200);
    const { positions } = layout("city", graph);
    const ground = positionOf(positions, find(graph, "src"))[1];
    for (const [index, neuron] of graph.neurons.entries()) {
      const y = positionOf(positions, index)[1];
      if (neuron.kind === "dir") expect(y).toBeCloseTo(ground, 5);
      else expect(y).toBeGreaterThan(ground + 0.01);
    }
    // The newest file of the project stands taller than the oldest.
    const files = graph.neurons
      .map((neuron, index) => ({ index, time: neuron.time }))
      .filter((entry): entry is { index: number; time: number } => entry.time !== null)
      .sort((a, b) => a.time - b.time);
    const oldest = positionOf(positions, files[0]?.index ?? 0)[1];
    const newest = positionOf(positions, files[files.length - 1]?.index ?? 0)[1];
    expect(newest).toBeGreaterThan(oldest);
  });

  it("builds towers, not needles, in a big city", () => {
    const top = (graph: BrainGraph) => {
      const { positions } = layout("city", graph);
      const ground = positionOf(positions, find(graph, "src"))[1];
      const heights = graph.neurons.map((_, index) => positionOf(positions, index)[1] - ground);
      return Math.max(...heights);
    };
    expect(top(project(60))).toBeGreaterThan(0.5);
    expect(top(project(1400))).toBeLessThan(0.4);
  });

  it("builds the same body every time, and one brain for every project", () => {
    for (const shape of [
      "city",
      "tree",
      "crystal",
      "coral",
      "mycelium",
      "atom",
      "swarm",
    ] as const) {
      const [a, b] = [layout(shape, project(80)), layout(shape, project(80))];
      expect(a.body).toBeDefined();
      expect(a.body?.vertices).toEqual(b.body?.vertices);
    }
    expect(layout("brain", project(80)).body).toBe(layout("brain", project(20)).body);
  });

  it.each([8, 45, 60, 100, 180, 400, 700, 1300])(
    "keeps every body light in a project of %i folders",
    (folders) => {
      const graph = manyFolders(folders);
      for (const shape of BRAIN_SHAPES) {
        const { triangles, parts } = bodyCost(layout(shape, graph).body);
        expect.soft(triangles, `${shape}: triangles`).toBeLessThanOrEqual(200_000);
        expect.soft(parts, `${shape}: parts`).toBeLessThanOrEqual(64);
      }
    },
  );

  it("cuts the city's ground into lots as large as their share, without overlaps", () => {
    const rect = { x: -1, z: -1, w: 2, d: 2 };
    const weights = [9, 5, 3, 3, 1, 1];
    const lots = cutLots(weights, rect);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    for (const [index, lot] of lots.entries()) {
      expect((lot.w * lot.d) / 4).toBeCloseTo((weights[index] ?? 0) / total, 6);
      expect(lot.x).toBeGreaterThanOrEqual(-1 - 1e-9);
      expect(lot.x + lot.w).toBeLessThanOrEqual(1 + 1e-9);
      for (const other of lots.slice(index + 1)) {
        const apart =
          lot.x + lot.w <= other.x + 1e-9 ||
          other.x + other.w <= lot.x + 1e-9 ||
          lot.z + lot.d <= other.z + 1e-9 ||
          other.z + other.d <= lot.z + 1e-9;
        expect(apart).toBe(true);
      }
    }
    expect(cutLots([], rect)).toEqual([]);
  });

  it("puts the most active folder of a solar system on the innermost orbit", () => {
    const nodes = [
      { path: "", kind: "dir" },
      { path: "old", kind: "dir" },
      { path: "old/a.ts", kind: "file", time: 1_000 },
      { path: "new", kind: "dir" },
      { path: "new/b.ts", kind: "file", time: 9_000 },
      { path: "mid", kind: "dir" },
      { path: "mid/c.ts", kind: "file", time: 5_000 },
    ];
    const graph = parseBrainGraph({ root: "/s", repoRoot: null, nodes, synapses: [] });
    if (graph === null) throw new Error("no graph");
    const { positions } = layout("solar", graph, "/s");
    const radius = (path: string) => Math.hypot(...positionOf(positions, find(graph, path)));
    expect(radius("new")).toBeLessThan(radius("mid"));
    expect(radius("mid")).toBeLessThan(radius("old"));
  });

  it("grows a coral per folder on the reef, its files above the folder at its foot", () => {
    const graph = project(300);
    const { positions } = layout("coral", graph);
    const sand = Math.min(...graph.neurons.map((_, index) => positionOf(positions, index)[1]));
    const colony = (folder: string) => {
      const parent = find(graph, folder);
      const foot = positionOf(positions, parent);
      const files = graph.neurons.flatMap((neuron, index) =>
        neuron.parent === parent && neuron.kind !== "dir" ? [positionOf(positions, index)] : [],
      );
      const high = files.reduce((sum, file) => sum + file[1], 0) / files.length;
      const far = Math.max(
        ...files.map((file) => Math.hypot(file[0] - foot[0], file[2] - foot[2])),
      );
      return { foot, high, far };
    };
    for (const folder of FOLDERS) {
      const { foot, high, far } = colony(folder);
      expect(foot[1]).toBeGreaterThanOrEqual(sand - 1e-6);
      expect(high).toBeGreaterThan(foot[1] + 0.05);
      // A colony, not files strewn over the reef.
      expect(far).toBeLessThan(0.6);
    }
  });

  it("sets a mycelium's files on caps above the floor and its folders in the web below", () => {
    const graph = project(400);
    const { positions } = layout("mycelium", graph);
    for (const [index, neuron] of graph.neurons.entries()) {
      const [x, y, z] = positionOf(positions, index);
      expect(Math.hypot(x, z)).toBeLessThan(FLOOR_RADIUS * 1.2);
      if (neuron.kind === "dir" || neuron.parent === 0) expect(y).toBeLessThan(floorAt(0, 0) - 0.1);
      else expect(y).toBeGreaterThan(floorAt(0, 0));
    }
  });

  it("sets the constellations' stars on the dome of the sky, above the hills", () => {
    const graph = project(400);
    const { positions, scales } = layout("constellations", graph);
    expect(scales).toHaveLength(graph.neurons.length);
    for (let index = 0; index < graph.neurons.length; index += 1) {
      const [x, y, z] = positionOf(positions, index);
      const up = (y - DOME.foot) / DOME.height;
      // The frame may have brought the whole sky in a little.
      expect(Math.hypot(x / DOME.radius, up, z / DOME.radius)).toBeGreaterThan(0.95);
      expect(Math.hypot(x / DOME.radius, up, z / DOME.radius)).toBeLessThan(1.03);
      expect(up).toBeGreaterThan(0.04);
    }
    // Bright stars and faint ones.
    expect(Math.max(...(scales ?? []))).toBeGreaterThan(1.5);
    expect(Math.min(...(scales ?? []))).toBeLessThan(0.6);
  });

  it("draws a constellation as one figure whose lines never cross", () => {
    const random = seededRandom(hashText("figures"));
    const side = (a: readonly number[], b: readonly number[], c: readonly number[]) =>
      ((b[0] ?? 0) - (a[0] ?? 0)) * ((c[1] ?? 0) - (a[1] ?? 0)) -
      ((b[1] ?? 0) - (a[1] ?? 0)) * ((c[0] ?? 0) - (a[0] ?? 0));
    let boxes = 0;
    for (let round = 0; round < 400; round += 1) {
      const count = 1 + (round % 9);
      const { spots, lines } = figureOf(count, random);
      expect(spots).toHaveLength(count);
      for (const [x, y] of spots)
        expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThanOrEqual(1.2);
      // Every star hangs on the first one, over the lines.
      const joined = new Set([0]);
      for (let pass = 0; pass < count; pass += 1) {
        for (const [a, b] of lines) if (joined.has(a) || joined.has(b)) joined.add(a).add(b);
      }
      expect(joined.size).toBe(count);
      if (lines.length === count && count > 1) boxes += 1;
      for (const [index, [a, b]] of lines.entries()) {
        for (const [c, d] of lines.slice(index + 1)) {
          if (a === c || a === d || b === c || b === d) continue;
          const [p, q, r, s] = [spots[a], spots[b], spots[c], spots[d]];
          if (!p || !q || !r || !s) throw new Error("a line without its star");
          const cross = side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0;
          expect(cross, `figure of ${String(count)}`).toBe(false);
        }
      }
    }
    // Chains and dippers both turn up.
    expect(boxes).toBeGreaterThan(20);
    expect(boxes).toBeLessThan(200);
  });

  it("spreads the school so that, from the side, few fish hide others", () => {
    const { body, positions } = layout("swarm", project(70));
    const flock = body?.flock;
    if (flock === undefined) throw new Error("no flock");
    const fish = Array.from({ length: flock.length / FLOCK_FLOATS }, (_, index) => index).filter(
      (index) => (flock[index * FLOCK_FLOATS + 2] ?? 0) > 0,
    );
    // Along the school's course and up: how it is first seen.
    const seen = fish.map((index) => {
      const [x, y, z] = positionOf(positions, index);
      const yaw = -1.2;
      return {
        x: x * Math.cos(yaw) - z * Math.sin(yaw),
        y,
        long: flock[index * FLOCK_FLOATS + 2] ?? 0,
      };
    });
    const covered = seen.filter((a, index) =>
      seen.some(
        (b, other) =>
          other !== index &&
          Math.abs(a.x - b.x) < a.long * 0.4 &&
          Math.abs(a.y - b.y) < a.long * 0.14,
      ),
    );
    expect(covered.length / seen.length).toBeLessThan(0.35);
  });

  it("keeps the bonsai's cores beside the trunk, over the moss and below the lowest pad", () => {
    const { pads } = growBonsai(project(300).neurons, "C:\\p");
    const lowest = Math.min(...pads.map((pad) => padSkin(pad, [0, -1, 0])[1]));
    for (const [x, y, z] of shapeCores("tree", 5)) {
      expect(Math.hypot(x, z)).toBeGreaterThan(0.2);
      expect(y).toBeGreaterThan(TREE_FOOT[1] + 0.1);
      expect(y).toBeLessThan(lowest);
    }
  });

  it("puts a crystal's files on its edges and tip, above the folder at its foot", () => {
    const graph = project(200);
    const { positions } = layout("crystal", graph);
    for (const [index, neuron] of graph.neurons.entries()) {
      if (neuron.kind === "dir" || neuron.parent === 0) continue;
      expect(positionOf(positions, index)[1]).toBeGreaterThan(
        positionOf(positions, neuron.parent)[1],
      );
    }
  });

  it("gives every file of the swarm a fish that swims the school's way, and folders none", () => {
    const graph = project(300);
    const { body, positions } = layout("swarm", graph);
    const flock = body?.flock;
    if (flock === undefined) throw new Error("no flock");
    expect(flock).toHaveLength(graph.neurons.length * FLOCK_FLOATS);
    expect(positions).toHaveLength(graph.neurons.length * 3);
    const yaws: number[] = [];
    for (const [index, neuron] of graph.neurons.entries()) {
      const size = flock[index * FLOCK_FLOATS + 2] ?? NaN;
      if (neuron.kind === "dir") expect(size).toBe(0);
      else {
        expect(size).toBeGreaterThan(0.02);
        yaws.push(flock[index * FLOCK_FLOATS] ?? NaN);
      }
    }
    // One direction: no fish looks more than a quarter turn away from another.
    expect(Math.max(...yaws) - Math.min(...yaws)).toBeLessThan(Math.PI / 2);
  });

  it("keeps a constellation's stars closer together than to other figures", () => {
    const graph = project(160);
    const { positions } = layout("constellations", graph);
    const stars = (folder: string) =>
      graph.neurons
        .map((neuron, index) => ({ neuron, index }))
        .filter(
          ({ neuron }) =>
            neuron.kind !== "dir" && neuron.path.startsWith(`${folder}/`) && neuron.depth === 2,
        )
        .map(({ index }) => positionOf(positions, index));
    const middle = (points: Vec3[]): Vec3 => {
      const sum = points.reduce<[number, number, number]>(
        (acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]],
        [0, 0, 0],
      );
      return [sum[0] / points.length, sum[1] / points.length, sum[2] / points.length];
    };
    const a = stars("src");
    const b = stars("tests");
    const ca = middle(a);
    const cb = middle(b);
    const spread = Math.max(...a.map((p) => Math.hypot(p[0] - ca[0], p[1] - ca[1], p[2] - ca[2])));
    expect(Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2])).toBeGreaterThan(spread * 0.5);
  });

  it("puts an atom's own files in the nucleus and deeper neurons on outer shells", () => {
    const graph = project(200);
    const { positions } = layout("atom", graph);
    expect(Math.hypot(...positionOf(positions, find(graph, "package.json")))).toBeLessThan(0.3);
    const shell = (path: string) => Math.hypot(...positionOf(positions, find(graph, path)));
    expect(shell("src")).toBeLessThan(shell("src/ui"));
    expect(shell("src/ui")).toBeLessThan(shell("src/ui/forms"));
  });

  it("leans the orbits of an atom's folder apart, so edge on they are no thick rod", () => {
    const graph = project(200);
    const { motion } = layout("atom", graph);
    if (motion === undefined) throw new Error("no motion");
    const axis = (path: string) => positionOf(motion.axis, find(graph, path));
    const [a, b] = [axis("src"), axis("src/ui")];
    const lean = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    expect(lean).toBeLessThan(0.995);
    // Still one bundle of a folder's own.
    expect(lean).toBeGreaterThan(0.9);
  });
});

describe("the swarm making room", () => {
  const points = Float32Array.from([0, 0, 0, 0.05, 0, 0, 0.5, 0.5, 0.5, 0.19, 0, 0]);

  it("opens a clearing round each working agent and leaves the rest", () => {
    const moved = dodgeSwarm(points, [[0, 0, 0]], SWARM_CLEARING);
    for (let index = 0; index < 4; index += 1) {
      const [x, y, z] = positionOf(moved, index);
      const distance = Math.hypot(x, y, z);
      if (index === 2) expect([x, y, z]).toEqual(positionOf(points, 2));
      else expect(distance).toBeGreaterThanOrEqual(SWARM_CLEARING * 0.8 - 1e-6);
    }
    // The nearest moves the most: the order outward stays.
    expect(positionOf(moved, 3)[0]).toBeGreaterThan(positionOf(moved, 1)[0]);
  });

  it("is the same every time, a new array, and a plain copy without agents", () => {
    const once = dodgeSwarm(points, [[0.1, 0, 0]]);
    expect(Array.from(dodgeSwarm(points, [[0.1, 0, 0]]))).toEqual(Array.from(once));
    const copy = dodgeSwarm(points, []);
    expect(copy).not.toBe(points);
    expect(Array.from(copy)).toEqual(Array.from(points));
  });

  it("floats its cores inside the flock, so the flock parts round them", () => {
    const graph = project(400);
    const { positions } = layout("swarm", graph);
    const [core] = shapeCores("swarm", 1);
    if (core === undefined) throw new Error("no core");
    let near = 0;
    for (let index = 0; index < graph.neurons.length; index += 1) {
      const [x, y, z] = positionOf(positions, index);
      if (Math.hypot(x - core[0], y - core[1], z - core[2]) < SWARM_CLEARING) near += 1;
    }
    expect(near).toBeGreaterThan(0);
    const cleared = dodgeSwarm(positions, [core]);
    for (let index = 0; index < graph.neurons.length; index += 1) {
      const [x, y, z] = positionOf(cleared, index);
      expect(Math.hypot(x - core[0], y - core[1], z - core[2])).toBeGreaterThanOrEqual(
        SWARM_CLEARING * 0.8 - 1e-6,
      );
    }
  });
});

describe("gliding from one shape into the next", () => {
  const from = new Float32Array([0, 0, 0, 1, 1, 1, -1, 0.5, 0.25, 0.2, 0.4, 0.6]);
  const to = new Float32Array([1, 2, 3, 1, 1, 1, 0, 0, 0, -0.2, -0.4, -0.6]);

  it("starts exactly at the old positions and ends exactly at the new ones", () => {
    const out = new Float32Array(from.length);
    blendPositions(from, to, 0, out);
    expect(Array.from(out)).toEqual(Array.from(from));
    blendPositions(from, to, 1, out);
    expect(Array.from(out)).toEqual(Array.from(to));
  });

  it("moves steadily and finitely in between", () => {
    const out = new Float32Array(from.length);
    let before = 0;
    for (let step = 0; step <= 20; step += 1) {
      blendPositions(from, to, step / 20, out);
      expect(Array.from(out).every((value) => Number.isFinite(value))).toBe(true);
      // The first neuron travels (0,0,0) to (1,2,3): its x never goes back.
      expect(out[0]).toBeGreaterThanOrEqual(before - 1e-6);
      before = out[0] ?? 0;
    }
  });

  it("blends dust and arcs the same way", () => {
    const a = new Float32Array([0, 0, 0, 1]);
    const b = new Float32Array([1, 1, 1, 3]);
    const out = new Float32Array(4);
    blendDust(a, b, 0, out);
    expect(Array.from(out)).toEqual([0, 0, 0, 1]);
    blendDust(a, b, 1, out);
    expect(Array.from(out)).toEqual([1, 1, 1, 3]);
    const rule = blendBend(bendFor("brain"), bendFor("sphere"), 0.5);
    const brain = bendFor("brain")("link", 0.5);
    const sphere = bendFor("sphere")("link", 0.5);
    expect(rule("link", 0.5)).toBeCloseTo((brain + sphere) / 2);
    expect(blendBend(bendFor("brain"), bendFor("tree"), 0)("link", 0.5)).toBeCloseTo(brain);
    expect(blendBend(bendFor("brain"), bendFor("tree"), 1)("link", 0.5)).toBeCloseTo(
      bendFor("tree")("link", 0.5),
    );
  });

  it("takes its time and never runs past the end", () => {
    expect(advanceMorph(0, 0)).toBe(0);
    expect(advanceMorph(0, MORPH_SECONDS / 2)).toBeCloseTo(0.5);
    expect(advanceMorph(0.9, 5)).toBe(1);
    expect(advanceMorph(0.3, -1)).toBeCloseTo(0.3);
  });
});
