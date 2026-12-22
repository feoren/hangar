// Loading one language at a time (i18n.ts). Every test starts from a fresh module without any
// loaded texts, as a window does; `failing` languages cannot be read.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Language } from "./i18n";
import { DICTIONARIES } from "./i18n/allLanguages";

const LANGUAGE_FILES = {
  de: "./i18n/de",
  en: "./i18n/en",
  fr: "./i18n/fr",
  ja: "./i18n/ja",
} as const;

async function freshI18n(failing: readonly (keyof typeof LANGUAGE_FILES)[] = []) {
  vi.resetModules();
  for (const language of failing) {
    vi.doMock(LANGUAGE_FILES[language], () => {
      throw new Error("chunk missing");
    });
  }
  return import("./i18n");
}

const cancelIn = (language: Language) => DICTIONARIES[language]["common.cancel"];

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const file of Object.values(LANGUAGE_FILES)) vi.doUnmock(file);
  vi.restoreAllMocks();
});

describe("loadStartLanguage", () => {
  it("loads only the chosen language", async () => {
    const i18n = await freshI18n();
    expect(i18n.LANGUAGES.filter(i18n.isLanguageLoaded)).toEqual([]);
    await i18n.loadStartLanguage("fr");
    expect(i18n.LANGUAGES.filter(i18n.isLanguageLoaded)).toEqual(["fr"]);
    expect(i18n.translate("fr", "common.cancel")).toBe(cancelIn("fr"));
    expect(i18n.agentDescriptionKey("claude")).toBe("agent.claude.description");
  });

  it("shows English when the chosen language cannot be read", async () => {
    const i18n = await freshI18n(["fr"]);
    await i18n.loadStartLanguage("fr");
    expect(i18n.textLanguage("fr")).toBe("en");
    expect(i18n.createTranslator("fr")("common.cancel")).toBe(cancelIn("en"));
    i18n.setCurrentLanguage("fr");
    expect(i18n.t("common.cancel")).toBe(cancelIn("en"));
  });

  it("shows any readable language when English fails too", async () => {
    const i18n = await freshI18n(["fr", "en"]);
    await i18n.loadStartLanguage("fr");
    expect(i18n.translate("fr", "common.cancel")).toBe(cancelIn("de"));
  });
});

describe("createLanguageSwitch", () => {
  it("is ready once the texts are there", async () => {
    const i18n = await freshI18n();
    await i18n.loadStartLanguage("de");
    const switchLanguage = i18n.createLanguageSwitch();
    expect(await switchLanguage("ja")).toBe("ready");
    expect(i18n.translate("ja", "common.cancel")).toBe(cancelIn("ja"));
    expect(i18n.translate("de", "common.cancel")).toBe(cancelIn("de"));
  });

  it("lets the last of several quick changes win, also one that needs no loading", async () => {
    const i18n = await freshI18n();
    await i18n.loadStartLanguage("de");
    const switchLanguage = i18n.createLanguageSwitch();
    expect(
      await Promise.all([switchLanguage("fr"), switchLanguage("ja"), switchLanguage("de")]),
    ).toEqual(["superseded", "superseded", "ready"]);
  });

  it("reports a language that cannot be read, and tries it again next time", async () => {
    const i18n = await freshI18n(["fr"]);
    await i18n.loadStartLanguage("de");
    const switchLanguage = i18n.createLanguageSwitch();
    expect(await switchLanguage("fr")).toBe("failed");
    expect(i18n.isLanguageLoaded("fr")).toBe(false);
    i18n.addLanguage("fr", DICTIONARIES.fr);
    expect(await switchLanguage("fr")).toBe("ready");
  });
});

describe("texts read before a language is loaded", () => {
  it("come in every language", async () => {
    await freshI18n();
    const { defaultSnippets } = await import("./snippets");
    expect(defaultSnippets("fr").map((snippet) => snippet.text)).toEqual([
      DICTIONARIES.fr["snippets.defaultReview"],
      DICTIONARIES.fr["snippets.defaultTests"],
      DICTIONARIES.fr["snippets.defaultExplain"],
    ]);
  });
});
