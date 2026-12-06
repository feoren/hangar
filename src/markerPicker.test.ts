import { describe, expect, it } from "vitest";

import { LANGUAGES } from "./i18n";
import { parseEmoji, storedIcon, parseMarker, hasMarker } from "./marker";
import { searchEmoji, emojiWords } from "./markerEmoji";
import { MARKER_EMOJI_CATEGORIES } from "./markerEmojiData";
import { MARKER_ICON_NAMES } from "./markerIconNames";
import { MARKER_ICON_SHAPES } from "./markerIconShapes";
import { MARKER_ICON_IDS, markerIconMatches, markerIconName } from "./markerIcons";
import { MAX_RECENT_PICKS, parseRecent, withRecent, type MarkerPick } from "./markerRecent";

describe("line icons", () => {
  it("number between 60 and 100, each drawn with at least one shape", () => {
    expect(MARKER_ICON_IDS.length).toBeGreaterThanOrEqual(60);
    expect(MARKER_ICON_IDS.length).toBeLessThanOrEqual(100);
    for (const [id, shape] of Object.entries(MARKER_ICON_SHAPES)) {
      expect(shape.d.length + shape.c.length + shape.r.length, id).toBeGreaterThan(0);
    }
  });

  it("have ids the backend accepts: lower case, digits and hyphens, at most 32 bytes", () => {
    for (const id of MARKER_ICON_IDS) expect(id).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
  });

  it("have a name in each of the 12 languages", () => {
    expect(Object.keys(MARKER_ICON_NAMES).sort()).toEqual([...MARKER_ICON_IDS].sort());
    for (const id of MARKER_ICON_IDS) {
      const names = MARKER_ICON_NAMES[id] ?? [];
      expect(names, id).toHaveLength(LANGUAGES.length);
      for (const name of names) expect(name.trim(), id).not.toBe("");
    }
    expect(markerIconName("rocket", "de")).toBe("Rakete");
    expect(markerIconName("rocket", "zh")).toBe("火箭");
    expect(markerIconName("nope", "en")).toBe("nope");
  });

  it("are found by their name in any language and by their id", () => {
    expect(markerIconMatches("rocket", "rak")).toBe(true);
    expect(markerIconMatches("rocket", "ROCKET")).toBe(true);
    expect(markerIconMatches("rocket", "")).toBe(true);
    expect(markerIconMatches("rocket", "datenbank")).toBe(false);
    expect(markerIconMatches("database", "Datenbank")).toBe(true);
  });

  it("are kept only when this version knows them", () => {
    expect(storedIcon("rocket")).toBe("rocket");
    expect(storedIcon("from-a-newer-version")).toBeNull();
    expect(storedIcon(5)).toBeNull();
    expect(parseMarker({ color: null, emoji: null, icon: "bolt" })).toEqual({
      color: null,
      emoji: null,
      icon: "bolt",
    });
    expect(parseMarker({ icon: "unknown" })).toEqual({ color: null, emoji: null });
    expect(hasMarker({ color: null, emoji: null, icon: "bolt" })).toBe(true);
    expect(hasMarker({ color: null, emoji: null, icon: null })).toBe(false);
  });
});

describe("emoji", () => {
  const all = MARKER_EMOJI_CATEGORIES.flatMap((category) => category.entries);

  it("number several hundred, each valid for the backend and listed once", () => {
    expect(all.length).toBeGreaterThanOrEqual(300);
    expect(new Set(all.map((entry) => entry.emoji)).size).toBe(all.length);
    for (const entry of all) expect(parseEmoji(entry.emoji), entry.emoji).toBe(entry.emoji);
  });

  it("leave out country flags, which Windows draws as two letters", () => {
    for (const entry of all) {
      expect(/[\u{1F1E6}-\u{1F1FF}]/u.test(entry.emoji), entry.emoji).toBe(false);
    }
  });

  it("leave out emoji from 2019 on, which Windows 10 1809 cannot draw as one picture", () => {
    // Code points first released in Emoji 12.0 (2019) or later, and the gender-neutral person with
    // an object (Emoji 12.1), which an older font draws as two pictures side by side.
    const newer =
      /[\u{1F6D5}-\u{1F6D7}\u{1F6DD}-\u{1F6DF}\u{1F6FA}-\u{1F6FC}\u{1F7E0}-\u{1F7F0}\u{1F90C}-\u{1F90F}\u{1F93F}\u{1F94C}\u{1F971}\u{1F972}\u{1F977}-\u{1F979}\u{1F97B}\u{1F9A3}-\u{1F9AF}\u{1F9BA}-\u{1F9BF}\u{1F9C3}-\u{1F9CB}\u{1F9CD}-\u{1F9CF}\u{1FA70}-\u{1FAFF}]|\u{1F9D1}‍/u;
    for (const entry of all) expect(newer.test(entry.emoji), entry.words).toBe(false);
  });

  it("are searched by their words and their category", () => {
    const rocket = searchEmoji("rocket").flatMap((category) => category.entries);
    expect(rocket.map((entry) => entry.emoji)).toContain("\u{1F680}");
    const faces = searchEmoji("faces");
    expect(faces.map((category) => category.id)).toEqual(["faces"]);
    expect(searchEmoji("zzzz-no-such-word")).toEqual([]);
    expect(searchEmoji("").length).toBe(MARKER_EMOJI_CATEGORIES.length);
    expect(searchEmoji("fire flame").flatMap((c) => c.entries).length).toBeGreaterThan(0);
  });

  it("name themselves for screen readers", () => {
    expect(emojiWords("\u{1F680}")).toContain("rocket");
    expect(emojiWords("x")).toBeNull();
  });
});

describe("recently used", () => {
  const rocket: MarkerPick = { kind: "icon", value: "rocket" };
  const fire: MarkerPick = { kind: "emoji", value: "\u{1F525}" };

  it("puts the newest first and does not repeat", () => {
    expect(withRecent(withRecent([], rocket), fire)).toEqual([fire, rocket]);
    expect(withRecent([fire, rocket], rocket)).toEqual([rocket, fire]);
  });

  it("keeps at most a dozen", () => {
    let list: MarkerPick[] = [];
    for (const id of MARKER_ICON_IDS.slice(0, 20))
      list = withRecent(list, { kind: "icon", value: id });
    expect(list).toHaveLength(MAX_RECENT_PICKS);
    expect(list[0]?.value).toBe(MARKER_ICON_IDS[19]);
  });

  it("reads stored data leniently", () => {
    expect(
      parseRecent([
        rocket,
        { kind: "icon", value: "gone-in-this-version" },
        { kind: "emoji", value: "" },
        { kind: "emoji", value: "\u{1F525}" },
        { kind: "other", value: "x" },
        rocket,
        7,
        null,
      ]),
    ).toEqual([rocket, fire]);
    expect(parseRecent("nonsense")).toEqual([]);
  });
});
