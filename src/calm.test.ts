import { describe, expect, it } from "vitest";

import { calmRowLayout, CALM_ROW_ELEMENTS } from "./calm";
import {
  DEFAULT_ROW_LAYOUT,
  planRow,
  ROW_ELEMENTS,
  standardLayout,
  type RowElement,
} from "./rowLayout";

function shown(layout: ReturnType<typeof calmRowLayout>) {
  return layout.lines.flatMap((line) => [...line.left, ...line.right]);
}

describe("calmRowLayout", () => {
  it("keeps only title, state, program and signs from the standard row", () => {
    const calm = calmRowLayout(DEFAULT_ROW_LAYOUT);
    for (const element of shown(calm)) expect(CALM_ROW_ELEMENTS).toContain(element);
    expect(shown(calm)).toEqual(
      expect.arrayContaining(
        shown(DEFAULT_ROW_LAYOUT).filter((element) => CALM_ROW_ELEMENTS.includes(element)),
      ),
    );
  });

  it("leaves out every number and fact of the row", () => {
    const left = new Set(shown(calmRowLayout(DEFAULT_ROW_LAYOUT)));
    const numbers: RowElement[] = [
      "context",
      "tokens",
      "cost",
      "speed",
      "load",
      "runtime",
      "recap",
    ];
    for (const element of numbers) {
      expect(ROW_ELEMENTS).toContain(element);
      expect(left.has(element)).toBe(false);
    }
  });

  it("keeps the forms and the frame, and works for every line count", () => {
    for (const count of [1, 2, 3, 4] as const) {
      const base = standardLayout(count);
      const calm = calmRowLayout(base);
      expect(calm.forms).toEqual(base.forms);
      expect(calm.frame).toBe(base.frame);
      expect(calm.lines).toHaveLength(base.lines.length);
    }
  });

  it("lets planRow drop the lines that became empty", () => {
    const standard = planRow(DEFAULT_ROW_LAYOUT);
    const calm = planRow(calmRowLayout(DEFAULT_ROW_LAYOUT));
    expect(calm.lines.length).toBeLessThan(standard.lines.length);
    expect(calm.lines.length).toBeGreaterThan(0);
  });
});
