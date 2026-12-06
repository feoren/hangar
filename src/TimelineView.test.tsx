// @vitest-environment happy-dom

// The slider over the steps of the timeline: it appears with two steps, rests on the newest, shows
// the picked step's changes and goes back through the same confirmation as the list.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const HEAD = "89abcdef0123456789abcdef0123456789abcdef";

function step(number: number, prompt: string, files: number) {
  return {
    number,
    sha: SHA,
    createdAt: 1_700_000_000 + number,
    files,
    kind: "step",
    prompt,
    parent: HEAD,
  };
}

const api = vi.hoisted(() => ({
  snapshotList: vi.fn(),
  snapshotDiff: vi.fn<(id: number, number: number) => Promise<unknown>>(),
  snapshotRestore: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
vi.mock("./api", () => ({ api }));

import { createTranslator, I18nContext } from "./i18n";
import { TimelineView } from "./TimelineView";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let host: HTMLDivElement;
let root: Root | null = null;

function listOf(snapshots: ReturnType<typeof step>[]) {
  return {
    isRepo: true,
    root: "/work/app",
    head: HEAD,
    snapshots,
    skipped: null,
    others: 0,
    busy: false,
  };
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  api.snapshotDiff.mockImplementation(() =>
    Promise.resolve({ isRepo: true, files: [], diff: "", truncated: false }),
  );
  api.snapshotRestore.mockResolvedValue({ kind: "restored", files: 1, undo: 4 });
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

async function show() {
  await act(async () => {
    root?.render(
      <I18nContext.Provider value={t}>
        <TimelineView
          sessionId={7}
          reload="a"
          language="en"
          working={false}
          onBusy={() => undefined}
          onRestored={() => undefined}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}

function slider(): HTMLInputElement | null {
  return host.querySelector<HTMLInputElement>("#timeline-step");
}

function button(text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((each) => each.textContent === text);
}

/** Lets the slider rest, so the step's changes are asked for. */
async function rest() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
}

function pick(value: number) {
  act(() => {
    const input = slider();
    if (input === null) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      String(value),
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("TimelineView slider", () => {
  it("is not there for a single step, which the list shows as before", async () => {
    api.snapshotList.mockResolvedValue(listOf([step(1, "only step", 1)]));
    await show();
    expect(slider()).toBeNull();
    expect(host.querySelector(".commit-list")).not.toBeNull();
  });

  it("rests on the newest step and keeps the list of all steps folded away", async () => {
    api.snapshotList.mockResolvedValue(
      listOf([step(3, "third", 3), step(2, "second", 2), step(1, "first", 1)]),
    );
    await show();
    expect(slider()?.value).toBe("3");
    expect(slider()?.min).toBe("1");
    expect(slider()?.max).toBe("3");
    expect(host.querySelector("output")?.textContent).toBe("Step 3 of 3");
    expect(host.querySelector(".timeline-slider-step")?.textContent).toContain("third");
    expect(host.querySelector(".commit-list")).toBeNull();
    // The newest step's changes are read once the slider rests.
    expect(api.snapshotDiff).not.toHaveBeenCalled();
    await rest();
    expect(api.snapshotDiff).toHaveBeenCalledWith(7, 3);
  });

  it("shows the picked step and reads its changes once", async () => {
    api.snapshotList.mockResolvedValue(
      listOf([step(3, "third", 3), step(2, "second", 2), step(1, "first", 1)]),
    );
    await show();
    pick(1);
    expect(host.querySelector(".timeline-slider-step")?.textContent).toContain("first");
    expect(host.querySelector("output")?.textContent).toBe("Step 1 of 3");
    await rest();
    expect(api.snapshotDiff).toHaveBeenCalledWith(7, 1);
    pick(3);
    await rest();
    pick(1);
    await rest();
    expect(api.snapshotDiff.mock.calls.filter((call) => call[1] === 1)).toHaveLength(1);
  });

  it("asks once for a drag over several steps", async () => {
    api.snapshotList.mockResolvedValue(
      listOf([step(3, "third", 3), step(2, "second", 2), step(1, "first", 1)]),
    );
    await show();
    pick(2);
    pick(1);
    await rest();
    expect(api.snapshotDiff.mock.calls.map((call) => call[1])).toEqual([1]);
  });

  it("goes back to the picked step only after the confirmation", async () => {
    api.snapshotList.mockResolvedValue(
      listOf([step(3, "third", 3), step(2, "second", 2), step(1, "first", 1)]),
    );
    await show();
    pick(2);
    await act(async () => {
      button(t("timeline.restore"))?.click();
      await Promise.resolve();
    });
    expect(api.snapshotRestore).not.toHaveBeenCalled();
    await act(async () => {
      button(t("timeline.restoreConfirm"))?.click();
      await Promise.resolve();
    });
    expect(api.snapshotRestore).toHaveBeenCalledWith(7, 2);
  });

  it("unfolds the list of all steps on request", async () => {
    api.snapshotList.mockResolvedValue(listOf([step(2, "second", 2), step(1, "first", 1)]));
    await show();
    act(() => {
      button(t("timeline.showSteps"))?.click();
    });
    expect(host.querySelectorAll(".commit-list .commit")).toHaveLength(2);
    expect(button(t("timeline.hideSteps"))).not.toBeUndefined();
  });
});
