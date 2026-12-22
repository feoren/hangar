// @vitest-environment happy-dom

// The tiles of the second brain's shapes (ADR 0040, "Two drawings"): every picture is in the drawing
// chosen now.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrainDrawing } from "./brainDrawing";
import { BRAIN_SHAPES } from "./brainShape";
import { BrainShapePicker } from "./BrainShapePicker";
import { createTranslator, I18nContext } from "./i18n";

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

function show(drawing: BrainDrawing, onChange = vi.fn()): void {
  act(() => {
    root.render(
      <I18nContext.Provider value={createTranslator("en")}>
        <BrainShapePicker
          value="tree"
          drawing={drawing}
          design="standard"
          dark
          onChange={onChange}
        />
      </I18nContext.Provider>,
    );
  });
}

describe("the shape tiles", () => {
  it("show the points of light as dots, the bodies as painted pictures", async () => {
    show("points");
    await vi.waitFor(() => {
      const dotted = [...host.querySelectorAll("svg.shape-picture")].filter(
        (picture) => picture.querySelector("circle") !== null,
      );
      expect(dotted).toHaveLength(BRAIN_SHAPES.length);
    });
    expect(host.querySelector("canvas")).toBeNull();
    show("bodies");
    expect(host.querySelectorAll("canvas.shape-picture")).toHaveLength(BRAIN_SHAPES.length);
    expect(host.querySelector("svg.shape-picture")).toBeNull();
  });

  it("keep the chosen shape when the drawing changes", () => {
    for (const drawing of ["points", "bodies"] as const) {
      show(drawing);
      const chosen = host.querySelector<HTMLInputElement>("input:checked");
      expect(chosen?.value).toBe("tree");
    }
  });
});
