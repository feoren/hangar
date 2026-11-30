/// <reference types="node" />
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { contrastRatio } from "./theme";

// The notes panel in Hangar Note's look (ADR 0037) redefines a few tokens under `.note-look`
// only. Every pair the panel draws keeps WCAG AA (4.5 : 1) in both themes, as Hangar Note's own
// colors test checks its tokens.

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

function theme(light: boolean): Map<string, string> {
  const base = tokens(":root");
  const look = tokens(".notes.note-look");
  if (!light) return new Map([...base, ...look]);
  return new Map([
    ...base,
    ...tokens(':root[data-theme="light"]'),
    ...look,
    ...tokens(':root[data-theme="light"] .notes.note-look'),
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
  for (const light of [false, true]) {
    const values = theme(light);
    const name = light ? "light" : "dark";

    it(`keeps text, muted text and the accent readable on every surface (${name})`, () => {
      for (const surface of ["--bg", "--panel", "--hover", "--selected"]) {
        for (const ink of ["--text", "--muted", "--accent"]) {
          const ratio = contrastRatio(color(values, ink), color(values, surface));
          expect(ratio, `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`keeps the filled "New note" button readable (${name})`, () => {
      const ratio = contrastRatio(color(values, "--on-primary"), color(values, "--primary"));
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("takes Hangar Note's accent, not Hangar's blue", () => {
    expect(theme(false).get("--accent")).toBe("#ffb547");
    expect(theme(true).get("--accent")).toBe("#875801");
  });
});
