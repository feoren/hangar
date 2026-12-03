/// <reference types="node" />
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// The sub-agent count (SubAgentCount.tsx, styles.css "Sub-agent count"): a red dot right after a
// session's title that never shrinks, while the title gives way; on the collapsed rail the same
// dot on the badge's corner, outside the flow. White digits must stay readable in both themes.

const CSS = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Declarations of every top level rule whose selector list contains `selector`. */
function declarations(selector: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? "").split(",").map((part) => part.trim().replace(/\s+/g, " "));
    if (!selectors.includes(selector)) continue;
    for (const part of (match[2] ?? "").split(";")) {
      const [name, ...rest] = part.split(":");
      if (name !== undefined && rest.length > 0) found.set(name.trim(), rest.join(":").trim());
    }
  }
  return found;
}

/** WCAG 2.2 relative luminance of a `#rrggbb` color. */
function luminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) => {
    const c = ((value >> shift) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

describe("the sub-agent count beside the title", () => {
  it("stays whole in the line's flow while the name gives way with an ellipsis", () => {
    const dot = declarations(".subagent-count");
    expect(dot.get("flex")).toBe("none");
    expect(dot.has("position")).toBe(false);
    const name = declarations(".session-name > .session-title");
    expect(name.get("flex")).toBe("0 1 auto");
    expect(name.get("min-width")).toBe("0");
    expect(declarations(".session-title").get("text-overflow")).toBe("ellipsis");
  });

  it("shares the title's room, which keeps the old title's share of the line", () => {
    const room = declarations(".session-title-row .session-name");
    expect(room.get("display")).toBe("flex");
    expect(room.get("flex")).toBe("1 1 0");
    expect(room.get("min-width")).toBe("var(--title-min)");
    // With a dot the name itself still keeps --title-min: the dot's 16 px plus the 5 px gap.
    expect(declarations(".subagent-count").get("min-width")).toBe("16px");
    expect(room.get("gap")).toBe("5px");
    expect(
      declarations(".session-title-row .session-name:has(> .subagent-count)").get("min-width"),
    ).toBe("calc(var(--title-min) + 21px)");
  });

  it("does not animate", () => {
    const rules = declarations(".subagent-count");
    expect(rules.has("animation")).toBe(false);
    expect(rules.has("transition")).toBe(false);
  });
});

describe("the sub-agent count on the rail", () => {
  it("lies on the badge's corner, outside the flow", () => {
    const rail = declarations(".rail-subagents");
    expect(rail.get("position")).toBe("absolute");
    expect(rail.has("top") && rail.has("right")).toBe(true);
    expect(declarations(".rail-session").get("position")).toBe("relative");
  });
});

describe("the sub-agent count's colors", () => {
  it("are red with white digits of at least 4.5 : 1 in both themes", () => {
    const fg = declarations(":root").get("--subagent-count-fg") ?? "";
    expect(fg).toBe("#ffffff");
    const dark = declarations(":root").get("--subagent-count-bg") ?? "";
    const light = declarations(':root[data-theme="light"]').get("--subagent-count-bg") ?? "";
    for (const bg of [dark, light]) {
      expect(bg).toMatch(/^#[0-9a-f]{6}$/);
      // Red: the red channel well above green and blue.
      const value = Number.parseInt(bg.slice(1), 16);
      expect(value >> 16).toBeGreaterThan(2 * ((value >> 8) & 255));
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
    }
    // Light mode takes --danger's red itself.
    expect(light).toBe(declarations(':root[data-theme="light"]').get("--danger"));
  });
});
