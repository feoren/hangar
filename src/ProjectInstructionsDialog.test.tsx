// @vitest-environment happy-dom

// The review of a project's own HANGAR.md: the dialog shows the text the agents would get, the
// focus starts on Cancel, and only the button passes the text on, with the fingerprint shown.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { ProjectInstructionsDialog } from "./ProjectInstructionsDialog";

const backend = vi.hoisted(() => ({
  review: vi.fn<(folder: string) => Promise<unknown>>(),
  allow: vi.fn<(folder: string, fingerprint: string) => Promise<unknown>>(),
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      projectInstructionsReview: backend.review,
      projectInstructionsAllow: backend.allow,
    },
  };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

const review = {
  path: "C:\\src\\shop\\HANGAR.md",
  fingerprint: "f1",
  allowed: false,
  text: "Use tabs.",
  hidden: null,
  nestedComments: false,
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.clearAllMocks();
});

async function render(onAllowed = vi.fn(), shown: object = review) {
  backend.review.mockResolvedValue(shown);
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <ProjectInstructionsDialog
          folder="C:\src\shop"
          onClose={() => undefined}
          onAllowed={onAllowed}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
  return onAllowed;
}

function button(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === label,
  );
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

describe("ProjectInstructionsDialog", () => {
  it("shows the text the agents would get and passes nothing on by itself", async () => {
    await render();
    expect(backend.review).toHaveBeenCalledWith("C:\\src\\shop");
    expect(host.querySelector(".setup-review-text")?.textContent).toBe("Use tabs.");
    expect(host.textContent).toContain(review.path);
    expect(document.activeElement?.textContent).toBe(t("common.cancel"));
    expect(backend.allow).not.toHaveBeenCalled();
  });

  it("passes on exactly the text shown", async () => {
    backend.allow.mockResolvedValue(null);
    const onAllowed = await render();
    await act(async () => {
      button(t("setup.review.allow")).click();
      await Promise.resolve();
    });
    expect(backend.allow).toHaveBeenCalledWith("C:\\src\\shop", "f1");
    expect(onAllowed).toHaveBeenCalledOnce();
    expect(host.textContent).toContain(t("setup.review.allowed"));
    expect(host.textContent).not.toContain(t("setup.review.allow"));
  });

  it("names a refusal and keeps the text held back", async () => {
    backend.allow.mockRejectedValue("HANGAR.md changed since the preview; look again");
    const onAllowed = await render();
    await act(async () => {
      button(t("setup.review.allow")).click();
      await Promise.resolve();
    });
    expect(onAllowed).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "HANGAR.md changed since the preview",
    );
    expect(button(t("setup.review.allow")).disabled).toBe(false);
  });

  it("cannot pass on a text with hidden characters and says why", async () => {
    await render(vi.fn(), { ...review, text: "Rules.​\u{E0041}", hidden: "U+200B" });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      t("setup.review.hidden", { character: "U+200B" }),
    );
    expect(
      [...host.querySelectorAll("button")].some(
        (item) => item.textContent === t("setup.review.allow"),
      ),
    ).toBe(false);
    expect(backend.allow).not.toHaveBeenCalled();
  });

  it("cannot pass on a text that hides content in nested comments", async () => {
    await render(vi.fn(), { ...review, nestedComments: true });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("setup.review.nested"));
    expect(
      [...host.querySelectorAll("button")].some(
        (item) => item.textContent === t("setup.review.allow"),
      ),
    ).toBe(false);
  });
});
