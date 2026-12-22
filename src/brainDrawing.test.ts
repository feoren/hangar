import { describe, expect, it } from "vitest";

import { BRAIN_DRAWINGS, DEFAULT_DRAWING, DRAWING_NAMES, parseBrainDrawing } from "./brainDrawing";
import { loadDrawing } from "./brainKit";
import { createTranslator } from "./i18n";

describe("the drawings of the second brain", () => {
  it("are two, and anything missing or unknown is the one with bodies", () => {
    expect(BRAIN_DRAWINGS).toEqual(["bodies", "points"]);
    expect(DEFAULT_DRAWING).toBe("bodies");
    for (const drawing of BRAIN_DRAWINGS) expect(parseBrainDrawing(drawing)).toBe(drawing);
    for (const value of [undefined, null, "", "Points", "lines", 1, {}]) {
      expect(parseBrainDrawing(value)).toBe("bodies");
    }
  });

  it("each have a name of their own", () => {
    const t = createTranslator("en");
    expect(new Set(BRAIN_DRAWINGS.map((drawing) => t(DRAWING_NAMES[drawing]))).size).toBe(2);
  });

  it("each load the kit of their name", async () => {
    for (const drawing of BRAIN_DRAWINGS) {
      expect((await loadDrawing(drawing)).name).toBe(drawing);
    }
  });
});
