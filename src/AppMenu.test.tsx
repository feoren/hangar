// @vitest-environment happy-dom

// The app menu's entries: a choice among neighbors (View > Lines per session) is a radio item with
// the chosen one checked; every other entry stays a plain menu item.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppMenu, type MenuGroup } from "./AppMenu";
import { createTranslator, I18nContext } from "./i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLElement;
let root: Root | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

const run = () => undefined;

function button(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find(
    (entry) => entry.querySelector(".menu-label")?.textContent === label,
  );
}

describe("AppMenu choices", () => {
  it("reads a checked choice as a radio item and sets it apart", () => {
    const groups: MenuGroup[] = [
      {
        label: "View",
        items: [
          { type: "action", label: "Collapse sidebar", run },
          {
            type: "submenu",
            label: "Lines per session",
            items: [
              { type: "action", label: "4 lines", checked: false, run },
              { type: "action", label: "2 lines", checked: true, run },
            ],
          },
        ],
      },
    ];
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nContext.Provider value={createTranslator("en")}>
          <AppMenu groups={groups} onClose={run} />
        </I18nContext.Provider>,
      );
    });
    act(() => {
      host.querySelector<HTMLButtonElement>(".menu-button")?.click();
    });
    act(() => {
      button("View")?.click();
    });
    act(() => {
      button("Lines per session")?.click();
    });
    expect(button("Collapse sidebar")?.getAttribute("role")).toBe("menuitem");
    expect(button("Collapse sidebar")?.hasAttribute("aria-checked")).toBe(false);
    expect(button("4 lines")?.getAttribute("role")).toBe("menuitemradio");
    expect(button("4 lines")?.getAttribute("aria-checked")).toBe("false");
    expect(button("2 lines")?.getAttribute("aria-checked")).toBe("true");
    expect(button("2 lines")?.classList.contains("current")).toBe(true);
    expect(button("4 lines")?.classList.contains("current")).toBe(false);
  });
});

describe("AppMenu nested submenus", () => {
  const open = (chosen: () => void, closed: () => void) => {
    const groups: MenuGroup[] = [
      { label: "File", items: [{ type: "action", label: "Settings", run }] },
      {
        label: "View",
        items: [
          { type: "action", label: "Notes", run },
          {
            type: "submenu",
            label: "Text size",
            items: [
              { type: "action", label: "Larger text", run },
              { type: "action", label: "Smaller text", run: chosen },
            ],
          },
        ],
      },
    ];
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nContext.Provider value={createTranslator("en")}>
          <AppMenu groups={groups} onClose={closed} />
        </I18nContext.Provider>,
      );
    });
    act(() => {
      host.querySelector<HTMLButtonElement>(".menu-button")?.click();
    });
  };
  const press = (key: string) => {
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });
  };
  const focused = () => document.activeElement?.querySelector(".menu-label")?.textContent;

  it("reaches the third level with the arrows and goes back one level at a time", () => {
    const chosen = vi.fn();
    const closed = vi.fn();
    open(chosen, closed);
    press("ArrowDown");
    press("ArrowRight");
    press("ArrowDown");
    expect(focused()).toBe("Text size");
    press("ArrowRight");
    expect(focused()).toBe("Larger text");
    press("ArrowLeft");
    expect(focused()).toBe("Text size");
    expect(button("Larger text")).toBeUndefined();
    press("Enter");
    press("Escape");
    expect(focused()).toBe("Text size");
    press("Escape");
    expect(focused()).toBe("View");
    expect(closed).not.toHaveBeenCalled();
    press("Escape");
    expect(closed).toHaveBeenCalledTimes(1);
    expect(button("View")).toBeUndefined();
  });

  it("runs a third level entry and closes the whole menu", () => {
    const chosen = vi.fn();
    const closed = vi.fn();
    open(chosen, closed);
    press("ArrowDown");
    press("ArrowRight");
    press("ArrowDown");
    press("Enter");
    press("ArrowDown");
    press("Enter");
    expect(chosen).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(button("View")).toBeUndefined();
  });
});
