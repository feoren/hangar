/// <reference types="node" />
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  appearanceMode,
  appearanceTokens,
  APPEARANCES,
  contrastLevel,
  type Appearance,
} from "./appearance";
import { contrastRatio } from "./theme";

// The notes panel in Hangar Note's look (ADR 0037) redefines a few tokens under `.note-look`
// only. Every pair the panel draws keeps WCAG AA (4.5 : 1) in every appearance, AAA in high
// contrast, as Hangar Note's own colors test checks its tokens.

const CSS = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** The custom properties of the first rule whose selector is exactly `selector`. */
function tokens(selector: string): Map<string, string> {
  for (const match of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if ((match[1] ?? "").trim().replace(/\s+/g, " ") !== selector) continue;
    const found = new Map<string, string>();
    for (const part of (match[2] ?? "").split(";")) {
      const [name, ...rest] = part.split(":");
      if (name !== undefined && rest.length > 0) found.set(name.trim(), rest.join(":").trim());
    }
    return found;
  }
  throw new Error(`no rule ${selector}`);
}

/** What the panel computes in an appearance: the mode's block, the appearance, then its own look. */
function tokensIn(appearance: Appearance): Map<string, string> {
  const light = appearanceMode(appearance) === "light";
  const scoped = (selector: string) => (CSS.includes(`${selector} {`) ? tokens(selector) : []);
  return new Map([
    ...tokens(":root"),
    ...(light ? tokens(':root[data-theme="light"]') : []),
    ...Object.entries(appearanceTokens(appearance, "blue")),
    ...tokens(".notes.note-look"),
    ...(light ? tokens(':root[data-theme="light"] .notes.note-look') : []),
    ...scoped(`:root[data-appearance="${appearance}"] .notes.note-look`),
  ]);
}

function color(values: Map<string, string>, name: string): string {
  const value = values.get(name);
  if (value === undefined || !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`${name} is not a plain color: ${String(value)}`);
  }
  return value;
}

describe("the notes panel in Hangar Note's look", () => {
  for (const appearance of APPEARANCES) {
    const values = tokensIn(appearance);
    const minimum = contrastLevel(appearance) === "AAA" ? 7 : 4.5;

    it(`keeps text, muted text and the accent readable on every surface (${appearance})`, () => {
      for (const surface of ["--bg", "--panel", "--hover", "--selected"]) {
        for (const ink of ["--text", "--muted", "--accent"]) {
          const ratio = contrastRatio(color(values, ink), color(values, surface));
          expect(ratio, `${ink} on ${surface}`).toBeGreaterThanOrEqual(minimum);
        }
      }
    });

    it(`keeps the filled "New note" button readable (${appearance})`, () => {
      const ratio = contrastRatio(color(values, "--on-primary"), color(values, "--primary"));
      expect(ratio).toBeGreaterThanOrEqual(minimum);
    });

    it(`keeps the chosen row apart from the panel (${appearance})`, () => {
      expect(color(values, "--selected")).not.toBe(color(values, "--panel"));
      expect(color(values, "--selected")).not.toBe(color(values, "--bg"));
    });
  }

  it("takes Hangar Note's gold, not Hangar's accent", () => {
    expect(tokensIn("dark").get("--accent")).toBe("#ffb547");
    expect(tokensIn("light").get("--accent")).toBe("#7a4f00");
  });
});
