// @vitest-environment happy-dom

// The marker dialog (ADR 0042): the big palette, the search and the grids of icons and emoji,
// chosen by click and by arrow keys, with names for screen readers.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { MarkerDialog } from "./MarkerDialog";
import type { Marker } from "./marker";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLElement;
let root: Root | null = null;
let marker: Marker | undefined;
let changes: Marker[];

function show(initial?: Marker) {
  marker = initial;
  changes = [];
  act(() => {
    root?.render(
      <I18nContext.Provider value={createTranslator("en")}>
        <MarkerDialog
          title="Session"
          marker={marker}
          onChange={(next) => {
            changes.push(next);
          }}
          onClose={() => undefined}
        />
      </I18nContext.Provider>,
    );
  });
}

const cells = () => [...host.querySelectorAll<HTMLButtonElement>(".marker-cell")];
const click = (element: Element | undefined) => {
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};
const searchField = (): HTMLInputElement => {
  const field = host.querySelector<HTMLInputElement>(".marker-search");
  if (field === null) throw new Error("no search field");
  return field;
};
const type = (input: HTMLInputElement, text: string) => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  localStorage.clear();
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

describe("MarkerDialog", () => {
  it("offers none, an own color and 36 named palette colors", () => {
    show();
    const radios = [...host.querySelectorAll<HTMLInputElement>('.marker-hues input[type="radio"]')];
    expect(radios).toHaveLength(36);
    const names = radios.map((radio) => radio.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(36);
    expect(names).toContain("Red");
    expect(names).toContain("Light Red");
    expect(names).toContain("Vivid Indigo");
    expect(host.querySelector('input[type="color"]')).not.toBeNull();
    expect(host.querySelector('.marker-none input[type="radio"]')?.getAttribute("aria-label")).toBe(
      "None",
    );
  });

  it("chooses a palette color at once, keeping the rest of the marker", () => {
    show({ color: null, emoji: null, icon: "bolt" });
    const vivid = host.querySelector<HTMLInputElement>('input[aria-label="Vivid Blue"]');
    click(vivid ?? undefined);
    expect(changes.at(-1)).toMatchObject({ icon: "bolt" });
    expect(changes.at(-1)?.color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("lists the line icons with their names and chooses one, which replaces an emoji", () => {
    show({ color: "#e5534b", emoji: "\u{1F525}", icon: null });
    // The emoji tab opens first for a marker with an emoji; go to the icons.
    click([...host.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === "Icons"));
    const rocket = cells().find((cell) => cell.getAttribute("aria-label") === "Rocket");
    expect(rocket).toBeDefined();
    click(rocket);
    expect(changes.at(-1)).toEqual({ color: "#e5534b", emoji: null, icon: "rocket" });
  });

  it("filters icons and emoji by the search text", () => {
    show();
    expect(cells().length).toBeGreaterThan(60);
    type(searchField(), "datenbank");
    expect(cells().map((cell) => cell.getAttribute("aria-label"))).toEqual(["Database"]);
    type(searchField(), "zzz-nothing");
    expect(cells()).toHaveLength(0);
    expect(host.textContent).toContain("Nothing found.");
    click([...host.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === "Emoji"));
    type(searchField(), "rocket");
    expect(cells().some((cell) => cell.textContent === "\u{1F680}")).toBe(true);
  });

  it("shows the emoji in categories with hundreds to pick from", () => {
    show();
    click([...host.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === "Emoji"));
    expect(host.querySelectorAll(".marker-section h3").length).toBeGreaterThanOrEqual(8);
    expect(cells().length).toBeGreaterThan(300);
    click(cells().find((cell) => cell.textContent === "\u{1F525}"));
    expect(changes.at(-1)).toEqual({ color: null, emoji: "\u{1F525}" });
  });

  it("puts the last picks on top, as the first grid cells", () => {
    show();
    click(cells().find((cell) => cell.getAttribute("aria-label") === "Bug"));
    show();
    expect(host.querySelector(".marker-section h3")?.textContent).toBe("Recently used");
    expect(cells()[0]?.getAttribute("aria-label")).toBe("Bug");
  });

  it("moves through the grid with the arrow keys and keeps a single tab stop", () => {
    show();
    const all = cells();
    expect(all.filter((cell) => cell.tabIndex === 0)).toHaveLength(1);
    all[0]?.focus();
    act(() => {
      all[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.activeElement).toBe(all[1]);
    act(() => {
      all[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(document.activeElement).toBe(all[all.length - 1]);
    act(() => {
      all[all.length - 1]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(all[0]);
  });

  it("keeps exactly one tab stop when the chosen symbol is not in the shown grid", () => {
    const stops = () => cells().filter((cell) => cell.tabIndex === 0);
    // An emoji is chosen, the icons are shown: the grid must still be reachable by Tab.
    show({ color: null, emoji: "\u{1F525}", icon: null });
    click([...host.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === "Icons"));
    expect(stops()).toHaveLength(1);
    expect(stops()[0]).toBe(cells()[0]);
    // An icon is chosen and the search hides it.
    show({ color: null, emoji: null, icon: "rocket" });
    type(searchField(), "bug");
    expect(stops()).toHaveLength(1);
    // A chosen emoji that is also among the last picks is one tab stop, not two.
    click(cells().find((cell) => cell.getAttribute("aria-label") === "Bug"));
    show({ color: null, emoji: null, icon: "bug" });
    expect(stops()).toHaveLength(1);
    expect(stops()[0]?.getAttribute("aria-pressed")).toBe("true");
  });

  it("releases the icon when it is clicked again", () => {
    show({ color: null, emoji: null, icon: "rocket" });
    const rocket = cells().find((cell) => cell.getAttribute("aria-label") === "Rocket");
    expect(rocket?.getAttribute("aria-pressed")).toBe("true");
    click(rocket);
    expect(changes.at(-1)).toEqual({ color: null, emoji: null });
  });
});
