// @vitest-environment happy-dom

// The snippet picker: every snippet in the list, the whole text of the chosen one beside it, and
// the keyboard inserts exactly the one that is shown.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { SnippetPicker } from "./SnippetPicker";
import type { Snippet } from "./snippets";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
const list: Snippet[] = Array.from({ length: 12 }, (_, index) => ({
  id: `s-${String(index)}`,
  text: `Snippet ${String(index)}\nsecond line ${String(index)}`,
}));
let root: Root;
let host: HTMLDivElement;
const onInsert = vi.fn<(snippet: Snippet) => void>();
const onSend = vi.fn<(snippet: Snippet) => void>();
const onPin = vi.fn<(id: string, pinned: boolean) => void>();

beforeEach(() => {
  onInsert.mockReset();
  onSend.mockReset();
  onPin.mockReset();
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

function render(snippets: Snippet[] = list, canInsert = true) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <SnippetPicker
          snippets={snippets}
          uses={{}}
          canInsert={canInsert}
          onInsert={onInsert}
          onSend={onSend}
          onPin={onPin}
          onManage={() => undefined}
          onClose={() => undefined}
        />
      </I18nContext.Provider>,
    );
  });
}

function press(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    document
      .querySelector(".launcher-input")
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
      );
  });
}

const preview = () => document.querySelector(".snippet-preview")?.textContent;

describe("SnippetPicker", () => {
  it("lists every snippet and shows the whole text of the chosen one", () => {
    render();
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(12);
    expect(preview()).toBe(list[0]?.text);
    press("ArrowDown");
    expect(preview()).toBe(list[1]?.text);
    press("Enter");
    expect(onInsert).toHaveBeenCalledExactlyOnceWith(list[1]);
  });

  it("sends on Ctrl+Enter, once per press and only with a session", () => {
    render();
    press("ArrowDown");
    press("Enter", { ctrlKey: true });
    press("Enter", { ctrlKey: true, repeat: true });
    expect(onSend).toHaveBeenCalledExactlyOnceWith(list[1]);
    expect(onInsert).not.toHaveBeenCalled();
    render(list, false);
    press("Enter", { ctrlKey: true });
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("wraps around at both ends", () => {
    render();
    press("ArrowUp");
    expect(preview()).toBe(list[11]?.text);
    press("ArrowDown");
    expect(preview()).toBe(list[0]?.text);
  });

  it("inserts on a click and pins with the star, which inserts nothing", () => {
    render();
    act(() => {
      document.querySelectorAll<HTMLElement>(".snippet-pin")[2]?.click();
    });
    expect(onPin).toHaveBeenCalledExactlyOnceWith("s-2", true);
    expect(onInsert).not.toHaveBeenCalled();
    act(() => {
      document.querySelectorAll<HTMLElement>('[role="option"]')[3]?.click();
    });
    expect(onInsert).toHaveBeenCalledExactlyOnceWith(list[3]);
  });

  it("keeps the keyboard working after a click into the preview", () => {
    render();
    const frame = document.querySelector<HTMLElement>('[role="dialog"]');
    act(() => {
      frame?.focus();
      frame?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(preview()).toBe(list[1]?.text);
    expect(document.activeElement).toBe(document.querySelector(".launcher-input"));
    act(() => {
      frame?.focus();
      frame?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onInsert).toHaveBeenCalledExactlyOnceWith(list[1]);
  });

  it.each([
    [".dialog-resize.se", "ArrowDown"],
    [".snippet-preview", "PageDown"],
  ])("leaves the keys on %s where they are", (selector, key) => {
    render();
    const target = document.querySelector<HTMLElement>(selector);
    expect(target).not.toBeNull();
    if (target !== null) target.tabIndex = 0;
    act(() => {
      target?.focus();
      target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    expect(document.activeElement).toBe(target);
    expect(preview()).toBe(list[0]?.text);
  });

  it("leaves Enter on the button to the button", () => {
    render();
    act(() => {
      document
        .querySelector(".snippet-picker-foot button")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onInsert).not.toHaveBeenCalled();
  });

  it("inserts nothing without a session and says why", () => {
    render(list, false);
    press("Enter");
    expect(onInsert).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(t("launcher.noSession"));
  });

  it("names the next step without any snippet", () => {
    render([]);
    press("ArrowDown");
    press("Enter");
    expect(document.body.textContent).toContain(t("snippets.empty"));
    expect(document.body.textContent).toContain(t("snippets.edit"));
  });
});
