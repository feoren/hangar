// The looks of the second brain (ADR 0040, "Designs"): one table that sets, per design and for the
// dark and the light theme, the stage's background, the colors of neurons, synapses, impulses and
// dust, and how strongly everything glows. The standard design keeps the theme's own tokens
// (brainController.ts `readPalette`); every other design replaces them from this table, and only
// the agents' state colors stay the theme's, since they carry meaning. Pure, tested in
// brainDesigns.test.ts.

import type { Neuron } from "./brain";
import type { BrainDesign } from "./brainDesign";
import type { BrainPalette, Rgb } from "./brainRender";
import { changedToday } from "./brainToday";

/** One design in one theme. Colors are CSS hex colors; `background` is any CSS background. */
export interface DesignLook {
  /** Draws like light on a dark ground (additive); otherwise like ink on paper. */
  glow: boolean;
  /** The stage behind the brain. */
  background: string;
  /** Text on the stage (its notices); at least 4.5 : 1 against `base`. */
  text: string;
  /** The plain color under `background`, for the contrast check and the settings' tile. */
  base: string;
  file: string;
  note: string;
  dir: string;
  root: string;
  dust: string;
  tree: string;
  link: string;
  together: string;
  /** The impulses that come on their own and the search's flight. */
  impulse: string;
  /** How strongly the soft halo round each point shows. */
  halo: number;
  /** Colors neurons by age instead of kind, from cold (old) to hot (today). */
  heat?: readonly string[];
}

/** A grid of thin lines over `base`, like drafting paper. */
function grid(line: string, base: string): string {
  return [
    `linear-gradient(${line} 1px, transparent 1px) 0 0 / 24px 24px`,
    `linear-gradient(90deg, ${line} 1px, transparent 1px) 0 0 / 24px 24px`,
    base,
  ].join(", ");
}

const BLUEPRINT_DARK: DesignLook = {
  glow: true,
  background: grid(
    "rgba(150, 200, 255, 0.08)",
    "radial-gradient(ellipse at 50% 40%, #17426f, #0b2342)",
  ),
  base: "#0f2d52",
  text: "#d6e8ff",
  file: "#e9f4ff",
  note: "#9fd8ff",
  dir: "#7ea7d4",
  root: "#ffffff",
  dust: "#5d8fcb",
  tree: "#8db8e8",
  link: "#bfe6ff",
  together: "#7fd4ff",
  impulse: "#ffffff",
  halo: 0.3,
};

const BLUEPRINT_LIGHT: DesignLook = {
  glow: false,
  background: grid("rgba(29, 78, 160, 0.1)", "#eef4fb"),
  base: "#eef4fb",
  text: "#173f73",
  file: "#1d4f9a",
  note: "#0b6f9c",
  dir: "#5a7da6",
  root: "#0b2a52",
  dust: "#a8c1df",
  tree: "#7393bb",
  link: "#1b67b8",
  together: "#2b86ad",
  impulse: "#0b3f8a",
  halo: 0.12,
};

const NEON: DesignLook = {
  glow: true,
  background:
    "radial-gradient(ellipse 120% 60% at 50% 100%, rgba(255, 45, 170, 0.28), transparent 65%), linear-gradient(180deg, #0b0220 0%, #170433 55%, #2a0742 100%)",
  base: "#170433",
  text: "#f9dcff",
  file: "#ff4fd8",
  note: "#2ee6ff",
  dir: "#a07cff",
  root: "#fff3b0",
  dust: "#7b3cff",
  tree: "#9b5cff",
  link: "#2ee6ff",
  together: "#ffb347",
  impulse: "#c9fbff",
  halo: 0.8,
};

const INK_LIGHT: DesignLook = {
  glow: false,
  background:
    "radial-gradient(ellipse at 30% 20%, rgba(255, 255, 255, 0.55), transparent 60%), #f3ecdc",
  base: "#f3ecdc",
  text: "#3a3226",
  file: "#2b2620",
  note: "#8c2a1b",
  dir: "#6f6555",
  root: "#15110c",
  dust: "#bcae95",
  tree: "#8e8370",
  link: "#8c2a1b",
  together: "#2c4d6a",
  impulse: "#b3311b",
  halo: 0.08,
};

const INK_DARK: DesignLook = {
  glow: false,
  background:
    "radial-gradient(ellipse at 30% 20%, rgba(255, 240, 210, 0.05), transparent 60%), #211e19",
  base: "#211e19",
  text: "#ece3d0",
  file: "#f1e8d5",
  note: "#ef9a7d",
  dir: "#b6ab93",
  root: "#fffaf0",
  dust: "#5c5546",
  tree: "#8f8672",
  link: "#ef9a7d",
  together: "#a5c6de",
  impulse: "#ffab7a",
  halo: 0.1,
};

const BIOLUME: DesignLook = {
  glow: true,
  background: "radial-gradient(ellipse 90% 80% at 50% 35%, #07343f 0%, #031b24 55%, #010b10 100%)",
  base: "#031b24",
  text: "#c9fff3",
  file: "#3dffd0",
  note: "#62b8ff",
  dir: "#2d9a92",
  root: "#e2fff8",
  dust: "#1d6f86",
  tree: "#1e7179",
  link: "#8a86ff",
  together: "#3fe8a2",
  impulse: "#c4fff2",
  halo: 0.9,
};

const TERMINAL: DesignLook = {
  glow: true,
  background:
    "repeating-linear-gradient(0deg, rgba(60, 255, 120, 0.04) 0 1px, transparent 1px 3px), radial-gradient(ellipse at 50% 45%, #06180b, #020804)",
  base: "#041006",
  text: "#86ffa6",
  file: "#3dff7f",
  note: "#c2ff5c",
  dir: "#22a650",
  root: "#dcffe4",
  dust: "#156b30",
  tree: "#1d8040",
  link: "#a7ff6b",
  together: "#5cffbb",
  impulse: "#eaffee",
  halo: 0.45,
};

const THERMAL: DesignLook = {
  glow: true,
  background: "radial-gradient(ellipse at 50% 45%, #140a26, #060310)",
  base: "#0d0619",
  text: "#ffd9b3",
  file: "#ff7a2f",
  note: "#ff7a2f",
  dir: "#7a3ccf",
  root: "#fff4c2",
  dust: "#2c2060",
  tree: "#4a2f8a",
  link: "#d9367f",
  together: "#ff8a2a",
  impulse: "#ffffff",
  halo: 0.7,
  heat: ["#4a5ef0", "#7b34d6", "#c42f8f", "#f2512b", "#ffa51f", "#fff2a6"],
};

// Northern lights over a night sky: green and violet curtains, cool white stars.
const AURORA: DesignLook = {
  glow: true,
  background:
    "radial-gradient(ellipse 70% 45% at 25% 10%, rgba(70, 255, 180, 0.26), transparent 70%), radial-gradient(ellipse 75% 50% at 80% 18%, rgba(150, 90, 255, 0.3), transparent 70%), linear-gradient(180deg, #081a2b 0%, #0a1024 60%, #060816 100%)",
  base: "#0a1428",
  text: "#dff7f0",
  file: "#7dffcf",
  note: "#b79bff",
  dir: "#4fb3a8",
  root: "#ffffff",
  dust: "#3f6f9a",
  tree: "#3f8f8c",
  link: "#b48cff",
  together: "#6fd3ff",
  impulse: "#e8fff6",
  halo: 0.7,
};

// Kintsugi, the Japanese art of mending with gold: gold seams on black lacquer or white porcelain.
const KINTSUGI_DARK: DesignLook = {
  glow: true,
  background: "radial-gradient(ellipse at 35% 25%, #2a211c 0%, #15100e 60%, #0c0908 100%)",
  base: "#15100e",
  text: "#f6e6c4",
  file: "#f2c866",
  note: "#ffeec2",
  dir: "#b3873c",
  root: "#fff8e6",
  dust: "#6b4f2a",
  tree: "#9a7333",
  link: "#ffd980",
  together: "#e08a5a",
  impulse: "#fff6da",
  halo: 0.4,
};

const KINTSUGI_LIGHT: DesignLook = {
  glow: false,
  background:
    "radial-gradient(ellipse at 30% 20%, rgba(255, 255, 255, 0.8), transparent 60%), #eef0ee",
  base: "#eef0ee",
  text: "#33302a",
  file: "#8a6410",
  note: "#3b5568",
  dir: "#7d7768",
  root: "#2a2620",
  dust: "#a89a76",
  tree: "#b08d3c",
  link: "#a87a16",
  together: "#5a7f94",
  impulse: "#8f6200",
  halo: 0.1,
};

/**
 * Every design but the standard one, in the dark and the light theme. Blueprint, ink and kintsugi
 * follow the theme (ink is at its best on light paper); neon, bioluminescence, terminal, thermal
 * and aurora are dark by nature and keep their dark stage in the light theme, like a screen inside
 * the window.
 */
export const DESIGN_LOOKS: Record<
  Exclude<BrainDesign, "standard">,
  { dark: DesignLook; light: DesignLook }
> = {
  blueprint: { dark: BLUEPRINT_DARK, light: BLUEPRINT_LIGHT },
  neon: { dark: NEON, light: NEON },
  ink: { dark: INK_DARK, light: INK_LIGHT },
  biolume: { dark: BIOLUME, light: BIOLUME },
  terminal: { dark: TERMINAL, light: TERMINAL },
  thermal: { dark: THERMAL, light: THERMAL },
  aurora: { dark: AURORA, light: AURORA },
  kintsugi: { dark: KINTSUGI_DARK, light: KINTSUGI_LIGHT },
};

/** The look of `design` in the dark or the light theme; `null` for the standard design. */
export function designLook(design: BrainDesign, dark: boolean): DesignLook | null {
  if (design === "standard") return null;
  const pair = DESIGN_LOOKS[design];
  return dark ? pair.dark : pair.light;
}

/** `#rrggbb` as 0..1 RGB; black for anything else (the table holds hex colors only). */
export function hexRgb(hex: string): Rgb {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (match === null) return [0, 0, 0];
  return [
    parseInt(match[1] ?? "0", 16) / 255,
    parseInt(match[2] ?? "0", 16) / 255,
    parseInt(match[3] ?? "0", 16) / 255,
  ];
}

/** The color at `level` (0 to 1) along `ramp`, mixed between its two nearest stops. */
export function rampColor(ramp: readonly Rgb[], level: number): Rgb {
  if (ramp.length === 0) return [1, 1, 1];
  const at = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0)) * (ramp.length - 1);
  const low = Math.floor(at);
  const a = ramp[low] ?? [1, 1, 1];
  const b = ramp[Math.min(ramp.length - 1, low + 1)] ?? a;
  const t = at - low;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** A year: anything older is as cold as it gets. */
const COLDEST_DAYS = 365;
/** The warmest a file of yesterday or before gets; today's files alone are hot. */
const BEFORE_TODAY = 0.85;

/**
 * How warm each neuron is for the thermal design, 0 (old or unknown) to 1 (changed today): a file
 * cools with the log of its age in days over a year, so last week still reads warm and last year
 * cold; a folder is as warm as the warmest file below it.
 */
export function heatLevels(neurons: readonly Neuron[], now: Date): Float32Array {
  const levels = new Float32Array(neurons.length);
  const seconds = now.getTime() / 1000;
  for (const [index, neuron] of neurons.entries()) {
    if (neuron.kind === "dir" || neuron.time === null) continue;
    if (changedToday(neuron.time, now)) {
      levels[index] = 1;
      continue;
    }
    const days = Math.max(0, (seconds - neuron.time) / 86_400);
    levels[index] = BEFORE_TODAY * Math.max(0, 1 - Math.log1p(days) / Math.log1p(COLDEST_DAYS));
  }
  for (let index = neurons.length - 1; index > 0; index -= 1) {
    const parent = neurons[index]?.parent ?? -1;
    if (parent >= 0) levels[parent] = Math.max(levels[parent] ?? 0, levels[index] ?? 0);
  }
  return levels;
}

/**
 * The palette of a design: the table's colors over `tokens` (the theme's palette, read for the
 * design's way of drawing, so the agents' state colors suit its ground). `levels` colors the
 * neurons by age where the design asks for it.
 */
export function designPalette(
  tokens: BrainPalette,
  look: DesignLook,
  levels: Float32Array | null,
): BrainPalette {
  const heat =
    look.heat === undefined || levels === null
      ? null
      : { ramp: look.heat.map((color) => hexRgb(color)), levels };
  return {
    dark: look.glow,
    file: hexRgb(look.file),
    note: hexRgb(look.note),
    dir: hexRgb(look.dir),
    root: hexRgb(look.root),
    dust: hexRgb(look.dust),
    tree: hexRgb(look.tree),
    link: hexRgb(look.link),
    together: hexRgb(look.together),
    // The states keep the theme's colors, nudged only where one would fade into the design's
    // ground (a theme's state colors are made for its own panel, not for ink's dark paper).
    tints: [
      hexRgb(look.impulse),
      ...tokens.tints.slice(1).map((tint) => readableOn(tint, hexRgb(look.base))),
    ],
    halo: look.halo,
    heat,
  };
}

/** WCAG's relative luminance of a hex color. */
export function luminance(hex: string): number {
  return luminanceOf(hexRgb(hex));
}

/** WCAG's relative luminance of a color with channels from 0 to 1. */
export function luminanceOf([r, g, b]: Rgb): number {
  const channel = (value: number) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG's contrast ratio of two hex colors, 1 to 21. */
export function contrast(a: string, b: string): number {
  return contrastOf(hexRgb(a), hexRgb(b));
}

/** WCAG's contrast ratio of two colors with channels from 0 to 1. */
export function contrastOf(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminanceOf(a), luminanceOf(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/** The contrast a state's color keeps on a design's ground: WCAG's 3 : 1 for graphics. */
export const STATE_CONTRAST = 3;

/**
 * `color` as it is when it already stands out from `base` by `min`, else mixed toward white (on a
 * dark ground) or black (on a light one) in small steps until it does. Hue stays recognizable,
 * since it only moves as far as needed.
 */
export function readableOn(color: Rgb, base: Rgb, min: number = STATE_CONTRAST): Rgb {
  if (contrastOf(color, base) >= min) return color;
  const target = luminanceOf(base) < 0.18 ? 1 : 0;
  let mixed = color;
  for (let step = 1; step <= 20; step += 1) {
    const share = step / 20;
    mixed = [
      color[0] + (target - color[0]) * share,
      color[1] + (target - color[1]) * share,
      color[2] + (target - color[2]) * share,
    ];
    if (contrastOf(mixed, base) >= min) return mixed;
  }
  return mixed;
}
