/// <reference types="node" />
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { mixColors } from "./attentionLook";
import { DEFAULT_LOOKS } from "./stateLook";
import { lookVariables } from "./stateLookCss";
import { contrastRatio } from "./theme";
import {
  ACCENTS,
  accentColors,
  appearanceMode,
  appearanceOf,
  appearancesOfMode,
  appearanceTokens,
  APPEARANCES,
  contrastLevel,
  contrastPairs,
  contrastProblems,
  minimumContrast,
  MODEL_GROUP_TOKENS,
  parseAccent,
  parseAppearanceSetting,
  parsePairAppearance,
  resolveAppearance,
  surfaces,
  type Accent,
  type Appearance,
  type Surfaces,
} from "./appearance";

const CSS = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** The custom properties of the first rule whose selector is exactly `selector`. */
function block(selector: string): Record<string, string> {
  for (const match of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if ((match[1] ?? "").trim().replace(/\s+/g, " ") !== selector) continue;
    const found: Record<string, string> = {};
    for (const part of (match[2] ?? "").split(";")) {
      const [name, ...rest] = part.split(":");
      if (name !== undefined && name.trim().startsWith("--") && rest.length > 0) {
        found[name.trim()] = rest.join(":").trim();
      }
    }
    return found;
  }
  throw new Error(`no rule ${selector}`);
}

const DARK_BLOCK = block(":root");
const LIGHT_BLOCK = { ...DARK_BLOCK, ...block(':root[data-theme="light"]') };

/** Every token as the window computes it: the mode's block in styles.css, then the appearance's. */
function tokensOnScreen(appearance: Appearance, accent: Accent): Record<string, string> {
  const base = appearanceMode(appearance) === "light" ? LIGHT_BLOCK : DARK_BLOCK;
  return { ...base, ...appearanceTokens(appearance, accent) };
}

describe("stored appearance settings", () => {
  it("keeps the values from before 0.21.0", () => {
    for (const value of ["system", "light", "dark"]) {
      expect(parseAppearanceSetting(value)).toBe(value);
    }
  });

  it("reads every appearance and falls back to System for anything else", () => {
    for (const appearance of APPEARANCES)
      expect(parseAppearanceSetting(appearance)).toBe(appearance);
    for (const value of ["Dark", "auto", "", null, undefined, 1, true, {}]) {
      expect(parseAppearanceSetting(value)).toBe("system");
    }
  });

  it("takes only an appearance of the right mode for each side of the pair", () => {
    expect(parsePairAppearance("paper", "light")).toBe("paper");
    expect(parsePairAppearance("midnight", "dark")).toBe("midnight");
    expect(parsePairAppearance("midnight", "light")).toBe("light");
    expect(parsePairAppearance("fog", "dark")).toBe("dark");
    expect(parsePairAppearance("nonsense", "dark")).toBe("dark");
    expect(parsePairAppearance(undefined, "light")).toBe("light");
  });

  it("reads the accent, blue by default", () => {
    for (const accent of ACCENTS) expect(parseAccent(accent)).toBe(accent);
    expect(parseAccent("red")).toBe("blue");
    expect(parseAccent(undefined)).toBe("blue");
  });
});

describe("resolving an appearance", () => {
  const pair = { light: "paper", dark: "midnight" } as const;

  it("shows the pair's side for the system mode with System", () => {
    expect(resolveAppearance("system", pair, false)).toBe("paper");
    expect(resolveAppearance("system", pair, true)).toBe("midnight");
  });

  it("keeps a fixed choice whatever the system does", () => {
    for (const systemDark of [false, true]) {
      expect(resolveAppearance("fog", pair, systemDark)).toBe("fog");
      expect(resolveAppearance("light", pair, systemDark)).toBe("light");
    }
  });

  it("reads the pair from the settings", () => {
    const prefs = { theme: "system", lightAppearance: "fog", darkAppearance: "twilight" } as const;
    expect(appearanceOf(prefs, false)).toBe("fog");
    expect(appearanceOf(prefs, true)).toBe("twilight");
  });

  it("before 0.21.0's settings look as they did: light and dark by the system", () => {
    const prefs = { theme: "system", lightAppearance: "light", darkAppearance: "dark" } as const;
    expect(appearanceOf(prefs, false)).toBe("light");
    expect(appearanceOf(prefs, true)).toBe("dark");
  });
});

describe("modes", () => {
  it("offers twelve appearances", () => {
    expect(new Set(APPEARANCES).size).toBe(12);
  });

  it("marks each appearance light or dark", () => {
    expect(appearancesOfMode("light")).toEqual(["light", "paper", "sage", "blossom", "fog"]);
    expect(appearancesOfMode("dark")).toEqual([
      "twilight",
      "ocean",
      "plum",
      "espresso",
      "dark",
      "midnight",
      "contrast",
    ]);
  });

  it("holds high contrast to AAA and everything else to AA", () => {
    for (const appearance of APPEARANCES) {
      expect(contrastLevel(appearance)).toBe(appearance === "contrast" ? "AAA" : "AA");
    }
  });

  it("raises program colors in light appearances and further in high contrast", () => {
    expect(minimumContrast("dark")).toBe(1);
    expect(minimumContrast("midnight")).toBe(1);
    expect(minimumContrast("light")).toBe(4.5);
    expect(minimumContrast("fog")).toBe(4.5);
    expect(minimumContrast("contrast")).toBe(7);
  });
});

describe("contrast of every appearance with every accent", () => {
  for (const appearance of APPEARANCES) {
    for (const accent of ACCENTS) {
      it(`${appearance} with ${accent} keeps WCAG ${contrastLevel(appearance)}`, () => {
        const problems = contrastProblems(
          tokensOnScreen(appearance, accent),
          contrastLevel(appearance),
        );
        expect(
          problems.map((p) => `${p.name}: ${p.ratio.toFixed(2)} < ${String(p.minimum)}`),
        ).toEqual([]);
      });
    }
  }
});

describe("the colors of the model groups", () => {
  it("differ from each other in every appearance", () => {
    for (const appearance of APPEARANCES) {
      const tokens = tokensOnScreen(appearance, "blue");
      const colors = MODEL_GROUP_TOKENS.map((name) => tokens[name]);
      expect(colors).not.toContain(undefined);
      expect(new Set([...colors, tokens["--muted"]]).size, appearance).toBe(colors.length + 1);
    }
  });
});

describe("contrast rules", () => {
  const tokens = tokensOnScreen("dark", "blue");

  it("checks text, links, state colors, buttons and controls", () => {
    const names = contrastPairs(tokens, "AA").map((pair) => pair.name);
    for (const name of [
      "--text on --bg",
      "--muted on --hover",
      "--accent on --panel",
      "--accent on --hover",
      "--error on --panel-raised",
      "--on-primary on --primary-hover",
      "--link-3 on --panel",
      "--group-ollama on --panel-raised",
    ]) {
      expect(names).toContain(name);
    }
    // The edges only count in high contrast, where they carry the layout.
    expect(names).not.toContain("--border on --panel");
    expect(contrastPairs(tokens, "AAA").map((pair) => pair.name)).toContain("--border on --panel");
  });

  it("asks 4.5 : 1 of text and 3 : 1 of controls, 7 and 4.5 for AAA", () => {
    const at = (level: "AA" | "AAA", name: string) =>
      contrastPairs(tokens, level).find((pair) => pair.name === name)?.minimum;
    expect(at("AA", "--text on --bg")).toBe(4.5);
    expect(at("AA", "--accent on --hover")).toBe(3);
    expect(at("AAA", "--text on --bg")).toBe(7);
    expect(at("AAA", "--accent on --hover")).toBe(4.5);
  });

  it("reports a pair below its minimum with the ratio it reaches", () => {
    const problems = contrastProblems({ ...tokens, "--muted": "#3a3f47" }, "AA");
    const muted = problems.find((problem) => problem.name === "--muted on --bg");
    expect(muted?.ratio).toBeGreaterThan(1);
    expect(muted?.ratio).toBeLessThan(4.5);
  });

  it("reports a value it cannot measure instead of passing it", () => {
    const problems = contrastProblems({ ...tokens, "--text": "var(--x)" }, "AA");
    expect(problems.some((problem) => problem.name === "--text on --bg")).toBe(true);
  });
});

describe("styles.css and the appearances agree", () => {
  const SURFACE_TOKENS: readonly (readonly [keyof Surfaces, string])[] = [
    ["bg", "--bg"],
    ["panel", "--panel"],
    ["panelRaised", "--panel-raised"],
    ["hover", "--hover"],
    ["border", "--border"],
    ["text", "--text"],
    ["muted", "--muted"],
  ];

  for (const [appearance, css] of [
    ["dark", DARK_BLOCK],
    ["light", LIGHT_BLOCK],
  ] as const) {
    it(`${appearance} carries exactly the block's surfaces and its blue`, () => {
      const own = surfaces(appearance);
      for (const [key, token] of SURFACE_TOKENS) expect(own[key], token).toBe(css[token]);
      const blue = accentColors(appearance, "blue");
      expect(blue.accent).toBe(css["--accent"]);
      expect(blue.primary).toBe(css["--primary"]);
      expect(blue.primaryHover).toBe(css["--primary-hover"]);
      expect(blue.onPrimary).toBe(css["--on-primary"]);
    });
  }

  it("leaves dark as it was: every token it sets is the block's, the selection tint aside", () => {
    const tokens = appearanceTokens("dark", "blue");
    for (const [name, value] of Object.entries(tokens)) {
      if (name === "--md-selection") continue;
      expect(value, name).toBe(DARK_BLOCK[name]);
    }
  });
});

describe("state colors breathe within readable bounds", () => {
  // Working and idle follow --ok, failed --error; the breath's peak is measured against the
  // appearance's own token, not the mode's.
  const STATES = [
    ["working", "--ok"],
    ["idle", "--ok"],
    ["failed", "--error"],
  ] as const;

  for (const appearance of APPEARANCES) {
    it(`keeps the row's text readable at the peak (${appearance})`, () => {
      const tokens = tokensOnScreen(appearance, "blue");
      const variables = lookVariables(DEFAULT_LOOKS, appearance);
      const floor = appearanceMode(appearance) === "light" ? 20 : 10;
      for (const [state, token] of STATES) {
        const high = Number.parseFloat(variables[`--look-${state}-high`] ?? "");
        expect(Number.isFinite(high), state).toBe(true);
        if (high <= floor) continue;
        const color = tokens[token] ?? "";
        const panel = tokens["--panel"] ?? "";
        const background = mixColors(color, high, panel);
        expect(
          contrastRatio(background, tokens["--text"] ?? ""),
          `${state} text`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(background, tokens["--muted"] ?? ""),
          `${state} muted`,
        ).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
