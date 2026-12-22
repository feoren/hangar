// The language switch of the main window (App.tsx): what is applied and saved, and when.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DICTIONARIES } from "./i18n/allLanguages";
import type { Settings } from "./settings";

const stored = new Map<string, string>();
let settings: Settings;
/** Lets the French and the Japanese texts arrive. */
let arrive: { fr: () => void; ja: () => void };

const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

/** The language on disk, as the other windows and the next start read it. */
const savedLanguage = (): unknown => {
  const raw: unknown = JSON.parse(stored.get("hangar.settings") ?? "{}");
  return typeof raw === "object" && raw !== null ? Reflect.get(raw, "language") : undefined;
};

/** A main window in German; like App.tsx it saves after every change. */
async function mainWindow() {
  const i18n = await import("./i18n");
  const { defaultSettings, saveSettings } = await import("./settings");
  const { createSettingsUpdate } = await import("./settingsUpdate");
  await i18n.loadStartLanguage("de");
  settings = { ...defaultSettings("de"), cursorBlink: true };
  saveSettings(settings);
  const update = createSettingsUpdate((change) => {
    settings = change(settings);
    saveSettings(settings);
  });
  return { i18n, update };
}

/** Everything already on its way is done: promises and module loads that are not held back. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  vi.resetModules();
  stored.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const fr = gate();
  const ja = gate();
  arrive = { fr: fr.open, ja: ja.open };
  vi.doMock("./i18n/fr", async () => {
    await fr.opened;
    return { fr: DICTIONARIES.fr };
  });
  vi.doMock("./i18n/ja", async () => {
    await ja.opened;
    return { ja: DICTIONARIES.ja };
  });
});

afterEach(() => {
  vi.doUnmock("./i18n/fr");
  vi.doUnmock("./i18n/ja");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("applies other settings at once, the language only when its texts are there", async () => {
  const { i18n, update } = await mainWindow();
  update({ language: "fr", cursorBlink: false });
  expect(settings.cursorBlink).toBe(false);
  await settled();
  expect(settings.language).toBe("de");
  expect(savedLanguage()).toBe("de");

  arrive.fr();
  await vi.waitFor(() => {
    expect(settings.language).toBe("fr");
  });
  expect(i18n.isLanguageLoaded("fr")).toBe(true);
  expect(savedLanguage()).toBe("fr");
  expect(settings.cursorBlink).toBe(false);
});

it("keeps the language when its texts cannot be loaded", async () => {
  vi.doMock("./i18n/fr", () => {
    throw new Error("chunk missing");
  });
  const { i18n, update } = await mainWindow();
  update({ language: "fr", cursorBlink: false });
  await vi.waitFor(() => {
    expect(console.error).toHaveBeenCalled();
  });
  await settled();
  expect(i18n.isLanguageLoaded("fr")).toBe(false);
  expect(settings.language).toBe("de");
  expect(savedLanguage()).toBe("de");
  expect(settings.cursorBlink).toBe(false);
});

it("counts the last of several quick changes, even if an earlier one arrives later", async () => {
  const { i18n, update } = await mainWindow();
  update({ language: "fr" });
  update({ language: "ja" });
  arrive.ja();
  await vi.waitFor(() => {
    expect(settings.language).toBe("ja");
  });
  arrive.fr();
  await vi.waitFor(() => {
    expect(i18n.isLanguageLoaded("fr")).toBe(true);
  });
  await settled();
  expect(settings.language).toBe("ja");
  expect(savedLanguage()).toBe("ja");
});
