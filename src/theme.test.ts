import { describe, expect, it } from "vitest";

import { contrastRatio, TERMINAL_THEMES, type AnsiColor } from "./theme";

const ANSI: readonly AnsiColor[] = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
];

describe("contrastRatio", () => {
  it("computes according to WCAG", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });
});

describe("terminal colors", () => {
  it("light theme text colors are readable on its light gray (AA)", () => {
    const theme = TERMINAL_THEMES.light;
    expect(contrastRatio(theme.foreground, theme.background)).toBeGreaterThanOrEqual(7);
    for (const color of ANSI) {
      expect(contrastRatio(theme[color], theme.background), color).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("dark theme text colors are readable, except black", () => {
    const theme = TERMINAL_THEMES.dark;
    expect(contrastRatio(theme.foreground, theme.background)).toBeGreaterThanOrEqual(7);
    for (const color of ANSI.filter((c) => c !== "black")) {
      expect(contrastRatio(theme[color], theme.background), color).toBeGreaterThanOrEqual(3);
    }
  });
});
