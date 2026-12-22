// @vitest-environment happy-dom
// A second window (file viewer, side panel) follows a language change of the main window.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Language } from "./i18n";
import { DICTIONARIES } from "./i18n/allLanguages";
import { SETTINGS_STORAGE_KEY, type Settings } from "./settings";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const stored = new Map<string, string>();
let host: HTMLDivElement;
let root: Root;
/** Every text the window rendered, in order. */
let shown: string[];
/** The settings of the last render. */
let latest: Settings | null;

function store(language: Language, cursorBlink = true) {
  stored.set(SETTINGS_STORAGE_KEY, JSON.stringify({ language, cursorBlink }));
}

async function openWindow(start: Language) {
  const i18n = await import("./i18n");
  const { useStoredSettings } = await import("./useStoredSettings");
  await i18n.loadStartLanguage(start);
  function Probe() {
    const settings = useStoredSettings();
    const text = i18n.translate(settings.language, "common.cancel");
    shown.push(text);
    latest = settings;
    return <p>{text}</p>;
  }
  await act(async () => {
    root.render(<Probe />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  stored.clear();
  shown = [];
  latest = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.doUnmock("./i18n/fr");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Lets React render until `check` holds; act() itself holds renders back until it ends. */
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    check();
  });

const change = (language: Language, cursorBlink = true) => {
  store(language, cursorBlink);
  window.dispatchEvent(new Event("storage"));
};

it("switches straight from one language to the other", async () => {
  store("de");
  await openWindow("de");
  change("fr");
  await until(() => {
    expect(host.textContent).toBe(DICTIONARIES.fr["common.cancel"]);
  });
  expect(new Set(shown)).toEqual(
    new Set([DICTIONARIES.de["common.cancel"], DICTIONARIES.fr["common.cancel"]]),
  );
});

it("ends on the last of several quick changes", async () => {
  store("de");
  await openWindow("de");
  for (const language of ["fr", "ja", "it"] as const) change(language);
  await until(() => {
    expect(host.textContent).toBe(DICTIONARIES.it["common.cancel"]);
  });
  expect(shown).not.toContain(DICTIONARIES.fr["common.cancel"]);
  expect(shown).not.toContain(DICTIONARIES.ja["common.cancel"]);
});

it("keeps its language when the new one cannot be read, and takes the other changes", async () => {
  vi.doMock("./i18n/fr", () => {
    throw new Error("chunk missing");
  });
  store("de", true);
  await openWindow("de");
  // English is there too: a wrong switch to French would show it instead of German.
  const i18n = await import("./i18n");
  await i18n.loadLanguage("en");
  expect(latest?.cursorBlink).toBe(true);
  change("fr", false);
  await until(() => {
    expect(console.error).toHaveBeenCalled();
    expect(latest?.cursorBlink).toBe(false);
  });
  // The failure is known now; whatever it would still change shows after one more turn.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(latest?.language).toBe("de");
  expect(new Set(shown)).toEqual(new Set([DICTIONARIES.de["common.cancel"]]));
});

it("catches up with a change made while it was starting", async () => {
  store("ja");
  await openWindow("de");
  await until(() => {
    expect(host.textContent).toBe(DICTIONARIES.ja["common.cancel"]);
  });
});
