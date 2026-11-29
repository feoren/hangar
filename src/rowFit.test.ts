// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";

import { FIT_DROP_ORDER, fitLine } from "./rowFit";

/**
 * A line of `width` px whose cells take the given widths; the test DOM has no layout, so the line's
 * scroll width is the sum of the cells it still shows.
 */
function line(
  width: number | (() => number),
  cells: Record<string, number>,
  title = 40,
): HTMLElement {
  const element = document.createElement("span");
  element.className = "row-line";
  const titleSpan = document.createElement("span");
  titleSpan.className = "session-title";
  element.append(titleSpan);
  for (const [id, size] of Object.entries(cells)) {
    const cell = document.createElement("span");
    cell.className = "row-cell";
    cell.dataset.cell = id;
    cell.dataset.size = String(size);
    element.append(cell);
  }
  Object.defineProperty(element, "clientWidth", {
    get: () => (typeof width === "number" ? width : width()),
  });
  Object.defineProperty(element, "scrollWidth", {
    get: () =>
      [...element.querySelectorAll<HTMLElement>("[data-cell]")]
        .filter((cell) => !cell.hasAttribute("data-dropped"))
        .reduce((sum, cell) => sum + Number(cell.dataset.size), title),
  });
  return element;
}

const dropped = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>("[data-dropped]")].map((cell) => cell.dataset.cell);

describe("fitting a row's line", () => {
  it("hides nothing while the line fits", () => {
    const element = line(200, { state: 60, context: 40, speed: 50 });
    expect(fitLine(element)).toEqual([]);
    expect(dropped(element)).toEqual([]);
  });

  it("hides the least telling cells first, only as many as it takes", () => {
    const element = line(150, { state: 60, context: 40, speed: 30, runtime: 30, model: 30 });
    expect(fitLine(element)).toEqual(["speed", "runtime", "model"]);
    expect(dropped(element)).toEqual(["speed", "runtime", "model"]);
  });

  it("never hides the title or the state", () => {
    const element = line(50, { state: 60, context: 40, program: 20 });
    fitLine(element);
    expect(dropped(element)).toEqual(["context", "program"]);
    expect(FIT_DROP_ORDER).not.toContain("state");
    expect(FIT_DROP_ORDER).not.toContain("title");
  });

  it("gives every cell back once the line is wide enough again", () => {
    let width = 120;
    const element = line(() => width, { state: 60, context: 40, rate: 30 });
    expect(fitLine(element)).toEqual(["rate", "context"]);
    width = 300;
    expect(fitLine(element)).toEqual([]);
    expect(dropped(element)).toEqual([]);
  });

  it("leaves the cells of a nested line to that line", () => {
    const outer = line(10, { state: 60 });
    const inner = document.createElement("span");
    inner.className = "row-line";
    const cell = document.createElement("span");
    cell.dataset.cell = "speed";
    cell.dataset.size = "0";
    inner.append(cell);
    outer.append(inner);
    fitLine(outer);
    expect(cell.hasAttribute("data-dropped")).toBe(false);
  });
});
