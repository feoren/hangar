// @vitest-environment happy-dom

// The hint over a pane names what the drop inserts: a dragged note inserts its text, not a path,
// so it must not promise a path (it did while notes and paths shared one hint).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SessionTerminal } from "./terminal";
import { type DropKind, TerminalPane } from "./TerminalPane";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

class QuietObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** Only what the pane calls; the real class needs xterm and the backend. */
function fakeTerminal(): SessionTerminal {
  const blank: unknown = Object.create(SessionTerminal.prototype);
  if (!(blank instanceof SessionTerminal)) throw new Error("prototype is not a terminal");
  return Object.assign(blank, {
    mount: vi.fn(),
    fit: vi.fn(),
    focus: vi.fn(),
    subscribeLastPrompt: () => () => undefined,
    lastPrompt: () => null,
    revealLastPrompt: vi.fn(),
  });
}

let host: HTMLElement;
let root: Root | null = null;
const original: unknown = Reflect.get(globalThis, "ResizeObserver");

function hint(dropping: DropKind | null): string | null {
  root = createRoot(host);
  act(() => {
    root?.render(
      <TerminalPane
        terminal={fakeTerminal()}
        sessionId={1}
        active
        visible
        split={null}
        dropping={dropping}
        promptBar
        onFocusPane={() => undefined}
        onMaximize={() => undefined}
        onHeaderMenu={() => undefined}
      />,
    );
  });
  return host.querySelector(".drop-hint-label")?.textContent ?? null;
}

beforeEach(() => {
  Reflect.set(globalThis, "ResizeObserver", QuietObserver);
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
  Reflect.set(globalThis, "ResizeObserver", original);
});

describe("TerminalPane drop hint", () => {
  it("promises the note when a note is dragged over the pane", () => {
    expect(hint("note")).toBe("Drop to insert the note");
  });

  it("promises the path when files or a tree row are dragged over the pane", () => {
    expect(hint("path")).toBe("Drop to insert the path");
  });

  it("shows no hint while nothing is dragged over the pane", () => {
    expect(hint(null)).toBeNull();
  });
});
