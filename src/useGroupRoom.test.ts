// @vitest-environment happy-dom

// The height Recently opened may grow to: the head and both of its lists, the work states and the
// single sessions.

import { describe, expect, it, vi } from "vitest";

import { measureContentHeight } from "./useGroupRoom";

/** An element of a fixed height; happy-dom lays nothing out. */
function box(height: number): HTMLElement {
  const element = document.createElement("div");
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, height));
  return element;
}

describe("the height a group needs", () => {
  it("counts every list in the group, not only the first", () => {
    const section = box(130);
    const body = box(100);
    body.style.paddingBottom = "6px";
    const states = box(80);
    states.style.marginBottom = "4px";
    body.append(states, box(120));
    section.append(body);
    document.body.append(section);
    // Head 30, padding 6, work states 80 + 4, sessions 120.
    expect(measureContentHeight(section, body)).toBe(240);
    section.remove();
  });
});
