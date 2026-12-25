// @vitest-environment happy-dom

// The two limits all sessions share: steps, an own value, and what an invalid entry does; and the
// notice above the memory limit.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { LimitRows } from "./LimitRows";
import { MemoryNotice } from "./MemoryNotice";
import type { ResourceLimits } from "./resourceLimits";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
const GB = 1024 ** 3;
let host: HTMLElement;
let root: Root;
let limits: ResourceLimits;
/** The backend refuses every change. */
let refuse: boolean;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  limits = { cpuPercent: null, memoryMb: null };
  refuse = false;
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

/** Shows the rows with the current limits; a change comes back as the new ones, as in the app. */
function render() {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <LimitRows
          view={{ limits, cpuSupported: true, memoryTotal: 32 * GB }}
          language="en"
          onChange={(change) => {
            if (refuse) return;
            limits = { ...limits, ...change };
            queueMicrotask(render);
          }}
        />
      </I18nContext.Provider>,
    );
  });
}

function row(setting: string): HTMLElement {
  const element = host.querySelector<HTMLElement>(`[data-setting="${setting}"]`);
  if (element === null) throw new Error(`no row ${setting}`);
  return element;
}

const select = (setting: string) => row(setting).querySelector("select");
const input = (setting: string) => row(setting).querySelector("input");

async function choose(setting: string, value: string) {
  const element = select(setting);
  if (element === null) throw new Error("no select");
  await act(async () => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
}

async function enter(setting: string, text: string) {
  const element = input(setting);
  if (element === null) throw new Error("no field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Promise.resolve();
  });
}

describe("LimitRows", () => {
  it("sets a step and lifts it again, leaving the other limit alone", async () => {
    limits = { cpuPercent: null, memoryMb: 4096 };
    render();
    expect(select("cpuLimit")?.value).toBe("none");
    await choose("cpuLimit", "50");
    expect(limits).toEqual({ cpuPercent: 50, memoryMb: 4096 });
    expect(input("cpuLimit")).toBeNull();
    await choose("cpuLimit", "none");
    expect(limits).toEqual({ cpuPercent: null, memoryMb: 4096 });
  });

  it("takes an own CPU value and refuses an invalid one", async () => {
    render();
    await choose("cpuLimit", "own");
    expect(limits.cpuPercent).toBe(60);
    await enter("cpuLimit", "33");
    expect(limits.cpuPercent).toBe(33);
    expect(select("cpuLimit")?.value).toBe("own");
    await enter("cpuLimit", "500");
    expect(limits.cpuPercent).toBe(33);
    // The entry stays, marked, with the allowed range.
    expect(input("cpuLimit")?.value).toBe("500");
    expect(input("cpuLimit")?.getAttribute("aria-invalid")).toBe("true");
    const hint = row("cpuLimit").querySelector('[role="alert"]');
    expect(hint?.textContent).toBe(t("limits.range", { min: "10%", max: "99%" }));
    expect(input("cpuLimit")?.getAttribute("aria-describedby")).toBe(hint?.id);
    await enter("cpuLimit", "40");
    expect(limits.cpuPercent).toBe(40);
    expect(row("cpuLimit").querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the focus in the field after Enter", async () => {
    limits = { cpuPercent: 60, memoryMb: null };
    render();
    const field = input("cpuLimit");
    field?.focus();
    await enter("cpuLimit", "33");
    expect(limits.cpuPercent).toBe(33);
    expect(input("cpuLimit")).toBe(field);
    expect(document.activeElement).toBe(field);
  });

  it("shows the limit in force again after a refused entry", async () => {
    limits = { cpuPercent: 60, memoryMb: null };
    refuse = true;
    render();
    await enter("cpuLimit", "33");
    expect(input("cpuLimit")?.value).toBe("60");
  });

  it("offers memory as a share with its size, and an own value in GB", async () => {
    render();
    const texts = [...(select("memoryLimit")?.options ?? [])].map((option) => option.textContent);
    expect(texts).toEqual([
      t("limits.noWarning"),
      "75% (24 GB)",
      "50% (16 GB)",
      "25% (8 GB)",
      t("limits.own"),
    ]);
    await choose("memoryLimit", "16384");
    // The own value starts at the step chosen before.
    await choose("memoryLimit", "own");
    expect(limits.memoryMb).toBe(16384);
    expect(input("memoryLimit")?.value).toBe("16");
    await enter("memoryLimit", "12,5");
    expect(limits.memoryMb).toBe(12800);
  });
});

describe("MemoryNotice", () => {
  it("names both amounts and leads to the limit", () => {
    const open = vi.fn();
    const close = vi.fn();
    act(() => {
      root.render(
        <I18nContext.Provider value={t}>
          <MemoryNotice
            state={{ over: true, used: 18 * GB, limit: 16 * GB }}
            language="en"
            onOpenLimit={open}
            onClose={close}
          />
        </I18nContext.Provider>,
      );
    });
    expect(host.textContent).toContain("18 GB");
    expect(host.textContent).toContain("16 GB");
    const [change, dismiss] = [...host.querySelectorAll("button")];
    act(() => {
      change?.click();
      dismiss?.click();
    });
    expect(open).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
});
