// @vitest-environment happy-dom

// Choosing how the model menu sets its groups apart: three cards in one radio group.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { ModelGroups } from "./modelGroups";
import { ModelGroupsSetting } from "./ModelGroupsSetting";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLElement;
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

function show(value: ModelGroups) {
  const onChange = vi.fn<(value: ModelGroups) => void>();
  act(() => {
    root.render(
      <I18nContext.Provider value={createTranslator("en")}>
        <ModelGroupsSetting value={value} onChange={onChange} />
      </I18nContext.Provider>,
    );
  });
  return onChange;
}

const radios = () => [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];

describe("the model groups setting", () => {
  it("offers the three looks by name, the stored one checked", () => {
    show("colors");
    expect(radios().map((radio) => radio.labels?.[0]?.textContent)).toEqual([
      "Bar",
      "Boxes",
      "Colors",
    ]);
    expect(radios().map((radio) => radio.checked)).toEqual([false, false, true]);
    const group = host.querySelector('[role="radiogroup"]');
    const name = document.getElementById(group?.getAttribute("aria-labelledby") ?? "");
    expect(name?.textContent).toBe("Groups in the model menu");
  });

  it("stores a choice with one click", () => {
    const onChange = show("colors");
    act(() => {
      radios()[1]?.click();
    });
    expect(onChange).toHaveBeenCalledWith("boxes");
  });
});
