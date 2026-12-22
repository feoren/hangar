import { describe, expect, it } from "vitest";

import { parseBrainGraph, type BrainGraph } from "./brain";
import { BRAIN_DESIGNS, DESIGN_NAMES, DESIGN_SHOWS, parseBrainDesign } from "./brainDesign";
import {
  contrast,
  contrastOf,
  DESIGN_LOOKS,
  designLook,
  designPalette,
  heatLevels,
  hexRgb,
  rampColor,
  readableOn,
  STATE_CONTRAST,
  type DesignLook,
  standardSurface,
} from "./brainDesigns";
import { MATERIALS } from "./brainMesh";
import type { BrainPalette, Rgb } from "./brainStage";

const HEX = /^#[0-9a-f]{6}$/i;
const COLORS = [
  "base",
  "text",
  "file",
  "note",
  "dir",
  "root",
  "dust",
  "tree",
  "link",
  "together",
  "impulse",
] as const;

const looks: [string, DesignLook][] = Object.entries(DESIGN_LOOKS).flatMap(([name, pair]) => [
  [`${name} dark`, pair.dark],
  [`${name} light`, pair.light],
]);

const TOKENS: BrainPalette = {
  dark: true,
  file: [0.1, 0.2, 0.3],
  note: [0.1, 0.2, 0.3],
  dir: [0.1, 0.2, 0.3],
  root: [0.1, 0.2, 0.3],
  dust: [0.1, 0.2, 0.3],
  tree: [0.1, 0.2, 0.3],
  link: [0.1, 0.2, 0.3],
  together: [0.1, 0.2, 0.3],
  tints: [
    [0, 0, 1],
    [0, 1, 0],
    [1, 1, 0],
    [1, 0.5, 0],
    [0, 0.6, 0],
    [1, 0, 0],
  ],
  halo: 0.55,
  heat: null,
  surface: standardSurface(true, [0, 0, 0]),
};

describe("design names", () => {
  it("know the standard look and eight designs, each with a name and a line", () => {
    expect(BRAIN_DESIGNS).toEqual([
      "standard",
      "blueprint",
      "neon",
      "ink",
      "biolume",
      "terminal",
      "thermal",
      "aurora",
      "kintsugi",
    ]);
    for (const design of BRAIN_DESIGNS) {
      expect(parseBrainDesign(design)).toBe(design);
      expect(DESIGN_NAMES[design]).toMatch(/^brain\.design\./);
      expect(DESIGN_SHOWS[design]).toMatch(/^brain\.designShows\./);
    }
    for (const value of ["", "sepia", 2, null, undefined, {}, "Neon"]) {
      expect(parseBrainDesign(value)).toBe("standard");
    }
  });
});

describe("the table of designs", () => {
  it("has a look for every design but the standard one, in both themes", () => {
    for (const design of BRAIN_DESIGNS) {
      if (design === "standard") {
        expect(designLook(design, true)).toBeNull();
        expect(designLook(design, false)).toBeNull();
        continue;
      }
      expect(designLook(design, true)).toBe(DESIGN_LOOKS[design].dark);
      expect(designLook(design, false)).toBe(DESIGN_LOOKS[design].light);
    }
  });

  it.each(looks)("%s: hex colors, a background and readable text on it", (_name, look) => {
    for (const part of COLORS) expect(look[part]).toMatch(HEX);
    for (const stop of look.heat ?? []) expect(stop).toMatch(HEX);
    expect(look.background.length).toBeGreaterThan(0);
    expect(look.halo).toBeGreaterThan(0);
    expect(look.halo).toBeLessThanOrEqual(1);
    expect(contrast(look.text, look.base)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(looks)("%s: draws light on dark ground or ink on light ground", (_name, look) => {
    // The files must stand out from the ground they are drawn on.
    expect(contrast(look.file, look.base)).toBeGreaterThanOrEqual(3);
    expect(contrast(look.note, look.base)).toBeGreaterThanOrEqual(3);
  });

  it.each(looks)("%s: every step of its heat ramp stands out from its ground", (_name, look) => {
    for (const stop of look.heat ?? []) {
      expect(contrast(stop, look.base)).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(looks)("%s: the agents' states stay visible on its ground", (_name, look) => {
    // A theme's state colors are made for its own panel: dark ones for a light theme, light ones
    // for a dark theme. Either set must show on every design's ground once it is drawn there.
    const base = hexRgb(look.base);
    const themes: Rgb[][] = [
      // Dark theme: the default edge colors (green, cream, cream, green, red).
      [
        hexRgb("#57ab5a"),
        hexRgb("#f2e3c7"),
        hexRgb("#f2e3c7"),
        hexRgb("#57ab5a"),
        hexRgb("#f47067"),
      ],
      // Light theme: their text colors.
      [
        hexRgb("#146c2e"),
        hexRgb("#6b5a2e"),
        hexRgb("#6b5a2e"),
        hexRgb("#146c2e"),
        hexRgb("#b21d28"),
      ],
      // Worst cases: a state color equal to the ground, a mid grey.
      [base, [0.5, 0.5, 0.5]],
    ];
    for (const states of themes) {
      const palette = designPalette({ ...TOKENS, tints: [[0, 0, 0], ...states] }, look, null);
      for (const tint of palette.tints.slice(1)) {
        expect(contrastOf(tint, base)).toBeGreaterThanOrEqual(STATE_CONTRAST - 1e-9);
      }
    }
  });

  it("puts ink on light paper in the light theme", () => {
    const ink = DESIGN_LOOKS.ink.light;
    expect(ink.glow).toBe(false);
    expect(contrast(ink.base, "#ffffff")).toBeLessThan(1.25);
    expect(DESIGN_LOOKS.blueprint.light.glow).toBe(false);
  });
});

describe("the palette of a design", () => {
  it("takes the table's colors and keeps the agents' state colors of the theme", () => {
    const neon = DESIGN_LOOKS.neon.dark;
    const palette = designPalette(TOKENS, neon, null);
    expect(palette.file).toEqual(hexRgb(neon.file));
    expect(palette.link).toEqual(hexRgb(neon.link));
    expect(palette.tints[0]).toEqual(hexRgb(neon.impulse));
    expect(palette.tints.slice(1)).toEqual(TOKENS.tints.slice(1));
    expect(palette.halo).toBe(neon.halo);
    expect(palette.dark).toBe(true);
    expect(palette.heat).toBeNull();
    expect(designPalette(TOKENS, DESIGN_LOOKS.ink.light, null).dark).toBe(false);
  });

  it("colors by age only where the design asks for it", () => {
    const levels = new Float32Array([0, 0.5, 1]);
    const thermal = designPalette(TOKENS, DESIGN_LOOKS.thermal.dark, levels);
    expect(thermal.heat?.levels).toBe(levels);
    expect(thermal.heat?.ramp).toHaveLength(DESIGN_LOOKS.thermal.dark.heat?.length ?? 0);
    expect(designPalette(TOKENS, DESIGN_LOOKS.terminal.dark, levels).heat).toBeNull();
  });

  it("leaves a readable color alone and lifts a faint one only as far as needed", () => {
    const ink = hexRgb("#211e19");
    const green = hexRgb("#57ab5a");
    expect(readableOn(green, ink)).toBe(green);
    const faint = hexRgb("#3a3328");
    const lifted = readableOn(faint, ink);
    expect(contrastOf(lifted, ink)).toBeGreaterThanOrEqual(3);
    expect(lifted[0]).toBeGreaterThan(faint[0]);
    // On light paper a pale color darkens instead.
    const paper = hexRgb("#f6efe1");
    const darkened = readableOn(hexRgb("#efe3c8"), paper);
    expect(contrastOf(darkened, paper)).toBeGreaterThanOrEqual(3);
    expect(darkened[0]).toBeLessThan(hexRgb("#efe3c8")[0]);
  });

  it("reads hex colors and mixes along a ramp", () => {
    expect(hexRgb("#ff8000")).toEqual([1, 128 / 255, 0]);
    expect(hexRgb("red")).toEqual([0, 0, 0]);
    const ramp = [hexRgb("#000000"), hexRgb("#ffffff")];
    expect(rampColor(ramp, 0)).toEqual([0, 0, 0]);
    expect(rampColor(ramp, 1)).toEqual([1, 1, 1]);
    expect(rampColor(ramp, 0.5)).toEqual([0.5, 0.5, 0.5]);
    expect(rampColor(ramp, 7)).toEqual([1, 1, 1]);
    expect(rampColor(ramp, Number.NaN)).toEqual([0, 0, 0]);
  });
});

describe("heat by age", () => {
  const NOW = new Date(2026, 11, 8, 15, 0, 0);
  const at = (days: number) => Math.floor(NOW.getTime() / 1000 - days * 86_400);

  function graph(): BrainGraph {
    const value = parseBrainGraph({
      root: "/p",
      repoRoot: null,
      nodes: [
        { path: "", kind: "dir" },
        { path: "src", kind: "dir" },
        { path: "src/today.ts", kind: "file", time: at(0.1) },
        { path: "src/week.ts", kind: "file", time: at(6) },
        { path: "old", kind: "dir" },
        { path: "old/year.ts", kind: "file", time: at(400) },
        { path: "old/month.md", kind: "note", time: at(30) },
        { path: "old/unknown.ts", kind: "file" },
      ],
      synapses: [],
    });
    if (value === null) throw new Error("no graph");
    return value;
  }

  it("is hottest today, cools with age and is cold when old or unknown", () => {
    const { neurons } = graph();
    const levels = heatLevels(neurons, NOW);
    const of = (path: string) => levels[neurons.findIndex((neuron) => neuron.path === path)] ?? -1;
    expect(of("src/today.ts")).toBe(1);
    expect(of("src/week.ts")).toBeLessThan(1);
    expect(of("old/month.md")).toBeLessThan(of("src/week.ts"));
    expect(of("old/year.ts")).toBe(0);
    expect(of("old/unknown.ts")).toBe(0);
    expect(of("src/week.ts")).toBeGreaterThan(0.3);
  });

  it("makes a folder as warm as its warmest file", () => {
    const { neurons } = graph();
    const levels = heatLevels(neurons, NOW);
    const of = (path: string) => levels[neurons.findIndex((neuron) => neuron.path === path)] ?? -1;
    expect(of("src")).toBe(1);
    expect(of("old")).toBe(of("old/month.md"));
    expect(of("")).toBe(1);
  });
});

describe("the body's surface", () => {
  it("is complete and in hex colors in every design, each with a character of its own", () => {
    const seen = new Set<string>();
    for (const [, look] of looks) {
      const { materials, rim, seam, rimStrength, seamStrength, fill, edge } = look.surface;
      expect(Object.keys(materials).sort()).toEqual([...MATERIALS].sort());
      for (const color of [...Object.values(materials), rim, seam]) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/);
      }
      for (const share of [rimStrength, seamStrength, fill, edge]) {
        expect(share).toBeGreaterThanOrEqual(0);
        expect(share).toBeLessThanOrEqual(1);
      }
      seen.add(JSON.stringify(look.surface));
    }
    // The dark ones keep one look in both themes.
    expect(seen.size).toBe(new Set(looks.map(([, look]) => look)).size);
  });

  it("is glass: it carries its color thinly, so the neurons stay the strongest", () => {
    for (const [name, look] of looks) {
      const { surface } = designPalette(TOKENS, look, null);
      expect(surface.fill, name).toBeLessThanOrEqual(0.6);
      expect(surface.edge, name).toBeGreaterThanOrEqual(surface.fill);
      for (const [material, color] of Object.entries(surface.materials)) {
        const part = (at: 0 | 1 | 2) =>
          surface.base[at] * (1 - surface.fill) + color[at] * surface.fill;
        const face: Rgb = [part(0), part(1), part(2)];
        expect(contrastOf(hexRgb(look.file), surface.base), `${name}: ${material}`).toBeGreaterThan(
          contrastOf(face, surface.base),
        );
      }
    }
  });

  it("has only the app's cool tones in the standard design, nothing like flesh or wood", () => {
    for (const dark of [true, false]) {
      const { materials } = standardSurface(dark, [0, 0, 0]);
      for (const [material, [r, g, b]] of Object.entries(materials)) {
        // Blue leads, or blue and green together (the one teal).
        expect(b, material).toBeGreaterThan(r);
        expect(b, material).toBeGreaterThanOrEqual(g * 0.9);
      }
    }
  });

  it("fades into the design's own ground", () => {
    for (const [, look] of looks) {
      expect(designPalette(TOKENS, look, null).surface.base).toEqual(hexRgb(look.base));
    }
    expect(standardSurface(false, [1, 1, 1]).base).toEqual([1, 1, 1]);
    expect(standardSurface(false, [1, 1, 1])).not.toEqual(standardSurface(true, [1, 1, 1]));
  });
});
