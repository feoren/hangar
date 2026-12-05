// @vitest-environment happy-dom

// The link box in the sidebar (ADR 0014, LinkMark.tsx `LinkBox`): its name opens the group's menu
// below itself, its chevron folds and unfolds it, and each does only that. Folded, the rows go and
// the head keeps what waits there in sight.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { LinkBoxSummary } from "./linkBoxes";
import { LinkBox } from "./LinkMark";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLElement;
let root: Root | null = null;
let menus: { group: number; anchor: HTMLElement }[] = [];

const WAITING: LinkBoxSummary = { waiting: 1, working: 0, messages: 0, holdsActive: false };

/** A box that folds itself, as the sidebar does through the layout. */
function Box({ startOpen }: { startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <ul>
      <LinkBox
        group={5}
        color={1}
        members={2}
        braked={false}
        pending={[]}
        menuOpen={false}
        onMenu={(group, anchor) => {
          menus.push({ group, anchor });
        }}
        open={open}
        onToggle={() => {
          setOpen((now) => !now);
        }}
        summary={WAITING}
      >
        <li className="session">
          <button type="button">app</button>
        </li>
        <li className="session">
          <button type="button">web</button>
        </li>
      </LinkBox>
    </ul>
  );
}

function show(startOpen: boolean) {
  act(() => {
    root?.render(
      <I18nContext.Provider value={createTranslator("en")}>
        <Box startOpen={startOpen} />
      </I18nContext.Provider>,
    );
  });
}

function click(element: Element | null) {
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  menus = [];
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

describe("LinkBox", () => {
  it("opens the group's menu below its name, and only that", () => {
    show(true);
    const name = host.querySelector<HTMLElement>(".link-box-name");
    click(name);
    expect(menus).toEqual([{ group: 5, anchor: name }]);
    expect(host.querySelectorAll(".link-box-rows > .session")).toHaveLength(2);
  });

  it("folds to its head and back with the chevron, which keeps its state for assistive tech", () => {
    show(true);
    const toggle = host.querySelector(".link-box-toggle");
    const rows = host.querySelector(".link-box-rows");
    expect(toggle?.getAttribute("aria-controls")).toBe(rows?.id);
    click(toggle);
    expect(menus).toEqual([]);
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".link-box")?.classList.contains("closed")).toBe(true);
    expect(host.querySelector(".link-box-rows")?.hasAttribute("hidden")).toBe(true);
    expect(host.querySelectorAll(".session")).toHaveLength(0);
    // The waiting session stays in sight on the head.
    expect(host.querySelector(".link-box-head .link-box-count.waiting")?.textContent).toBe("1");
    expect(host.querySelector(".link-box-summary .sr-only")?.textContent).toBe("Waiting: 1");
    // The chevron, reached by Tab, is described by what the folded box hides.
    const described = toggle?.getAttribute("aria-describedby") ?? "";
    expect(host.querySelector(`[id="${described}"]`)?.textContent).toBe("Waiting: 1");
    click(toggle);
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll(".session")).toHaveLength(2);
    expect(host.querySelector(".link-box-summary")).toBeNull();
    expect(toggle?.hasAttribute("aria-describedby")).toBe(false);
  });

  it("reaches the name, then the chevron, then the rows with Tab", () => {
    show(true);
    const order = [...host.querySelectorAll("button")].map(
      (button) => button.className || button.textContent,
    );
    expect(order).toEqual(["link-box-name", "link-box-toggle", "app", "web"]);
  });
});
