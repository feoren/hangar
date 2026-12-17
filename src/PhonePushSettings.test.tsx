// @vitest-environment happy-dom

// Settings, "To your phone": when the stored setup cannot be read (a locked keychain), the form
// must not pose as "push is off", because saving it would replace what is stored. It offers to
// read again instead, and shows the form only once the setup was read.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { PhonePushSettings } from "./PhonePushSettings";

const mocks = vi.hoisted(() => ({
  settings: vi.fn<() => Promise<unknown>>(),
  save: vi.fn<(input: unknown) => Promise<unknown>>(),
  test: vi.fn<(text: string) => Promise<null>>(),
}));

vi.mock("./api", () => ({
  api: { pushSettings: mocks.settings, pushSave: mocks.save, pushTest: mocks.test },
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let host: HTMLDivElement;
let root: Root | null = null;

const STORED = {
  provider: "ntfy",
  ntfyUrl: "https://ntfy.example.org/hangar-test-topic-0123456789",
  includeTitle: false,
  events: { asks: true, waiting: true, done: true, failed: true },
  ntfyToken: true,
  pushoverUser: false,
  pushoverToken: false,
};

beforeEach(() => {
  mocks.settings.mockReset();
  mocks.save.mockReset();
  mocks.test.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

async function render() {
  await act(async () => {
    root?.render(
      <I18nContext.Provider value={t}>
        <PhonePushSettings />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((one) => one.textContent === label);
const providerField = () => host.querySelector(`[aria-label="${t("push.provider")}"]`);
const hasProviderField = () => host.textContent.includes(t("push.provider"));

describe("PhonePushSettings", () => {
  it("shows no form and no save when the stored setup cannot be read", async () => {
    mocks.settings.mockRejectedValue("keychain");
    await render();
    expect(hasProviderField()).toBe(false);
    expect(providerField()).toBeNull();
    expect(button(t("push.save"))).toBeUndefined();
    expect(button(t("push.test"))).toBeUndefined();
    expect(button(t("notes.tryAgain"))).toBeDefined();
    expect(host.textContent).toContain(t("push.error.keychain"));
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("shows the stored setup after a retry that works", async () => {
    mocks.settings.mockRejectedValueOnce("keychain").mockResolvedValue(STORED);
    await render();
    expect(hasProviderField()).toBe(false);

    await act(async () => {
      button(t("notes.tryAgain"))?.click();
      await Promise.resolve();
    });
    expect(mocks.settings).toHaveBeenCalledTimes(2);
    expect(hasProviderField()).toBe(true);
    expect(button(t("notes.tryAgain"))).toBeUndefined();
    expect(host.textContent).not.toContain(t("push.error.keychain"));
    expect(button(t("push.test"))).toBeDefined();
  });

  it("offers the retry again when it fails again", async () => {
    mocks.settings.mockRejectedValue("keychain");
    await render();
    await act(async () => {
      button(t("notes.tryAgain"))?.click();
      await Promise.resolve();
    });
    expect(mocks.settings).toHaveBeenCalledTimes(2);
    expect(hasProviderField()).toBe(false);
    expect(button(t("notes.tryAgain"))).toBeDefined();
  });

  it("shows the form at once when the setup can be read", async () => {
    mocks.settings.mockResolvedValue(STORED);
    await render();
    expect(hasProviderField()).toBe(true);
    expect(button(t("notes.tryAgain"))).toBeUndefined();
  });
});
