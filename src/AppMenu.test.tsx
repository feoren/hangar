// @vitest-environment happy-dom

// The app menu's entries: a choice among neighbors (View > Lines per session) is a radio item with
// the chosen one checked; every other entry stays a plain menu item.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
