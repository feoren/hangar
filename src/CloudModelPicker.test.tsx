// @vitest-environment happy-dom

// The search over a cloud provider's models (ADR 0038): it loads the list once, filters as the
// person types, moves with the arrows, starts with Enter or a click and offers a retry when the
// list did not come.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CloudModelPicker } from "./CloudModelPicker";
import type { CloudModel } from "./cloudModels";
import { createTranslator, I18nContext } from "./i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

const MODELS = [
  { id: "anthropic/claude-sonnet-4.5", label: "Anthropic: Claude Sonnet 4.5", reasoning: true },
  { id: "qwen/qwen3-coder:free", label: "Qwen: Qwen3 Coder (free)", reasoning: false },
  { id: "openai/gpt-5", label: "OpenAI: GPT-5" },
  { id: "bad id", label: "Dropped" },
];

beforeEach(() => {
  // happy-dom has no layout.
  Element.prototype.scrollIntoView = vi.fn();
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

async function render(
  load: () => Promise<unknown>,
  efforts: readonly string[] = [],
  top?: readonly CloudModel[],
) {
  const onPick = vi.fn<(model: CloudModel, effort?: string) => void>();
  const onClose = vi.fn();
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <CloudModelPicker
          provider="openrouter"
          program="Claude Code"
          load={load}
          efforts={efforts}
          {...(top === undefined ? {} : { top })}
          onPick={onPick}
          onClose={onClose}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
  const input = document.querySelector<HTMLInputElement>(".launcher-input");
  if (input === null) throw new Error("no field");
  return { onPick, onClose, input };
}

function options(): string[] {
  return Array.from(document.querySelectorAll('[role="option"] .launcher-label')).map(
    (option) => option.textContent,
  );
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    // React tracks the value it set; the prototype's setter makes the change visible to it.
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function key(input: HTMLInputElement, name: string) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  });
}

describe("CloudModelPicker", () => {
  it("lists the valid models, focused in the field, with a count", async () => {
    const { input } = await render(() => Promise.resolve(MODELS));
    expect(document.activeElement).toBe(input);
    expect(options()).toEqual([
      "Anthropic: Claude Sonnet 4.5",
      "Qwen: Qwen3 Coder (free)",
      "OpenAI: GPT-5",
    ]);
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Models: 3");
    expect(input.getAttribute("aria-label")).toBe("Start Claude Code with a model from OpenRouter");
  });

  it("lists the top models first with their rank, also among the hits", async () => {
    const top = [
      { id: "openai/gpt-5", label: "OpenAI: GPT-5", reasoning: false },
      { id: "qwen/qwen3-coder:free", label: "Qwen: Qwen3 Coder (free)", reasoning: false },
    ];
    const { input, onPick } = await render(() => Promise.resolve(MODELS), [], top);
    expect(options()).toEqual([
      "OpenAI: GPT-5",
      "Qwen: Qwen3 Coder (free)",
      "Anthropic: Claude Sonnet 4.5",
    ]);
    const details = Array.from(document.querySelectorAll('[role="option"] .launcher-detail')).map(
      (detail) => detail.textContent,
    );
    expect(details[0]).toBe("Rank 1 · openai/gpt-5");
    expect(details[2]).toBe("anthropic/claude-sonnet-4.5");
    type(input, "o");
    expect(options()[0]).toBe("OpenAI: GPT-5");
    key(input, "Enter");
    expect(onPick).toHaveBeenCalledWith({
      id: "openai/gpt-5",
      label: "OpenAI: GPT-5",
      reasoning: false,
    });
  });

  it("filters as you type and starts with the selected model on Enter", async () => {
    const { input, onPick } = await render(() => Promise.resolve(MODELS));
    type(input, "coder free");
    expect(options()).toEqual(["Qwen: Qwen3 Coder (free)"]);
    key(input, "Enter");
    expect(onPick).toHaveBeenCalledWith({
      id: "qwen/qwen3-coder:free",
      label: "Qwen: Qwen3 Coder (free)",
      reasoning: false,
    });
    type(input, "nothing like this");
    expect(options()).toEqual([]);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      "No model matches your search.",
    );
  });

  it("moves with the arrows, wraps around and starts with a click", async () => {
    const { input, onPick } = await render(() => Promise.resolve(MODELS));
    key(input, "ArrowDown");
    const selected = () => document.querySelector('[aria-selected="true"]')?.textContent ?? "";
    expect(selected()).toContain("Qwen3 Coder");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      document.querySelector('[aria-selected="true"]')?.id,
    );
    key(input, "ArrowUp");
    key(input, "ArrowUp");
    expect(selected()).toContain("GPT-5");
    const first = document.querySelector<HTMLElement>('[role="option"]');
    act(() => {
      first?.click();
    });
    expect(onPick).toHaveBeenCalledWith(MODELS[0]);
    // Without a level choice the program's default stays: no effort.
    expect(onPick.mock.calls[0]).toHaveLength(1);
  });

  it("starts a reasoning model with the chosen level, other models without one", async () => {
    const { input, onPick } = await render(
      () => Promise.resolve(MODELS),
      ["low", "medium", "high"],
    );
    const radios = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios.map((radio) => radio.parentElement?.textContent)).toEqual([
      "Default",
      "Low",
      "Medium",
      "High",
    ]);
    expect(radios[0]?.checked).toBe(true);
    // Only the reasoning model says it takes one.
    expect(document.querySelector('[role="option"] .launcher-detail')?.textContent).toContain(
      "with reasoning",
    );
    act(() => {
      radios[3]?.click();
    });
    key(input, "Enter");
    expect(onPick).toHaveBeenLastCalledWith(MODELS[0], "high");
    type(input, "qwen");
    key(input, "Enter");
    expect(onPick).toHaveBeenLastCalledWith(MODELS[1]);
  });

  it("shows no level choice where the program takes none", async () => {
    await render(() => Promise.resolve(MODELS));
    expect(document.querySelector('input[type="radio"]')).toBeNull();
  });

  it("says so when the provider lists no model with tools", async () => {
    await render(() => Promise.resolve([]));
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      "OpenRouter offers no model that works with tools right now.",
    );
  });

  it("says when the list did not come and loads it again on request", async () => {
    const load = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(MODELS);
    await render(load);
    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      "The model list from OpenRouter could not be loaded.",
    );
    const retry = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Try again",
    );
    await act(async () => {
      retry?.click();
      await Promise.resolve();
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(options()).toHaveLength(3);
  });
});
