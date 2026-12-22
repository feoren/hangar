import { describe, expect, it } from "vitest";

import type { Neuron } from "./brain";
import { labelAnchor, labelFolders, MAX_LABELS, placeLabels } from "./brainLabels";

const neuron = (kind: Neuron["kind"], parent: number, name: string): Neuron => ({
  kind,
  parent,
  name,
  path: name,
  depth: parent === 0 ? 1 : 2,
  time: null,
});

const NEURONS: Neuron[] = [
  { ...neuron("dir", -1, ""), depth: 0 },
  neuron("dir", 0, "docs"),
  neuron("dir", 0, "src"),
  neuron("dir", 0, "empty"),
  neuron("dir", 2, "ui"),
  neuron("file", 0, "README.md"),
  neuron("note", 1, "a.md"),
  neuron("file", 2, "b.ts"),
  neuron("file", 4, "c.ts"),
];

describe("labelFolders", () => {
  it("names the top folders by the files below them, the biggest first", () => {
    expect(labelFolders(NEURONS)).toEqual([
      { index: 2, name: "src", files: [7, 8] },
      { index: 1, name: "docs", files: [6] },
    ]);
    expect(labelFolders(NEURONS, 1)).toHaveLength(1);
    expect(labelFolders([])).toEqual([]);
  });

  it("never names more than a few", () => {
    const many: Neuron[] = [{ ...neuron("dir", -1, ""), depth: 0 }];
    for (let index = 0; index < 20; index += 1) many.push(neuron("dir", 0, `f${String(index)}`));
    for (let index = 0; index < 20; index += 1) many.push(neuron("file", index + 1, "x"));
    expect(labelFolders(many)).toHaveLength(MAX_LABELS);
  });
});

describe("labelAnchor", () => {
  const positions = Float32Array.from([0.5, 0.1, 0, 0.7, 0.1, 0]);

  it("stands just outside the folder's files, seen from the middle", () => {
    const [x, y, z] = labelAnchor("sphere", [0, 1], positions);
    expect(x).toBeGreaterThan(0.7);
    expect(x).toBeLessThan(0.85);
    expect(y).toBeGreaterThan(0.1);
    expect(z).toBeCloseTo(0);
  });

  it("stands above the roofs of a city, and above files round the middle", () => {
    const [x, y] = labelAnchor("city", [0, 1], positions);
    expect(x).toBeCloseTo(0.6);
    expect(y).toBeCloseTo(0.15);
    const around = labelAnchor("sphere", [0, 1], Float32Array.from([0.3, 0, 0, -0.3, 0, 0]));
    expect(around[0]).toBeCloseTo(0);
    expect(around[1]).toBeCloseTo(0.05);
  });
});

describe("placeLabels", () => {
  const stage = { width: 400, height: 300 };
  const at = (x: number, y: number, front = true) => ({ x, y, width: 60, height: 16, front });

  it("centers a name on its point and keeps it inside the stage", () => {
    expect(placeLabels([at(200, 150)], stage)).toEqual([{ left: 170, top: 142 }]);
    expect(placeLabels([at(5, 2)], stage)).toEqual([{ left: 6, top: 6 }]);
    expect(placeLabels([at(398, 299)], stage)).toEqual([{ left: 334, top: 278 }]);
  });

  it("hides a name that would cover an earlier one, lies behind or outside", () => {
    expect(placeLabels([at(200, 150), at(230, 155), at(200, 190)], stage)).toEqual([
      { left: 170, top: 142 },
      null,
      { left: 170, top: 182 },
    ]);
    // A hidden name takes no room from the next one.
    expect(placeLabels([at(200, 150, false), at(200, 150)], stage)[1]).not.toBeNull();
    expect(placeLabels([at(-20, 150), at(200, 400)], stage)).toEqual([null, null]);
    expect(placeLabels([at(20, 20)], { width: 50, height: 300 })).toEqual([null]);
  });
});
