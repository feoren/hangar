import { describe, expect, it } from "vitest";

import catalogText from "../src-tauri/src/agent_catalog.toml?raw";
import { AGENT_ICON_IDS, agentIcon } from "./agentIcons";
import noticeText from "./assets/agent-icons/NOTICE.md?raw";

const SOURCES = import.meta.glob<string>("./assets/agent-icons/*.svg", {
  eager: true,
  query: "?raw",
  import: "default",
});

/** Vite inlines assets below 4 KB as data URLs, so no icon costs a request of its own. */
const MAX_BYTES = 4096;
const OPENING = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">';
// Monograms only: a tile, an optional hairline border and the letters. No `path`, so no vendor
// logo (recolored or not) can come back into the folder unnoticed.
const ELEMENTS = new Set(["svg", "rect", "text"]);
const ATTRIBUTES = new Set([
  "xmlns",
  "viewBox",
  "width",
  "height",
  "x",
  "y",
  "dy",
  "rx",
  "fill",
  "stroke",
  "stroke-opacity",
  "text-anchor",
  "font-family",
  "font-size",
  "font-weight",
]);
/** WCAG AA for large text: the letters are bold and fill the tile. All but droid.svg reach 4.5. */
const MIN_CONTRAST = 3;

function catalogIds(toml: string): string[] {
  return [...toml.matchAll(/^\[\[agent\]\]\s*\nid = "([^"]+)"/gm)].map((match) => match[1] ?? "");
}

interface Monogram {
  tile: string;
  ink: string;
  letters: string;
}

function monogramOf(svg: string): Monogram {
  const tile = /<rect width="24" height="24" rx="5\.5" fill="(#[0-9A-Fa-f]{6})"\/>/.exec(svg)?.[1];
  const text = /<text [^>]*fill="(#[0-9A-Fa-f]{6})">([^<]+)<\/text>/.exec(svg);
  return { tile: tile ?? "", ink: text?.[1] ?? "", letters: text?.[2] ?? "" };
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

describe("agent icons", () => {
  const ids = catalogIds(catalogText);

  it("reads the catalog", () => {
    expect(ids.length).toBeGreaterThan(20);
    expect(ids).toContain("claude");
  });

  it("has an icon for every catalog agent and none for anything else", () => {
    expect([...AGENT_ICON_IDS].sort()).toEqual([...ids].sort());
    for (const id of ids) expect(agentIcon(id), id).toBeTruthy();
    expect(agentIcon("pwsh")).toBeUndefined();
    expect(agentIcon("constructor")).toBeUndefined();
  });

  it("lists every icon in the notice", () => {
    for (const id of ids) expect(noticeText, id).toContain(`\`${id}.svg\``);
  });

  it("ships only small, static SVG without scripts or outside references", () => {
    const files = Object.entries(SOURCES);
    expect(files).toHaveLength(ids.length);
    for (const [path, svg] of files) {
      expect(new TextEncoder().encode(svg).length, path).toBeLessThanOrEqual(MAX_BYTES);
      expect(svg.startsWith(OPENING), path).toBe(true);
      expect(svg.trimEnd().endsWith("</svg>"), path).toBe(true);
      // No comments, processing instructions, CDATA, entities or style sheets.
      expect(svg, path).not.toMatch(/<[!?]|&|url\(|javascript:|style/i);
      const elements = [...svg.matchAll(/<([A-Za-z][\w:-]*)/g)].map((match) => match[1] ?? "");
      for (const element of elements)
        expect(ELEMENTS.has(element), `${path}: ${element}`).toBe(true);
      const attributes = [...svg.matchAll(/\s([A-Za-z][\w:-]*)="[^"]*"/g)].map(
        (match) => match[1] ?? "",
      );
      for (const attribute of attributes)
        expect(ATTRIBUTES.has(attribute), `${path}: ${attribute}`).toBe(true);
      // The namespace is the only URL.
      expect(svg.match(/https?:/g), path).toHaveLength(1);
    }
  });

  it("draws every icon as a readable monogram with letters of its own", () => {
    const seen = new Map<string, string>();
    for (const [path, svg] of Object.entries(SOURCES)) {
      const { tile, ink, letters } = monogramOf(svg);
      expect(tile, path).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(letters, path).toMatch(/^[A-Za-z]{1,2}$/);
      expect(contrast(tile, ink), path).toBeGreaterThanOrEqual(MIN_CONTRAST);
      // "OC" and "Oc" read as the same badge at 16 px.
      const key = letters.toLowerCase();
      expect(seen.get(key), `${path} repeats ${letters}`).toBeUndefined();
      seen.set(key, path);
    }
  });
});
