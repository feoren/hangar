// @vitest-environment happy-dom

// What a split pane shows (ADR 0044): the chooser in its header lists the sessions and only the
// views that can show there, marks the current content and hands the choice over; the empty pane
// offers the same views as links.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { PaneView } from "./paneContent";
import { PaneContentButton, type PaneContentButtonProps } from "./PaneContentButton";
import { EmptyPane } from "./TerminalPane";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let host: HTMLElement;
let root: Root | null = null;

beforeEach(() => {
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

interface Calls {
  sessions: number[];
  views: PaneView[];
  done: number;
}

function renderButton(overrides: Partial<PaneContentButtonProps> = {}): Calls {
  const calls: Calls = { sessions: [], views: [], done: 0 };
  act(() => {
    root?.render(
      <I18nContext.Provider value={t}>
        <PaneContentButton
          zoneLabel="Two side by side, right"
          sessions={[
            { id: 1, title: "api" },
            { id: 2, title: "web" },
          ]}
          currentSession={2}
          currentView={null}
          views={["subAgents", "brain"]}
          brainProject="hangar"
          onSession={(id) => {
            calls.sessions.push(id);
          }}
          onView={(view) => {
            calls.views.push(view);
          }}
          onDone={() => {
            calls.done += 1;
          }}
          {...overrides}
        />
      </I18nContext.Provider>,
    );
  });
  return calls;
}

function button(): HTMLButtonElement {
  const found = host.querySelector<HTMLButtonElement>(".pane-content-button");
  if (found === null) throw new Error("no chooser");
  return found;
}

function open() {
  act(() => {
    button().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** The menu's rows by their text; the menu sits in the body, not in the pane's header. */
function rows(): HTMLElement[] {
  return [...document.body.querySelectorAll<HTMLElement>(".popup-menu [role^='menuitem']")];
}

function row(text: string): HTMLElement {
  const found = rows().find((element) => element.textContent.includes(text));
  if (found === undefined) throw new Error(`no row ${text}`);
  return found;
}

describe("PaneContentButton", () => {
  it("names the pane it belongs to and opens a menu", () => {
    renderButton();
    expect(button().getAttribute("aria-label")).toBe(
      t("pane.chooseIn", { zone: "Two side by side, right" }),
    );
    expect(button().getAttribute("aria-haspopup")).toBe("menu");
    expect(button().getAttribute("aria-expanded")).toBe("false");
    open();
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".popup-menu")).toBeNull();
    expect(rows().map((element) => element.textContent)).toEqual([
      "api",
      "web",
      t("pane.subAgents"),
      `${t("brain.title")} · hangar`,
    ]);
  });

  it("marks what the pane shows now", () => {
    renderButton();
    open();
    expect(row("web").getAttribute("aria-checked")).toBe("true");
    expect(row("api").getAttribute("aria-checked")).toBe("false");
    expect(row(t("brain.title")).getAttribute("aria-checked")).toBe("false");
  });

  it("marks the view and no session in a pane with a view", () => {
    renderButton({ currentSession: null, currentView: "brain" });
    open();
    expect(row(t("brain.title")).getAttribute("aria-checked")).toBe("true");
    expect(row("web").getAttribute("aria-checked")).toBe("false");
  });

  it("hands over a chosen view or session and gives the keyboard back", () => {
    const calls = renderButton();
    open();
    act(() => {
      row(t("brain.title")).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(calls.views).toEqual(["brain"]);
    expect(calls.done).toBe(1);
    expect(document.body.querySelector(".popup-menu")).toBeNull();
    open();
    act(() => {
      row("api").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(calls.sessions).toEqual([1]);
  });

  it("keeps a right click or double click to itself", () => {
    // Like the pane header: a right click opens the session menu, a double click maximizes.
    let menus = 0;
    let maximized = 0;
    act(() => {
      root?.render(
        <I18nContext.Provider value={t}>
          <div
            onContextMenu={() => {
              menus += 1;
            }}
            onDoubleClick={() => {
              maximized += 1;
            }}
          >
            <PaneContentButton
              zoneLabel="Two side by side, right"
              sessions={[{ id: 1, title: "api" }]}
              currentSession={1}
              currentView={null}
              views={[]}
              brainProject={null}
              onSession={() => undefined}
              onView={() => undefined}
              onDone={() => undefined}
            />
          </div>
        </I18nContext.Provider>,
      );
    });
    const right = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => {
      button().dispatchEvent(right);
      button().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(right.defaultPrevented).toBe(true);
    expect(menus).toBe(0);
    expect(maximized).toBe(0);
    expect(document.body.querySelector(".popup-menu")).toBeNull();
  });

  it("offers no view that cannot show here", () => {
    renderButton({ views: [] });
    open();
    expect(rows().map((element) => element.textContent)).toEqual(["api", "web"]);
  });
});

describe("EmptyPane", () => {
  it("offers the views that can show in it", () => {
    const shown: PaneView[] = [];
    act(() => {
      root?.render(
        <I18nContext.Provider value={t}>
          <EmptyPane
            layout="pair"
            slot={1}
            ratios={[0.5]}
            views={["subAgents", "brain"]}
            onView={(view) => {
              shown.push(view);
            }}
          />
        </I18nContext.Provider>,
      );
    });
    const links = [...host.querySelectorAll<HTMLButtonElement>(".pane-empty-views button")];
    expect(links.map((link) => link.textContent)).toEqual([
      t("pane.subAgentsHere"),
      t("pane.brainHere"),
    ]);
    act(() => {
      links[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(shown).toEqual(["brain"]);
  });

  it("only says how to fill it when no view can show", () => {
    act(() => {
      root?.render(
        <I18nContext.Provider value={t}>
          <EmptyPane layout="pair" slot={1} ratios={[0.5]} />
        </I18nContext.Provider>,
      );
    });
    expect(host.textContent).toBe(t("split.empty"));
    expect(host.querySelector(".pane-empty-views")).toBeNull();
  });
});
