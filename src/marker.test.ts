import { describe, expect, it } from "vitest";

import {
  hasMarker,
  MARKER_COLORS,
  MARKER_EMOJIS,
  MARKER_PALETTE,
  MARKER_TONES,
  markerColorParts,
  markerColorName,
  normalizeMarkerColor,
  parseEmoji,
  parseMarker,
  storedEmoji,
} from "./marker";

describe("colors", () => {
  it("accept #rrggbb in any case and store it lowercase", () => {
    expect(normalizeMarkerColor("#1A2b3C")).toBe("#1a2b3c");
    for (const bad of ["", "red", "#123", "#12345g", "123456", null, 5]) {
      expect(normalizeMarkerColor(bad)).toBeNull();
    }
  });

  it("have names for the palette only", () => {
    expect(markerColorName("#E5534B")).toBe("marker.red");
    expect(markerColorName("#000000")).toBeNull();
    expect(markerColorName(null)).toBeNull();
  });

  it("form a palette of eight distinct valid colors", () => {
    expect(MARKER_COLORS).toHaveLength(8);
    expect(new Set(MARKER_COLORS.map((entry) => entry.color)).size).toBe(8);
    for (const entry of MARKER_COLORS) expect(normalizeMarkerColor(entry.color)).toBe(entry.color);
  });

  it("form the big palette: twelve hues in three tones, all distinct and valid", () => {
    const colors = MARKER_PALETTE.flatMap((entry) => MARKER_TONES.map((tone) => entry[tone]));
    expect(colors).toHaveLength(36);
    expect(new Set(colors).size).toBe(36);
    for (const color of colors) expect(normalizeMarkerColor(color)).toBe(color);
  });

  it("keep the earlier eight colors as the medium tones", () => {
    for (const old of MARKER_COLORS) {
      const entry = MARKER_PALETTE.find((hue) => hue.id === old.id);
      expect(entry?.medium).toBe(old.color);
    }
  });

  it("tell hue and tone of a palette color, and nothing of another", () => {
    expect(markerColorParts("#E5534B")).toEqual({ hue: "red", tone: "medium" });
    const gray = MARKER_PALETTE.find((hue) => hue.id === "gray");
    expect(markerColorParts(gray?.vivid ?? null)).toEqual({ hue: "gray", tone: "vivid" });
    expect(markerColorParts("#123456")).toBeNull();
    expect(markerColorParts(null)).toBeNull();
  });

  it("read well on both panels: light tones on the light one, vivid ones on the dark one", () => {
    const channel = (value: number) => {
      const v = value / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((at) => channel(Number.parseInt(hex.slice(at, at + 2), 16)));
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
    };
    for (const entry of MARKER_PALETTE) {
      expect(contrast(entry.light, "#f3f5f8"), `${entry.id} light`).toBeGreaterThanOrEqual(1.85);
      expect(contrast(entry.medium, "#f3f5f8"), `${entry.id} medium`).toBeGreaterThanOrEqual(2.1);
      expect(contrast(entry.vivid, "#151a21"), `${entry.id} vivid`).toBeGreaterThanOrEqual(3);
      expect(contrast(entry.medium, "#151a21"), `${entry.id} medium dark`).toBeGreaterThanOrEqual(
        4,
      );
    }
  });
});

describe("emoji", () => {
  it("accepts short text up to 16 bytes", () => {
    expect(parseEmoji("\u{1F525}")).toBe("\u{1F525}");
    expect(parseEmoji("  \u{2B50} ")).toBe("\u{2B50}");
    // An emoji sequence with a joiner (technologist): 11 bytes.
    expect(parseEmoji("\u{1F468}\u{200D}\u{1F4BB}")).toBe("\u{1F468}\u{200D}\u{1F4BB}");
    expect(parseEmoji("v2")).toBe("v2");
  });

  it("treats empty input as no emoji", () => {
    expect(parseEmoji("")).toBeNull();
    expect(parseEmoji("   ")).toBeNull();
    expect(parseEmoji(null)).toBeNull();
    expect(parseEmoji(undefined)).toBeNull();
  });

  it("rejects long text and control characters", () => {
    expect(parseEmoji("\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}")).toBeUndefined();
    expect(parseEmoji("a\nb")).toBeUndefined();
    expect(parseEmoji("\u0007")).toBeUndefined();
    expect(parseEmoji(42)).toBeUndefined();
    expect(storedEmoji("a\nb")).toBeNull();
  });

  it("offers only valid quick picks", () => {
    for (const emoji of MARKER_EMOJIS) expect(parseEmoji(emoji)).toBe(emoji);
  });
});

describe("parseMarker", () => {
  it("reads color and emoji, dropping invalid parts", () => {
    expect(parseMarker({ color: "#AABBCC", emoji: "\u{1F680}" })).toEqual({
      color: "#aabbcc",
      emoji: "\u{1F680}",
    });
    expect(parseMarker({ color: "blue", emoji: "" })).toEqual({ color: null, emoji: null });
    expect(parseMarker(null)).toEqual({ color: null, emoji: null });
  });

  it("knows when there is something to show", () => {
    expect(hasMarker(undefined)).toBe(false);
    expect(hasMarker({ color: null, emoji: null })).toBe(false);
    expect(hasMarker({ color: "#e5534b", emoji: null })).toBe(true);
  });
});
