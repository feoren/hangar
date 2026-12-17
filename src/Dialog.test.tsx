// @vitest-environment happy-dom

// Every dialog can be resized by its edges and corners (Dialog.tsx): it opens at its own size,
// keeps a size chosen by dragging per kind of dialog, and a double click on a grip gives it its
// own size back. The drag arithmetic is tested in dialogSize.test.ts and DialogResize.test.tsx.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog } from "./Dialog";
import { createTranslator, I18nContext } from "./i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let host: HTMLDivElement;
let root: Root;

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
}

beforeEach(() => {
  localStorage.clear();
  setViewport(1200, 900);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  // The panel's own size, as the stylesheet would give it.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width: 420,
    height: 240,
    top: 330,
    left: 390,
    right: 810,
    bottom: 570,
    x: 390,
    y: 330,
    toJSON: () => ({}),
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

function show(props: { className?: string; resize?: false } = {}) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <Dialog labelledBy="test-title" onClose={vi.fn()} {...props}>
          <h2 id="test-title">Title</h2>
          <button type="button">Only button</button>
        </Dialog>
      </I18nContext.Provider>,
    );
  });
}

const frame = () => document.querySelector<HTMLElement>('[role="dialog"]');
const grip = (edge: string) => document.querySelector<HTMLElement>(`.dialog-resize.${edge}`);

function drag(edge: string, dx: number, dy = 0) {
  const target = grip(edge);
  if (target === null) throw new Error(`no grip ${edge}`);
  const event = (type: string, x: number, y: number) =>
    new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y });
  act(() => {
    target.dispatchEvent(event("pointerdown", 100, 100));
    target.dispatchEvent(event("pointermove", 100 + dx, 100 + dy));
    target.dispatchEvent(event("pointerup", 100 + dx, 100 + dy));
  });
}

describe("a resizable dialog", () => {
  it("opens at its own size, with grips inside the dialog and one in the Tab order", () => {
    show({ className: "broadcast" });
    expect(frame()?.style.width).toBe("");
    expect(frame()?.classList.contains("sized")).toBe(false);
    expect(frame()?.querySelector(".dialog.broadcast")).not.toBeNull();
    expect(frame()?.querySelectorAll(".dialog-resize")).toHaveLength(8);
    expect(grip("se")?.getAttribute("tabindex")).toBe("0");
    // The corner reports the size shown, so a screen reader can follow the arrow keys.
    expect(grip("se")?.getAttribute("aria-valuetext")).toBe("420 × 240 px");
  });

  it("keeps a size chosen by dragging per kind of dialog, also for the next opening", () => {
    show({ className: "broadcast" });
    drag("se", 40, 30);
    expect(frame()?.style.width).toBe("500px");
    expect(frame()?.style.height).toBe("300px");
    expect(frame()?.classList.contains("sized")).toBe(true);
    expect(JSON.parse(localStorage.getItem("hangar.dialogSize.broadcast") ?? "null")).toEqual({
      width: 500,
      height: 300,
    });
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    show({ className: "broadcast" });
    expect(frame()?.style.width).toBe("500px");
    // Another kind of dialog keeps its own size.
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    show({ className: "pr-dialog" });
    expect(frame()?.style.width).toBe("");
  });

  it("takes the arrow keys on the corner and gives its own size back on a double click", () => {
    show({ className: "broadcast" });
    act(() => {
      grip("se")?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(frame()?.style.width).toBe("436px");
    act(() => {
      grip("e")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(frame()?.style.width).toBe("");
    expect(frame()?.classList.contains("sized")).toBe(false);
    expect(localStorage.getItem("hangar.dialogSize.broadcast")).toBeNull();
  });

  it("grows a dialog held at the top downward only, without grips on its top edge", () => {
    show({ className: "launcher" });
    expect(grip("n")).toBeNull();
    expect(grip("ne")).toBeNull();
    drag("s", 0, 30);
    expect(frame()?.style.height).toBe("270px");
  });

  it("has no grips when the dialog is placed beside something", () => {
    show({ className: "queue-editor anchored", resize: false });
    expect(frame()?.querySelector(".dialog-resize")).toBeNull();
  });
});

describe("a dialog whose focused control goes away", () => {
  it("takes the focus back, so Tab and Escape still reach it", () => {
    const view = (withButton: boolean) => (
      <I18nContext.Provider value={t}>
        <Dialog labelledBy="title" onClose={() => undefined}>
          <h2 id="title">Title</h2>
          {withButton && <button type="button">Go</button>}
        </Dialog>
      </I18nContext.Provider>
    );
    act(() => {
      root.render(view(true));
    });
    expect(document.activeElement?.textContent).toBe("Go");
    act(() => {
      root.render(view(false));
    });
    expect(document.activeElement?.getAttribute("aria-modal")).toBe("true");
  });
});
