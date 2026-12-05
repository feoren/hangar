// @vitest-environment happy-dom

// The brain button in a session row's hover actions (ADR 0040): it names what it opens and hands
// over its own session, once per click.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { RowBrainButton } from "./Sidebar";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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

describe("RowBrainButton", () => {
  it("opens the second brain of its own session, once per click", () => {
    const opened: number[] = [];
    act(() => {
      root?.render(
        <I18nContext.Provider value={createTranslator("en")}>
          <RowBrainButton
            sessionId={7}
            onOpen={(id) => {
              opened.push(id);
            }}
          />
        </I18nContext.Provider>,
      );
    });
    const button = host.querySelector("button");
    expect(button?.getAttribute("aria-label")).toBe(createTranslator("en")("brain.openProject"));
    expect(button?.getAttribute("title")).toBe(button?.getAttribute("aria-label"));
    act(() => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(opened).toEqual([7]);
  });
});
