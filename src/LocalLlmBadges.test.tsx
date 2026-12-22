// @vitest-environment happy-dom

// The top bar's pills answer a start the person asked for in the model menu: that menu closes on
// the click, so the pill says "starting" while it runs and why it did not work when it failed.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  start: vi.fn<(server: string) => Promise<unknown>>(),
  openApp: vi.fn<(server: string) => Promise<null>>(),
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    api: { ...actual.api, startLocalServer: calls.start, openLocalApp: calls.openApp },
  };
});

import { createTranslator, I18nContext } from "./i18n";
import { LocalLlmBadges } from "./LocalLlmBadges";
import type { LocalLlmState } from "./localLlm";
import { startLocalServer } from "./useLocalLlm";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const off = { running: false, models: [] };
const STATE: LocalLlmState = {
  ollama: off,
  lmstudio: { running: false, models: [], hint: "appOnly", startable: true },
  llamaapp: off,
  strata: off,
  unsloth: off,
  magnitude: off,
};

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <LocalLlmBadges state={STATE} />
      </I18nContext.Provider>,
    );
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

const badge = () => host.querySelector<HTMLElement>('[data-server="lmstudio"]');

describe("LocalLlmBadges while a server is started", () => {
  it("says the hint, without promising a button the tooltip does not have", () => {
    expect(badge()?.getAttribute("aria-label")).toBe(
      "LM Studio is running, but its server is off. Turn it on in LM Studio under Developer.",
    );
    expect(badge()?.classList.contains("starting")).toBe(false);
  });

  it("shows a start under way in words and as a state of the dot, then the failure", async () => {
    let fail: (reason: unknown) => void = () => undefined;
    calls.start.mockReset();
    calls.start.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    await act(async () => {
      void startLocalServer("lmstudio");
      await Promise.resolve();
    });
    expect(badge()?.getAttribute("aria-label")).toBe("LM Studio: Starting the server …");
    expect(badge()?.title).toBe("LM Studio: Starting the server …");
    expect(badge()?.classList.contains("starting")).toBe(true);
    // Another server's pill is not touched.
    expect(host.querySelector('[data-server="ollama"]')?.classList.contains("starting")).toBe(
      false,
    );
    await act(async () => {
      fail(new Error("failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(badge()?.getAttribute("aria-label")).toBe(
      "LM Studio could not be started. Turn the server on in the app.",
    );
    expect(badge()?.classList.contains("starting")).toBe(false);
  });
});

describe("the menu of a server's pill", () => {
  const onAddModel = vi.fn<(server: string) => void>();
  const onSettings = vi.fn<() => void>();
  const model = (id: string) => ({ id, label: id, loaded: id === "m1" });
  const MENU_STATE: LocalLlmState = {
    ollama: { running: true, models: ["m1", "m2", "m3", "m4", "m5", "m6", "m7"].map(model) },
    lmstudio: off,
    llamaapp: { running: false, models: [], startable: true },
    strata: { running: false, models: [], app: true },
    unsloth: { running: true, models: [model("m1")], app: true },
    magnitude: off,
  };

  beforeEach(() => {
    onAddModel.mockReset();
    onSettings.mockReset();
    calls.openApp.mockReset().mockResolvedValue(null);
    calls.start.mockReset().mockResolvedValue(MENU_STATE);
    act(() => {
      root.render(
        <I18nContext.Provider value={t}>
          <LocalLlmBadges state={MENU_STATE} onAddModel={onAddModel} onSettings={onSettings} />
        </I18nContext.Provider>,
      );
    });
  });

  const pill = (id: string) => {
    const found = host.querySelector<HTMLButtonElement>(`button[data-server="${id}"]`);
    if (found === null) throw new Error(`no pill for ${id}`);
    return found;
  };
  const menu = () => host.querySelector('[role="menu"]');
  const rows = () =>
    Array.from(host.querySelectorAll('[role="menuitem"]'), (row) => row.textContent);
  const open = (id: string) => {
    act(() => {
      pill(id).click();
    });
  };
  const choose = async (label: string) => {
    const row = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (item) => item.textContent === label,
    );
    await act(async () => {
      row?.click();
      await Promise.resolve();
    });
  };

  it("is a button that announces its menu", () => {
    expect(pill("ollama").getAttribute("aria-haspopup")).toBe("menu");
    expect(pill("ollama").getAttribute("aria-expanded")).toBe("false");
    open("ollama");
    expect(pill("ollama").getAttribute("aria-expanded")).toBe("true");
    expect(menu()?.getAttribute("aria-label")).toBe("Ollama");
    open("ollama");
    expect(menu()).toBeNull();
  });

  it("lists a running server's models and offers to install more", async () => {
    open("ollama");
    expect(rows()).toEqual(["Find and install models", "Settings"]);
    expect(menu()?.textContent).toContain("Ollama is running · 7 models");
    const names = Array.from(menu()?.querySelectorAll(".menu-note-name") ?? []);
    expect(names.map((name) => name.textContent)).toEqual(["m1loaded", "m2", "m3", "m4", "m5"]);
    expect(names[0]?.querySelector(".model-loaded")?.textContent).toBe("loaded");
    expect(menu()?.textContent).toContain("and 2 more");
    expect(menu()?.textContent).not.toContain("m6");
    await choose("Find and install models");
    expect(onAddModel).toHaveBeenCalledWith("ollama");
    expect(menu()).toBeNull();
  });

  it("calls a model too big only where it was judged for this computer and is not loaded", () => {
    const red = (id: string) => ({ ...model(id), fit: { level: "red" as const } });
    const shown = (ollama: LocalLlmState["ollama"]) => {
      act(() => {
        root.render(
          <I18nContext.Provider value={t}>
            <LocalLlmBadges state={{ ...MENU_STATE, ollama }} onSettings={onSettings} />
          </I18nContext.Provider>,
        );
      });
      return menu()?.textContent.match(/Too big for your PC/g)?.length ?? 0;
    };
    open("ollama");
    // "m1" is loaded, "m2" is not.
    expect(shown({ running: true, models: [red("m1"), red("m2")] })).toBe(1);
    expect(shown({ running: true, custom: true, models: [red("m1"), red("m2")] })).toBe(0);
  });

  it("shows where a loaded model lies", () => {
    const GIB = 1024 ** 3;
    const memory = { vram: 11 * GIB, ram: 9 * GIB, disk: 0 };
    act(() => {
      root.render(
        <I18nContext.Provider value={t}>
          <LocalLlmBadges
            state={{
              ...MENU_STATE,
              ollama: { running: true, models: [{ ...model("m1"), memory }, model("m2")] },
            }}
            onAddModel={onAddModel}
            onSettings={onSettings}
          />
        </I18nContext.Provider>,
      );
    });
    open("ollama");
    const bars = Array.from(host.querySelectorAll(".mem-split"));
    // The one without figures claims nothing.
    expect(
      bars.map((bar) => bar.querySelector(".mem-text")?.textContent.replaceAll("\u00a0", " ")),
    ).toEqual(["11 GB VRAM · 9 GB RAM"]);
    expect(bars[0]?.classList.contains("measured")).toBe(true);
  });

  it("starts a server that can be started", async () => {
    open("llamaapp");
    expect(rows()).toEqual(["Start server", "Settings"]);
    await choose("Start server");
    expect(calls.start).toHaveBeenCalledWith("llamaapp");
  });

  it("offers only settings for a server that is not installed", async () => {
    open("magnitude");
    expect(rows()).toEqual(["Settings"]);
    await choose("Settings");
    expect(onSettings).toHaveBeenCalled();
  });

  it("opens the app of a server Hangar installs no models for, and says when that fails", async () => {
    open("unsloth");
    expect(rows()).toEqual(["Open app", "Settings"]);
    open("strata");
    calls.openApp.mockRejectedValueOnce("failed");
    await choose("Open app");
    expect(calls.openApp).toHaveBeenCalledWith("strata");
    open("strata");
    expect(menu()?.textContent).toContain("Strata could not be opened.");
  });

  it("installs into Magnitude when it can, and opens its app otherwise", () => {
    const show = (magnitude: LocalLlmState["magnitude"]) => {
      act(() => {
        root.render(
          <I18nContext.Provider value={t}>
            <LocalLlmBadges
              state={{ ...MENU_STATE, magnitude }}
              onAddModel={onAddModel}
              onSettings={onSettings}
            />
          </I18nContext.Provider>,
        );
      });
    };
    open("magnitude");
    show({ running: true, models: [], app: true, installs: true });
    expect(rows()).toEqual(["Find and install models", "Settings"]);
    show({ running: true, models: [], app: true });
    expect(rows()).toEqual(["Open app", "Settings"]);
    show({ running: false, models: [], app: true, hint: "appOnly" });
    expect(rows()).toEqual(["Open app", "Settings"]);
  });

  it("says that a started server does not answer yet", async () => {
    calls.start.mockReset().mockRejectedValue("timeout");
    open("llamaapp");
    await choose("Start server");
    expect(pill("llamaapp").title).toBe("Llama (llama.app) does not answer yet.");
  });

  it("opens with the arrow key and returns the focus on Escape", () => {
    act(() => {
      pill("llamaapp").focus();
      pill("llamaapp").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(document.activeElement?.textContent).toBe("Start server");
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(pill("llamaapp"));
  });
});
