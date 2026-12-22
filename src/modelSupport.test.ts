import { describe, expect, it } from "vitest";

import type { ModelSupport } from "./api";
import { createTranslator, LANGUAGES } from "./i18n";
import { DICTIONARIES } from "./i18n/allLanguages";
import { parseSourceSupport, profileModelSupport, REASON_KEYS, supportRows } from "./modelSupport";

const SUPPORT: ModelSupport = {
  openrouter: { state: "yes" },
  ollama: { state: "no", reason: "config_file_only" },
  lmstudio: { state: "unchecked" },
  llamaapp: { state: "yes" },
  strata: { state: "no", reason: "login_required" },
  unsloth: { state: "unchecked" },
  magnitude: { state: "unchecked" },
};

describe("parseSourceSupport", () => {
  it("reads the three states", () => {
    expect(parseSourceSupport({ state: "yes" })).toEqual({ state: "yes" });
    expect(parseSourceSupport({ state: "no", reason: "login_required" })).toEqual({
      state: "no",
      reason: "login_required",
    });
    expect(parseSourceSupport({ state: "unchecked" })).toEqual({ state: "unchecked" });
  });

  it("counts anything it does not know as not checked", () => {
    for (const value of [
      null,
      undefined,
      "yes",
      {},
      { state: "maybe" },
      { state: "no" },
      { state: "no", reason: "because" },
    ]) {
      expect(parseSourceSupport(value)).toEqual({ state: "unchecked" });
    }
  });
});

describe("profileModelSupport", () => {
  it("is null without an answer", () => {
    expect(profileModelSupport({})).toBeNull();
    expect(profileModelSupport({ modelSupport: null })).toBeNull();
  });

  it("keeps the answer per source and fills a missing source with not checked", () => {
    expect(profileModelSupport({ modelSupport: SUPPORT })).toEqual(SUPPORT);
    // What an older backend might send: the JSON is not typed.
    const partial: unknown = JSON.parse('{"openrouter":{"state":"yes"}}');
    expect(profileModelSupport({ modelSupport: partial })?.ollama).toEqual({ state: "unchecked" });
    expect(profileModelSupport({ modelSupport: partial })?.llamaapp).toEqual({
      state: "unchecked",
    });
    expect(profileModelSupport({ modelSupport: partial })?.strata).toEqual({ state: "unchecked" });
    expect(profileModelSupport({ modelSupport: partial })?.magnitude).toEqual({
      state: "unchecked",
    });
  });
});

describe("supportRows", () => {
  it("puts programs on this machine first, drops the unknown ones and keeps the order", () => {
    const rows = supportRows([
      { id: "a", name: "A", installed: false, modelSupport: SUPPORT },
      { id: "b", name: "B", installed: true, modelSupport: SUPPORT },
      { id: "own", name: "Own", installed: true, modelSupport: null },
      { id: "c", name: "C", installed: true, modelSupport: SUPPORT },
    ]);
    expect(rows.installed.map((row) => row.id)).toEqual(["b", "c"]);
    expect(rows.other.map((row) => row.id)).toEqual(["a"]);
  });
});

describe("reason texts", () => {
  it("exist in every language, each one short and without a dash", () => {
    for (const language of LANGUAGES) {
      const dictionary = DICTIONARIES[language];
      for (const key of Object.values(REASON_KEYS)) {
        const text = dictionary[key];
        expect(text.length, `${language} ${key}`).toBeGreaterThan(0);
        expect(text.length, `${language} ${key}`).toBeLessThanOrEqual(48);
        expect(text).not.toMatch(new RegExp("[\\u2013\\u2014]", "u"));
      }
    }
    expect(createTranslator("en")(REASON_KEYS.login_required)).toBe("Only with a vendor account");
  });
});
