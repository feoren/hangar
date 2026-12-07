// The traffic light's words and numbers (ADR 0022).

import { describe, expect, it } from "vitest";

import { createTranslator } from "./i18n";
import { fitDots, fitLabel, fitTooltip, formatGigabytes } from "./modelFit";

const t = createTranslator("en");
const de = createTranslator("de");
const GIB = 1024 ** 3;

describe("dots and words", () => {
  it("gives every stop its own dots and word", () => {
    expect([fitDots("green"), fitDots("yellow"), fitDots("red"), fitDots("unknown")]).toEqual([
      "●●●",
      "●●○",
      "●○○",
      "?",
    ]);
    expect(fitLabel("green", t)).toBe("Smooth");
    expect(fitLabel("yellow", t)).toBe("Slow");
    expect(fitLabel("red", t)).toBe("Too big");
    expect(fitLabel("unknown", de)).toBe("Größe unbekannt");
  });
});

describe("formatGigabytes", () => {
  it("rounds a need up and a capacity down", () => {
    expect(formatGigabytes(9.04 * GIB, "up", "en")).toBe("9.1 GB");
    expect(formatGigabytes(12.04 * GIB, "down", "en")).toBe("12 GB");
    expect(formatGigabytes(12 * GIB, "up", "en")).toBe("12 GB");
    expect(formatGigabytes(0, "down", "en")).toBe("0 GB");
  });

  it("writes the decimal in the language's format", () => {
    expect(formatGigabytes(9.5 * GIB, "down", "de")).toBe("9,5 GB");
    expect(formatGigabytes(9.5 * GIB, "down", "en")).toBe("9.5 GB");
  });
});

describe("fitTooltip", () => {
  const base = { need: 9 * GIB, vram: 12 * GIB, ram: 32 * GIB };

  it("names the numbers and that it is an estimate, per stop", () => {
    expect(fitTooltip({ level: "green", ...base, need: 9.5 * GIB }, de, "de")).toBe(
      "Passt in deine Grafikkarte: braucht etwa 9,5 GB von 12 GB. Läuft flüssig. Das ist eine Schätzung: Modellgröße plus Platz für den Kontext, kein Messwert.",
    );
    expect(fitTooltip({ level: "yellow", ...base, need: 20 * GIB }, t, "en")).toBe(
      "Needs about 20 GB, the graphics card has 12 GB. The rest goes into main memory (32 GB), so it runs much slower. This is an estimate: model size plus room for the context, not a measurement.",
    );
    expect(fitTooltip({ level: "red", ...base, need: 60 * GIB }, t, "en")).toContain(
      "Too big for this PC: needs about 60 GB, more than the graphics card (12 GB) and main memory (32 GB) together.",
    );
  });

  it("never shows a fitting need above the memory it fits in", () => {
    // 11.95 GiB fits 11.99 GiB; rounding the need up would read "12 GB of 11.9 GB".
    const tip = fitTooltip(
      { level: "green", need: 11.95 * GIB, vram: 11.99 * GIB, ram: base.ram },
      t,
      "en",
    );
    expect(tip).toContain("needs about 11.9 GB of 11.9 GB");
    // A miss never reads as equal: the need rounds up, the memory down.
    const miss = fitTooltip(
      { level: "yellow", need: 12.01 * GIB, vram: 12 * GIB, ram: base.ram },
      t,
      "en",
    );
    expect(miss).toContain("Needs about 12.1 GB, the graphics card has 12 GB.");
  });

  it("words shared memory and a missing graphics card", () => {
    expect(fitTooltip({ level: "green", ...base, unified: true }, t, "en")).toContain(
      "Fits in the memory the graphics may use: needs about 9 GB of 12 GB.",
    );
    expect(fitTooltip({ level: "red", ...base, need: 60 * GIB, unified: true }, t, "en")).toContain(
      "Too big for the memory the graphics may use: needs about 60 GB, 12 GB allowed.",
    );
    expect(fitTooltip({ level: "yellow", ...base, vram: 0 }, t, "en")).toContain(
      "No dedicated graphics card found: runs in main memory and needs about 9 GB of 32 GB.",
    );
  });

  it("says it does not know instead of inventing a value", () => {
    expect(fitTooltip({ level: "unknown" }, t, "en")).toBe(
      "Hangar does not know this model's size or this PC's hardware, so there is no estimate here.",
    );
    // A stop without its numbers is no stop.
    expect(fitTooltip({ level: "green" }, t, "en")).toContain("does not know");
  });
});
