// @vitest-environment happy-dom

// The top bar's pills answer a start the person asked for in the model menu: that menu closes on
// the click, so the pill says "starting" while it runs and why it did not work when it failed.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ start: vi.fn<(server: string) => Promise<unknown>>() }));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return { ...actual, api: { ...actual.api, startLocalServer: calls.start } };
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
