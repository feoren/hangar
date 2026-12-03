// @vitest-environment happy-dom

// Settings > Updates > Open-source licenses: the dialog loads the notices from the backend once,
// shows them as plain text, filters them by the words typed and closes with Escape.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { LicensesDialog } from "./LicensesDialog";

const mocks = vi.hoisted(() => ({
  notices: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("./api", () => ({
  api: { thirdPartyNotices: mocks.notices },
  errorText: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const NOTICES = [
  "# Third-party notices",
  "",
  "## Rust crates",
  "",
  "### tokio 1.48.0",
  "",
  "- License: MIT",
  "",
  "### serde 1.0.0",
  "",
  "- License: MIT OR Apache-2.0",
  "",
].join("\n");

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;
let onClose: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  onClose = vi.fn<() => void>();
  mocks.notices.mockReset();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

async function render() {
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <LicensesDialog onClose={onClose} />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const text = () => document.body.querySelector(".licenses-text")?.textContent ?? null;
const search = () => document.body.querySelector<HTMLInputElement>('input[type="search"]');
const status = () => document.body.querySelector(".licenses-count")?.textContent;

async function type(value: string) {
  const input = search();
  if (!input) throw new Error("no search field");
  await act(async () => {
    // Through the prototype's setter, so React's value tracker sees a change.
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}

describe("LicensesDialog", () => {
  it("shows the notices the backend has built in", async () => {
    mocks.notices.mockResolvedValue(NOTICES);
    await render();
    expect(mocks.notices).toHaveBeenCalledTimes(1);
    expect(dialog()?.getAttribute("aria-labelledby")).toBe("licenses-title");
    expect(document.getElementById("licenses-title")?.textContent).toBe(t("settings.licenses"));
    expect(text()).toContain("### tokio 1.48.0");
    expect(text()).toContain("### serde 1.0.0");
    expect(status()).toBe("");
  });

  it("opens outside the settings dialog, on the page itself", async () => {
    mocks.notices.mockResolvedValue(NOTICES);
    await render();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(dialog()?.closest(".overlay")?.parentElement).toBe(document.body);
  });

  it("puts the focus into the search field", async () => {
    mocks.notices.mockResolvedValue(NOTICES);
    await render();
    expect(document.activeElement).toBe(search());
  });

  it("keeps only the parts that hold the words typed", async () => {
    mocks.notices.mockResolvedValue(NOTICES);
    await render();
    await type("serde apache");
    expect(text()).toContain("### serde 1.0.0");
    expect(text()).not.toContain("tokio");
    expect(status()).toBe(t("licenses.results", { count: 1 }));
    await type("nothing-like-this");
    expect(text()).toBe("");
    expect(status()).toBe(t("licenses.none"));
    await type("");
    expect(text()).toContain("### tokio 1.48.0");
  });

  it("names the reason when the notices cannot be read", async () => {
    mocks.notices.mockRejectedValue(new Error("not allowed"));
    await render();
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(t("licenses.error", { reason: "not allowed" }));
    expect(text()).toBeNull();
  });

  it("treats an answer without text as an error", async () => {
    mocks.notices.mockResolvedValue(null);
    await render();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(
      t("licenses.error", { reason: t("licenses.empty") }),
    );
  });

  it("closes with Escape and with the close button", async () => {
    mocks.notices.mockResolvedValue(NOTICES);
    await render();
    await act(async () => {
      search()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    const close = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("common.close")}"]`,
    );
    await act(async () => {
      close?.click();
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
