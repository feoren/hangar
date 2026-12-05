// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";

import {
  loadRecent,
  parseRecent,
  pushRecent,
  RECENT_KEEP,
  RECENT_STORAGE_KEY,
  rememberRecent,
} from "./launcherRecent";

describe("pushRecent", () => {
  it("puts the chosen key first and keeps each key once", () => {
    expect(pushRecent(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(pushRecent([], "a")).toEqual(["a"]);
  });

  it("keeps at most the given number", () => {
    const many = Array.from({ length: RECENT_KEEP }, (_, index) => String(index));
    expect(pushRecent(many, "new")).toHaveLength(RECENT_KEEP);
    expect(pushRecent(many, "new")[0]).toBe("new");
    expect(pushRecent(["a", "b"], "c", 2)).toEqual(["c", "a"]);
  });
});

describe("parseRecent", () => {
  it("reads a stored list", () => {
    expect(parseRecent(JSON.stringify(["a", "b"]))).toEqual(["a", "b"]);
  });

  it("drops anything that is not a list of keys", () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent("not json")).toEqual([]);
    expect(parseRecent(JSON.stringify({ a: 1 }))).toEqual([]);
    expect(parseRecent(JSON.stringify(["a", 3, "", "a", null, "b"]))).toEqual(["a", "b"]);
  });
});

describe("rememberRecent", () => {
  afterEach(() => {
    localStorage.removeItem(RECENT_STORAGE_KEY);
  });

  it("stores the chosen key in front of the earlier ones", () => {
    rememberRecent("first");
    rememberRecent("second");
    rememberRecent("first");
    expect(loadRecent()).toEqual(["first", "second"]);
  });

  it("skips sessions, whose ids start again at 1 on every start", () => {
    rememberRecent("settings:general");
    rememberRecent("session:3");
    expect(loadRecent()).toEqual(["settings:general"]);
  });
});
