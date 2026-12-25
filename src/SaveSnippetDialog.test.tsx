// @vitest-environment happy-dom

// "Save as snippet": the text goes out cleaned, with the name when one was typed.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { SaveSnippetDialog } from "./SaveSnippetDialog";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const onSave = vi.fn<(text: string, name: string) => void>();
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  onSave.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root.render(
      <I18nContext.Provider value={createTranslator("en")}>
        <SaveSnippetDialog
          text={"First line\nsecond line"}
          snippets={[]}
          onSave={onSave}
          onShowSnippets={() => undefined}
          onClose={() => undefined}
        />
      </I18nContext.Provider>,
    );
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

function save() {
  act(() => {
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it("saves without a name and shows the first line in its place", () => {
  expect(document.querySelector<HTMLInputElement>("form input")?.placeholder).toBe("First line");
  save();
  expect(onSave).toHaveBeenCalledExactlyOnceWith("First line\nsecond line", "");
});

it("saves the typed name, cleaned", () => {
  const name = document.querySelector<HTMLInputElement>("form input");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      name,
      "  My   review ",
    );
    name?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  save();
  expect(onSave).toHaveBeenCalledExactlyOnceWith("First line\nsecond line", "My review");
});
