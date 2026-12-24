import { describe, expect, it } from "vitest";

import { parseBrainGraph, type BrainGraph } from "./brain";
import { GALAXY_DISC } from "./brainForms";
import { positionOf, type BrainLayout, type Vec3 } from "./brainLayout";
import {
  axisDistance,
  circleMiddle,
  circleNeuron,
  discAngle,
  discRate,
  moveInto,
  scaleMotion,
  spinDust,
  stillMotion,
  type DiscSpin,
} from "./brainOrbits";
import { BODY_FLOATS, partsOf } from "./brainMesh";
import { partMatrix } from "./brainRender";
import { layoutShape, shapeDust } from "./brainShapes";
import { BRAIN_SHAPES, type BrainShape } from "./brainShape";
import { SHAPE_HEIGHT, SHAPE_RADIUS } from "./brainFormParts";

const FOLDERS = ["src", "docs", "tests", "tools", "src/ui", "src/ui/forms", "scripts", "notes"];

/** A project of `files` files below a few folders, some in the root, with links. */
function project(files: number): BrainGraph {
  const nodes: { path: string; kind: string; time?: number }[] = [{ path: "", kind: "dir" }];
  for (const folder of FOLDERS) nodes.push({ path: folder, kind: "dir" });
  nodes.push({ path: "README.md", kind: "note" }, { path: "package.json", kind: "file" });
  for (let index = 0; index < files; index += 1) {
    const folder = FOLDERS[index % FOLDERS.length] ?? "src";
    nodes.push({
      path: `${folder}/f${String(index)}.ts`,
      kind: "file",
      time: 1_700_000_000 + ((index * 7919) % 10_000) * 60,
    });
  }
  const synapses = [];
  for (let index = 11; index + 5 < nodes.length; index += 7) {
    synapses.push({ from: index, to: index + 5, kind: "link", weight: 1 });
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

const graph = project(240);
const layout = (shape: BrainShape): BrainLayout =>
  layoutShape(shape, graph.neurons, graph.synapses, "C:\\p");

/** The positions of `shape` at time `t`. */
function at(shape: BrainShape, t: number): Float32Array {
  const laid = layout(shape);
  const out = new Float32Array(laid.positions.length);
  if (laid.motion === undefined) out.set(laid.positions);
  else moveInto(laid.motion, laid.positions, t, out);
  return out;
}

const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const TIMES = [0, 0.5, 7, 33, 120, 600, 3600, 86_400];
const MOVING: readonly BrainShape[] = ["galaxy", "solar", "atom", "swarm"];

describe("the motion inside a shape", () => {
  it("moves only the galaxy, the solar system, the atom and the swarm; every other shape holds still", () => {
    for (const shape of BRAIN_SHAPES) {
      expect(layout(shape).motion !== undefined, shape).toBe(MOVING.includes(shape));
    }
  });

  it.each(MOVING)("starts the %s exactly at its laid out places", (shape) => {
    expect(Array.from(at(shape, 0))).toEqual(Array.from(layout(shape).positions));
  });

  it.each(MOVING)("is the same for the same time and keeps the %s in the frame", (shape) => {
    for (const t of TIMES) {
      const positions = at(shape, t);
      expect(Array.from(positions)).toEqual(Array.from(at(shape, t)));
      for (let index = 0; index < graph.neurons.length; index += 1) {
        const point = positionOf(positions, index);
        expect(point.every((value) => Number.isFinite(value))).toBe(true);
        expect(Math.hypot(point[0], point[2])).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
        expect(Math.abs(point[1])).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
      }
    }
  });

  it.each(MOVING)("turns the %s's dust within the frame, as the shader does", (shape) => {
    const laid = layout(shape);
    const dust = laid.dust ?? shapeDust(shape);
    const disc = laid.motion?.disc ?? null;
    expect(Array.from(spinDust(dust, disc, 0))).toEqual(Array.from(dust));
    for (const t of TIMES) {
      const spun = spinDust(dust, disc, t);
      for (let speck = 0; speck * 4 < spun.length; speck += 1) {
        const x = spun[speck * 4] ?? 0;
        const y = spun[speck * 4 + 1] ?? 0;
        const z = spun[speck * 4 + 2] ?? 0;
        expect(Math.hypot(x, z)).toBeLessThanOrEqual(SHAPE_RADIUS + 1e-3);
        expect(Math.abs(y)).toBeLessThanOrEqual(SHAPE_HEIGHT + 1e-3);
        // The size stays.
        expect(spun[speck * 4 + 3]).toBe(dust[speck * 4 + 3]);
      }
    }
  });

  it("moves nothing that holds still, and leaves a still motion as it is", () => {
    const rest = Float32Array.from([0.1, 0.2, 0.3, -0.4, 0.5, 0.6]);
    const out = new Float32Array(6);
    moveInto(stillMotion(2), rest, 999, out);
    expect(Array.from(out)).toEqual(Array.from(rest));
    expect(Array.from(spinDust(Float32Array.from([0.3, 0, 0, 1]), null, 50))).toEqual([
      Float32Array.from([0.3])[0],
      0,
      0,
      1,
    ]);
  });
});

describe("the solar system", () => {
  const laid = layout("solar");
  const motion = laid.motion;
  if (motion === undefined) throw new Error("no motion");
  const planets = graph.neurons.flatMap((neuron, index) =>
    neuron.parent === 0 && neuron.kind === "dir" ? [index] : [],
  );
  const moons = graph.neurons.flatMap((_, index) =>
    (motion.pivot[index] ?? -1) >= 0 ? [index] : [],
  );

  it("keeps every planet on its orbit and every moon at its distance from its planet", () => {
    expect(planets.length).toBeGreaterThan(3);
    expect(moons.length).toBeGreaterThan(200);
    for (const t of TIMES) {
      const positions = at("solar", t);
      for (const planet of planets) {
        expect(Math.hypot(...positionOf(positions, planet))).toBeCloseTo(
          Math.hypot(...positionOf(laid.positions, planet)),
          5,
        );
      }
      for (const moon of moons) {
        const planet = motion.pivot[moon] ?? 0;
        expect(distance(positionOf(positions, moon), positionOf(positions, planet))).toBeCloseTo(
          distance(positionOf(laid.positions, moon), positionOf(laid.positions, planet)),
          5,
        );
      }
    }
  });

  it("moves the inner planets faster than the outer ones, as Kepler's third law has it", () => {
    const byRadius = [...planets].sort(
      (a, b) =>
        Math.hypot(...positionOf(laid.positions, a)) - Math.hypot(...positionOf(laid.positions, b)),
    );
    const rates = byRadius.map((planet) => Math.abs(motion.rate[planet] ?? 0));
    const radiusOf = (planet = 0) => Math.hypot(...positionOf(laid.positions, planet));
    for (let rank = 1; rank < rates.length; rank += 1) {
      // Planets that share an orbit keep their distance from each other: one speed for all.
      const shared = Math.abs(radiusOf(byRadius[rank]) - radiusOf(byRadius[rank - 1])) < 1e-6;
      if (shared) expect(rates[rank]).toBe(rates[rank - 1]);
      else expect(rates[rank]).toBeLessThan(rates[rank - 1] ?? 0);
    }
    const inner = byRadius[0] ?? 0;
    const outer = byRadius[byRadius.length - 1] ?? 0;
    const ratio = (motion.rate[inner] ?? 0) / (motion.rate[outer] ?? 1);
    const radii =
      Math.hypot(...positionOf(laid.positions, outer)) /
      Math.hypot(...positionOf(laid.positions, inner));
    expect(ratio).toBeCloseTo(radii ** 1.5, 3);
    // Calm: the innermost planet takes at least a minute per orbit.
    expect((2 * Math.PI) / (rates[0] ?? 1)).toBeGreaterThan(60);
  });

  it("moves each planet's ball exactly with its neuron", () => {
    const turns = (laid.body?.parts ?? []).flatMap((part) => (part.turn === null ? [] : part.turn));
    // The sun is the first of them.
    expect(turns).toHaveLength(planets.length + 1);
    for (const t of TIMES) {
      const positions = at("solar", t);
      const places = turns.slice(1).map((turn): Vec3 => {
        const matrix = partMatrix(turn, t);
        const [x, y, z] = turn.pivot;
        const row = (axis: number) =>
          (matrix[axis] ?? 0) * x +
          (matrix[4 + axis] ?? 0) * y +
          (matrix[8 + axis] ?? 0) * z +
          (matrix[12 + axis] ?? 0);
        return [row(0), row(1), row(2)];
      });
      for (const planet of planets) {
        const own = positionOf(positions, planet);
        expect(Math.min(...places.map((place) => distance(place, own)))).toBeLessThan(1e-4);
      }
    }
  });

  it("moves the planets of a crowded system with their neurons too, most of them in few parts", () => {
    const nodes = [{ path: "", kind: "dir" }];
    for (let folder = 0; folder < 300; folder += 1) {
      nodes.push({ path: `d${String(folder)}`, kind: "dir" });
    }
    for (let file = 0; file < 900; file += 1) {
      nodes.push({ path: `d${String((file * file) % 300)}/f${String(file)}.ts`, kind: "file" });
    }
    const crowd = parseBrainGraph({
      root: "/c",
      repoRoot: null,
      nodes,
      synapses: [],
      truncated: false,
    });
    if (crowd === null) throw new Error("no graph");
    const full = layoutShape("solar", crowd.neurons, [], "/c");
    const { body, motion: turning } = full;
    if (body === undefined || turning === undefined) throw new Error("no body");
    // Without the orbits' lines and the sun.
    const parts = partsOf(body).slice(2);
    expect(parts.length).toBeLessThan(60);
    for (const t of [0, 33, 3600]) {
      const positions = new Float32Array(full.positions.length);
      moveInto(turning, full.positions, t, positions);
      const middles = Array.from({ length: 300 }, (_, planet) => positionOf(positions, planet + 1));
      const reached = new Set<number>();
      for (const { first, count, turn } of parts) {
        if (turn === null) throw new Error("a planet that stands still");
        const matrix = partMatrix(turn, t);
        for (let index = first; index < first + count; index += 9) {
          const from = (body.indices[index] ?? 0) * BODY_FLOATS;
          const [x = 0, y = 0, z = 0] = body.vertices.subarray(from, from + 3);
          const row = (axis: number) =>
            (matrix[axis] ?? 0) * x +
            (matrix[4 + axis] ?? 0) * y +
            (matrix[8 + axis] ?? 0) * z +
            (matrix[12 + axis] ?? 0);
          const point: Vec3 = [row(0), row(1), row(2)];
          const apart = middles.map((middle) => distance(middle, point));
          const near = Math.min(...apart);
          // On the skin (or the ring) of one planet, never between two.
          expect(near).toBeLessThan(0.08);
          reached.add(apart.indexOf(near));
        }
      }
      expect(reached.size).toBe(300);
    }
  });

  it("turns the sun about itself and leaves the dotted orbits where they are", () => {
    const dust = laid.dust;
    const disc = motion.disc;
    if (dust === undefined || disc === null) throw new Error("no dust");
    const spun = spinDust(dust, disc, 300);
    let sun = 0;
    let rings = 0;
    for (let speck = 0; speck * 4 < dust.length; speck += 1) {
      const before: Vec3 = [
        dust[speck * 4] ?? 0,
        dust[speck * 4 + 1] ?? 0,
        dust[speck * 4 + 2] ?? 0,
      ];
      const after: Vec3 = [
        spun[speck * 4] ?? 0,
        spun[speck * 4 + 1] ?? 0,
        spun[speck * 4 + 2] ?? 0,
      ];
      if (Math.hypot(...before) < 0.13) {
        if (distance(before, after) > 1e-3 || Math.hypot(...before) < 1e-3) sun += 1;
      } else {
        expect(distance(before, after)).toBeLessThan(1e-6);
        rings += 1;
      }
    }
    expect(sun).toBeGreaterThan(300);
    expect(rings).toBeGreaterThan(1000);
  });
});

describe("the atom", () => {
  const laid = layout("atom");
  const motion = laid.motion;
  if (motion === undefined) throw new Error("no motion");

  it("holds the nucleus still and keeps every electron on its orbit", () => {
    for (const t of TIMES) {
      const positions = at("atom", t);
      for (let index = 0; index < graph.neurons.length; index += 1) {
        const rest = positionOf(laid.positions, index);
        const now = positionOf(positions, index);
        if ((motion.rate[index] ?? 0) === 0) {
          expect(now).toEqual(rest);
          continue;
        }
        // On its circle before the squash: the same distance from the middle.
        const unsquash = (point: Vec3) => Math.hypot(point[0], point[1] / motion.flat, point[2]);
        expect(unsquash(now)).toBeCloseTo(unsquash(rest), 5);
      }
    }
    expect(graph.neurons.some((_, index) => (motion.rate[index] ?? 0) === 0)).toBe(true);
  });

  it("gives each orbit plane its own pace, some the other way round", () => {
    const rates = new Set(Array.from(motion.rate).filter((rate) => rate !== 0));
    expect(rates.size).toBeGreaterThan(3);
    expect([...rates].some((rate) => rate < 0)).toBe(true);
    expect([...rates].some((rate) => rate > 0)).toBe(true);
    for (const rate of rates) expect((2 * Math.PI) / Math.abs(rate)).toBeGreaterThan(30);
  });

  it("does not turn the orbits' dust", () => {
    expect(motion.disc).toBeNull();
  });
});

describe("the swarm", () => {
  const laid = layout("swarm");
  const drift = laid.motion?.drift ?? 0;

  it("carries every fish a little, never far from its place", () => {
    expect(drift).toBeGreaterThan(0);
    for (const t of TIMES.slice(1)) {
      const positions = at("swarm", t);
      let moved = 0;
      for (let index = 0; index < graph.neurons.length; index += 1) {
        const far = distance(positionOf(positions, index), positionOf(laid.positions, index));
        expect(far).toBeLessThan(drift * 3.5);
        if (far > 1e-5) moved += 1;
      }
      expect(moved).toBeGreaterThan(graph.neurons.length * 0.9);
    }
  });

  it("flows calmly: no fish crosses more than a sliver of the stage in a second", () => {
    const [a, b] = [at("swarm", 40), at("swarm", 41)];
    for (let index = 0; index < graph.neurons.length; index += 1) {
      expect(distance(positionOf(a, index), positionOf(b, index))).toBeLessThan(0.02);
    }
  });

  it("shrinks its drift with the layout", () => {
    const motion = stillMotion(1);
    motion.drift = 0.4;
    scaleMotion(motion, 0.5);
    expect(motion.drift).toBeCloseTo(0.2, 9);
  });
});

describe("the galaxy", () => {
  const laid = layout("galaxy");
  const motion = laid.motion;
  if (motion === undefined) throw new Error("no motion");
  const disc = motion.disc;
  if (disc === null) throw new Error("no disc");

  it("turns its spiral fast enough to be seen: about once in 40 seconds", () => {
    const turn = (Math.PI * 2) / discRate(disc, 0.5);
    expect(turn).toBeGreaterThan(30);
    expect(turn).toBeLessThan(50);
  });

  it("turns its core faster than its arms", () => {
    expect(discRate(disc, 0.02)).toBeGreaterThan(discRate(disc, 0.3) * 2);
    expect(discRate(disc, 0.3)).toBeCloseTo(discRate(disc, 0.7), 9);
  });

  it("moves every neuron exactly as the dust round it, so they stay together", () => {
    for (const t of [3, 77, 1234]) {
      const positions = at("galaxy", t);
      for (let index = 0; index < graph.neurons.length; index += 7) {
        const rest = positionOf(laid.positions, index);
        const spun = spinDust(Float32Array.from([...rest, 1]), disc, t);
        const expected: Vec3 = [spun[0] ?? 0, spun[1] ?? 0, spun[2] ?? 0];
        expect(distance(positionOf(positions, index), expected)).toBeLessThan(1e-5);
      }
    }
  });

  it("never winds its arms up: inside and outside stay within a small angle of each other", () => {
    for (const t of TIMES) {
      const lag = discAngle(disc, 0.25, t) - discAngle(disc, 0.75, t);
      expect(Math.abs(lag)).toBeLessThanOrEqual(disc.sway + 1e-9);
    }
  });

  it("scales the disc's core with the layout", () => {
    const motion2 = stillMotion(0);
    motion2.disc = GALAXY_DISC;
    scaleMotion(motion2, 0.5);
    expect(motion2.disc.coreOut).toBeCloseTo(GALAXY_DISC.coreOut / 2, 9);
    expect(motion2.disc.reach).toBeCloseTo(GALAXY_DISC.reach / 2, 9);
    expect(motion2.disc.inner).toBe(GALAXY_DISC.inner);
  });
});

describe("a moon round its planet", () => {
  it("travels with its planet and circles it about the same axis", () => {
    const motion = stillMotion(2);
    const axis: Vec3 = [0, 1, 0];
    circleMiddle(motion, 0, axis, 0.5);
    circleMiddle(motion, 1, axis, 0.5);
    circleNeuron(motion, 1, 0, 1);
    // Planet at (0.5, 0, 0), moon 0.1 further out.
    const rest = Float32Array.from([0.5, 0, 0, 0.6, 0, 0]);
    const out = new Float32Array(6);
    const t = Math.PI;
    moveInto(motion, rest, t, out);
    const planet = positionOf(out, 0);
    const moon = positionOf(out, 1);
    // A quarter orbit (pi / 2 rad) round the middle, a half turn (pi rad) round the planet.
    const quarter: Vec3 = [Math.cos(Math.PI / 2) * 0.5, 0, -Math.sin(Math.PI / 2) * 0.5];
    expect(distance(planet, quarter)).toBeLessThan(1e-6);
    expect(distance(moon, planet)).toBeCloseTo(0.1, 6);
    expect(distance(moon, [quarter[0] - 0.1, 0, quarter[2]])).toBeLessThan(1e-6);
    expect(axisDistance(axis, planet)).toBeCloseTo(0.5, 6);
  });

  it("ignores a neuron as its own pivot", () => {
    const motion = stillMotion(1);
    circleNeuron(motion, 0, 0, 1);
    expect(motion.pivot[0]).toBe(-1);
  });
});

describe("a disc", () => {
  const disc: DiscSpin = {
    axis: [0, 1, 0],
    inner: 1,
    outer: 0,
    coreIn: 0.1,
    coreOut: 0.2,
    sway: 0,
    swayRate: 0,
    reach: 1,
  };
  it("turns its core and leaves the rest when its outer rate is 0", () => {
    expect(discAngle(disc, 0.05, 2)).toBeCloseTo(2, 9);
    expect(discAngle(disc, 0.5, 2)).toBe(0);
    const between = discAngle(disc, 0.15, 2);
    expect(between).toBeGreaterThan(0);
    expect(between).toBeLessThan(2);
  });
});
