// @vitest-environment happy-dom

// Settings, "Providers" (ADR 0038): the OpenRouter key goes to the backend once and never comes
// back; the section says whether one is stored, can remove it and opens OpenRouter's key page.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { ProviderSettings } from "./ProviderSettings";

const mocks = vi.hoisted(() => {
  // `null` until the keychain answered, as useProviderKeys.
  const keys = (): { openrouter: boolean } | null => ({ openrouter: false });
  return {
    keys: keys(),
    accept: vi.fn(),
    setKey: vi.fn(() => Promise.resolve({ openrouter: true })),
    deleteKey: vi.fn(() => Promise.resolve({ openrouter: false })),
    openUrl: vi.fn(() => Promise.resolve(null)),
  };
});

// The local servers' addresses have their own test (LocalServerSettings.test.tsx).
vi.mock("./LocalServerSettings", () => ({ LocalServerSettings: () => null }));
vi.mock("./useCloudModels", () => ({
  useProviderKeys: () => mocks.keys,
  acceptProviderKeys: mocks.accept,
}));
vi.mock("./api", () => ({
  api: {
    setProviderKey: mocks.setKey,
    deleteProviderKey: mocks.deleteKey,
    openWebUrl: mocks.openUrl,
  },
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
const SECRET = "sk-or-v1-hangar-test-marker";
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.keys = { openrouter: false };
  mocks.setKey.mockClear();
  mocks.deleteKey.mockClear();
  mocks.accept.mockClear();
  mocks.openUrl.mockClear();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

function render() {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <ProviderSettings profiles={[]} />
      </I18nContext.Provider>,
    );
  });
  const input = host.querySelector<HTMLInputElement>('input[type="password"]');
  if (input === null) throw new Error("no key field");
  return input;
}

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll("button")).find((b) => b.textContent === text);
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    // React tracks the value it set; the prototype's setter makes the change visible to it.
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ProviderSettings", () => {
  it("explains costs and says that no key is stored yet", () => {
    render();
    expect(host.textContent).toContain("Costs go to your OpenRouter account");
    expect(host.textContent).toContain("cheap models are often weaker at agent work");
    expect(host.textContent).toContain("No key stored yet.");
    // A spending limit, how long running sessions keep the key and where to revoke it.
    expect(host.textContent).toContain("Create a key with a spending limit there");
    expect(host.textContent).toContain("Running sessions keep it until they end");
    expect(host.textContent).toContain("revoke it on openrouter.ai");
    expect(button("Remove")).toBeUndefined();
  });

  it("refuses a key too long for the keychain with its own message", () => {
    const input = render();
    type(input, "x".repeat(1281));
    act(() => {
      button("Save")?.click();
    });
    expect(mocks.setKey).not.toHaveBeenCalled();
    expect(host.textContent).toContain("This key is too long for the keychain.");
  });

  it("claims nothing about the key before the keychain answered", () => {
    mocks.keys = null;
    render();
    expect(host.textContent).not.toContain("No key stored yet.");
    expect(host.textContent).not.toContain("Stored in your system's keychain.");
    expect(button("Remove")).toBeUndefined();
  });

  it("stores the trimmed key once and keeps it out of the window", async () => {
    const input = render();
    type(input, `  ${SECRET}\n`);
    await act(async () => {
      button("Save")?.click();
      await Promise.resolve();
    });
    expect(mocks.setKey).toHaveBeenCalledWith("openrouter", SECRET);
    expect(mocks.accept).toHaveBeenCalledWith({ openrouter: true });
    // The field is empty again; the key shows nowhere.
    expect(input.value).toBe("");
    expect(host.innerHTML).not.toContain(SECRET);
  });

  it("refuses a key with spaces before asking the backend", () => {
    const input = render();
    type(input, "sk-or v1");
    act(() => {
      button("Save")?.click();
    });
    expect(mocks.setKey).not.toHaveBeenCalled();
    expect(host.textContent).toContain("A key holds no spaces or line breaks.");
  });

  it("says a key is stored, removes it and opens the key page", async () => {
    mocks.keys = { openrouter: true };
    render();
    expect(host.textContent).toContain("Stored in your system's keychain.");
    await act(async () => {
      button("Remove")?.click();
      await Promise.resolve();
    });
    expect(mocks.deleteKey).toHaveBeenCalledWith("openrouter");
    expect(host.textContent).toContain("Key removed.");
    act(() => {
      button("Open page")?.click();
    });
    expect(mocks.openUrl).toHaveBeenCalledWith("https://openrouter.ai/settings/keys");
  });
});
