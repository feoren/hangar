// @vitest-environment happy-dom

// The model field of Settings > Sub-agents: Escape in the typed model id takes back only that
// field. The dialog around it stays open until the next Escape.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog } from "./Dialog";
import { createTranslator, I18nContext } from "./i18n";
import { ModelField } from "./SubAgentModelField";
import { OTHER_MODEL } from "./subAgentModels";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let host: HTMLDivElement;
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
  document.body.replaceChildren();
});

function mount(onClose: () => void) {
  act(() => {
    root?.render(
      <I18nContext.Provider value={t}>
        <Dialog labelledBy="none" onClose={onClose}>
          <ModelField
            program="claude"
            value={{ model: null, effort: null }}
            label="Model"
            onChange={() => undefined}
          />
        </Dialog>
      </I18nContext.Provider>,
    );
  });
}

function escapeIn(element: Element) {
  act(() => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

describe("ModelField", () => {
  it("takes back the typed id on Escape without closing the dialog around it", () => {
    const onClose = vi.fn();
    mount(onClose);
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Model"]');
    if (select === null) throw new Error("no model select");
    act(() => {
      select.value = OTHER_MODEL;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const typed = document.querySelector(`input[aria-label="${t("subAgentLib.modelOtherLabel")}"]`);
    if (typed === null) throw new Error("no text field for another id");

    escapeIn(typed);
    expect(document.querySelector(".model-text")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Without a field open, the same key closes the dialog.
    escapeIn(select);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
