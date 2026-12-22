// @vitest-environment happy-dom

// The model flyout as people use it: from ten models on a filter field sits at its top, typing
// on a row goes into it, and the arrow keys move between the field and the rows.

import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { modelSections, type LocalLlmState } from "./localLlm";
import { MODEL_GROUPS, type ModelGroups } from "./modelGroups";
import { ModelFlyout } from "./ModelMenu";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");

function state(count: number): LocalLlmState {
  const names = ["qwen3", "llama3", "gemma3", "phi4", "mistral", "deepseek"];
  return {
    ollama: {
      running: true,
      models: Array.from({ length: count }, (_, index) => {
        const id = `${names[index % names.length] ?? "m"}:${String(index + 1)}b`;
        return { id, label: id, loaded: false };
      }),
    },
    lmstudio: { running: false, models: [] },
    llamaapp: { running: false, models: [] },
    strata: { running: false, models: [] },
    unsloth: { running: false, models: [] },
    magnitude: { running: false, models: [] },
  };
}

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

function open(count: number, groups: ModelGroups = "colors") {
  const onBack = vi.fn();
  const onClose = vi.fn();
  const sections = modelSections(
    { name: "Aider", models: [{ id: "opus", label: "Opus" }], localSources: ["ollama"] },
    state(count - 1),
  );
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <ModelFlyout
          program="Aider"
          sections={sections}
          groups={groups}
          place={{ x: 0, y: 0, flipAbove: 0 }}
          autoFocus
          anchor={createRef()}
          onPick={vi.fn()}
          onBack={onBack}
          onClose={onClose}
        />
      </I18nContext.Provider>,
    );
  });
  return { onBack, onClose };
}

const field = () => document.querySelector<HTMLInputElement>(".menu-filter-input");
const rows = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map(
    (row) => row.querySelector(".menu-label")?.textContent,
  );

function key(target: Element | null, name: string) {
  act(() => {
    target?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  });
}

function type(value: string) {
  const input = field();
  if (input === null) throw new Error("no filter");
  act(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the model filter", () => {
  it("is not there for a short list", () => {
    open(9);
    expect(field()).toBeNull();
  });

  it("narrows a long list and says so when nothing matches", () => {
    open(12);
    expect(field()?.getAttribute("aria-label")).toBe("Filter models");
    type("qwen");
    expect(rows()).toEqual(["qwen3:1b", "qwen3:7b"]);
    type("nothing-like-it");
    expect(rows()).toEqual([]);
    expect(document.body.textContent).toContain("No model matches “nothing-like-it”.");
  });

  it("takes what is typed on a row and moves between field and rows with the arrows", () => {
    open(12);
    const first = document.activeElement;
    expect(first?.getAttribute("role")).toBe("menuitem");
    key(first, "g");
    expect(document.activeElement).toBe(field());
    expect(field()?.value).toBe("g");
    expect(rows()).toEqual(["gemma3:3b", "gemma3:9b"]);
    key(field(), "ArrowDown");
    expect(document.activeElement?.textContent).toContain("gemma3:3b");
    key(document.activeElement, "ArrowUp");
    expect(document.activeElement).toBe(field());
  });

  it("empties the field with Escape before it leaves the menu", () => {
    const { onBack } = open(12);
    type("phi");
    key(field(), "Escape");
    expect(field()?.value).toBe("");
    expect(onBack).not.toHaveBeenCalled();
    key(field(), "Escape");
    expect(onBack).toHaveBeenCalled();
  });
});

describe("the groups", () => {
  const groups = () =>
    Array.from(document.querySelectorAll('[role="menu"] [role="group"]'), (group) => {
      const name = document.getElementById(group.getAttribute("aria-labelledby") ?? "");
      return name?.textContent;
    });

  for (const look of MODEL_GROUPS) {
    it(`have a name each and are one list for the keyboard with "${look}"`, () => {
      open(12, look);
      expect(document.querySelector(".model-menu")?.classList.contains(`groups-${look}`)).toBe(
        true,
      );
      expect(groups()).toEqual(["Aider Cloud", "Ollama Local · 11 models"]);
      // From the last row of a group to the first one of the next, and back.
      const first = document.activeElement;
      expect(first?.textContent).toContain("Opus");
      key(first, "ArrowDown");
      const next = document.activeElement;
      expect(next?.closest("[data-tone]")?.getAttribute("data-tone")).toBe("ollama");
      key(next, "ArrowUp");
      expect(document.activeElement).toBe(first);
      key(first, "End");
      expect(document.activeElement?.closest("[data-tone]")).toBe(next?.closest("[data-tone]"));
    });
  }

  it("keep saying how many models a server holds while the filter narrows them", () => {
    open(12);
    type("qwen");
    expect(rows()).toHaveLength(2);
    expect(groups()).toEqual(["Ollama Local · 11 models"]);
  });
});
