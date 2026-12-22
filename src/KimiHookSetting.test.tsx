// @vitest-environment happy-dom

// The Kimi Code switch: shown only where it can do something, honest about the file it changes,
// and no switch over a file Hangar will not write.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { KimiHookSetting, parseKimiHook } from "./KimiHookSetting";

const backend = vi.hoisted(() => {
  const state: { view: unknown; refuse: string | null; calls: boolean[] } = {
    view: null,
    refuse: null,
    calls: [],
  };
  return state;
});

vi.mock("./api", () => ({
  api: {
    kimiHook: vi.fn(() => Promise.resolve(backend.view)),
    setKimiHook: vi.fn((on: boolean) => {
      backend.calls.push(on);
      if (backend.refuse !== null) {
        // The backend rejects with the problem's kind.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject(backend.refuse);
      }
      backend.view = { ...view(), state: on ? "on" : "off" };
      return Promise.resolve(backend.view);
    }),
  },
}));

const FILE = "C:\\Users\\demo\\.kimi-code\\config.toml";
function view() {
  return { offered: true, state: "off", problem: null, file: FILE };
}

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  backend.view = view();
  backend.refuse = null;
  backend.calls = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

async function render(onChanged: () => void = () => undefined) {
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <KimiHookSetting onChanged={onChanged} />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

const toggle = () => host.querySelector<HTMLInputElement>('input[role="switch"]');

async function flip() {
  await act(async () => {
    toggle()?.click();
    await Promise.resolve();
  });
}

describe("KimiHookSetting", () => {
  it("is off at first and names the file it would change", async () => {
    await render();
    expect(toggle()?.checked).toBe(false);
    expect(host.textContent).toContain(FILE);
  });

  it("shows nothing without Kimi Code", async () => {
    backend.view = { ...view(), offered: false };
    await render();
    expect(host.textContent).toBe("");
  });

  it("switches the entry and asks for the programs again", async () => {
    const onChanged = vi.fn();
    await render(onChanged);
    await flip();
    expect(backend.calls).toEqual([true]);
    expect(toggle()?.checked).toBe(true);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it("says why it could not switch off and stays on", async () => {
    backend.view = { ...view(), state: "on" };
    backend.refuse = "inUse";
    await render();
    await flip();
    expect(toggle()?.checked).toBe(true);
    expect(host.querySelector('.error-text[role="status"]')?.textContent).toBe(
      t("settings.kimiHookInUse"),
    );
  });

  it("offers no switch over a file it will not write", async () => {
    backend.view = { ...view(), state: null, problem: "notToml" };
    await render();
    expect(toggle()).toBeNull();
    expect(host.textContent).toContain(t("settings.kimiHookNotToml", { file: FILE }));
  });

  it("reads anything malformed as nothing to show", () => {
    for (const bad of [null, 3, {}, { offered: true, state: "maybe", problem: null, file: "x" }]) {
      expect(parseKimiHook(bad)).toBeNull();
    }
  });
});
