// @vitest-environment happy-dom

// A pane without a session says in one sentence what to do and offers that step as a button.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { EmptyPane } from "./TerminalPane";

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

const ratios = [0.5];

function render(onNewSession: (() => void) | null) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <EmptyPane layout="pair" slot={1} ratios={ratios} onNewSession={onNewSession} />
      </I18nContext.Provider>,
    );
  });
}

describe("EmptyPane", () => {
  it("offers a new session as its next step", () => {
    const start = vi.fn();
    render(start);
    const found = host.querySelector("button");
    expect(found?.textContent).toBe("New session");
    act(() => {
      found?.click();
    });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("shows no button while no program can start", () => {
    render(null);
    expect(host.querySelector("button")).toBeNull();
    expect(host.textContent).toContain("Drag a session");
  });
});
