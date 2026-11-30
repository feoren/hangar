// @vitest-environment happy-dom

// The right panel's tabs follow the notes panel's mode (ADR 0037): without the notes while
// "Hide notes panel" is on, the arrows still wrap through the tabs there are.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { SideTab } from "./layout";
import { sideTabs } from "./notesMode";
import { SidePanel } from "./SidePanel";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let host: HTMLDivElement;
let root: Root;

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
});

function render(tab: SideTab, tabs: readonly SideTab[] | undefined, onTab = vi.fn()) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <SidePanel
          tab={tab}
          {...(tabs === undefined ? {} : { tabs })}
          onTab={onTab}
          mode="docked"
          onEscape={() => undefined}
          notes={<p className="probe-notes">notes</p>}
          changes={<p>changes</p>}
          files={<p>files</p>}
        />
      </I18nContext.Provider>,
    );
  });
  return onTab;
}

const tabIds = () => [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.id);

describe("SidePanel tabs", () => {
  it("offers all three tabs by default", () => {
    render("notes", undefined);
    expect(tabIds()).toEqual(["side-tab-notes", "side-tab-changes", "side-tab-files"]);
    expect(host.querySelector(".probe-notes")).not.toBeNull();
  });

  it("leaves the notes out while they are hidden, panel included", () => {
    render("changes", sideTabs(true, false));
    expect(tabIds()).toEqual(["side-tab-changes", "side-tab-files"]);
    expect(host.querySelector(".probe-notes")).toBeNull();
  });

  it("wraps the arrows through the tabs there are", () => {
    const onTab = render("files", sideTabs(true, false));
    const files = host.querySelector<HTMLButtonElement>("#side-tab-files");
    act(() => {
      files?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(onTab).toHaveBeenLastCalledWith("changes");
    const changes = host.querySelector<HTMLButtonElement>("#side-tab-changes");
    act(() => {
      changes?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(onTab).toHaveBeenLastCalledWith("files");
  });

  it("shows the notes again on demand", () => {
    render("notes", sideTabs(true, true));
    expect(tabIds()).toContain("side-tab-notes");
    expect(host.querySelector(".probe-notes")).not.toBeNull();
  });
});
