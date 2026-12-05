import { describe, expect, it } from "vitest";

import {
  DEFAULT_ROW_LAYOUT,
  hideElement,
  planRow,
  presetLayout,
  standardLayout,
  type RowLayout,
} from "./rowLayout";
import {
  activeRowLayout,
  DEFAULT_ROW_LAYOUTS,
  DEFAULT_ROW_LINES,
  parseRowLines,
  setRowLayout,
  setRowLines,
  type StoredRowLines,
} from "./rowLines";

const NOTHING: StoredRowLines = {
  rowLayouts: undefined,
  rowLines: undefined,
  rowLayout: undefined,
  rowLayoutBefore: undefined,
  rowStyle: undefined,
};

/** Stored as JSON and read back, as localStorage does. */
function stored(values: Partial<StoredRowLines>): StoredRowLines {
  const raw: unknown = JSON.parse(JSON.stringify(values));
  const get = (key: keyof StoredRowLines): unknown =>
    typeof raw === "object" && raw !== null && key in raw ? Reflect.get(raw, key) : NOTHING[key];
  return {
    rowLayouts: get("rowLayouts"),
    rowLines: get("rowLines"),
    rowLayout: get("rowLayout"),
    rowLayoutBefore: get("rowLayoutBefore"),
    rowStyle: get("rowStyle"),
  };
}

/** What the sidebar draws of a layout: its plan, its forms and looks, but no empty lines. */
function drawn(layout: RowLayout) {
  return { ...planRow(layout), layout: { ...layout, lines: [] } };
}

/** The one-line layout "One line" of earlier versions stored: four lines, three of them empty. */
const OLD_ONE_LINE: RowLayout = { ...presetLayout("accordion"), density: "compact" };

describe("lines per session row", () => {
  it("starts with the standard row of each count and shows four lines", () => {
    expect(parseRowLines(NOTHING)).toEqual({
      rowLayouts: DEFAULT_ROW_LAYOUTS,
      rowLines: DEFAULT_ROW_LINES,
    });
    expect(DEFAULT_ROW_LINES).toBe(4);
    expect(activeRowLayout(parseRowLines(NOTHING))).toBe(DEFAULT_ROW_LAYOUT);
  });

  it("switches the shown count and keeps every layout", () => {
    const own = hideElement(standardLayout(3), "tokens");
    const state = setRowLayout({ rowLayouts: DEFAULT_ROW_LAYOUTS, rowLines: 4 }, 3, own);
    expect(activeRowLayout(state)).toBe(DEFAULT_ROW_LAYOUT);
    const three = setRowLines(state, 3);
    expect(activeRowLayout(three)).toEqual(own);
    expect(setRowLines(setRowLines(three, 1), 3)).toEqual(three);
    expect(setRowLines(three, 3)).toBe(three);
  });

  it("stores each layout with exactly its count of lines", () => {
    const state = setRowLayout(
      { rowLayouts: DEFAULT_ROW_LAYOUTS, rowLines: 2 },
      2,
      DEFAULT_ROW_LAYOUT,
    );
    expect(state.rowLayouts[2].lines).toHaveLength(2);
    expect(state.rowLayouts[4]).toBe(DEFAULT_ROW_LAYOUT);
  });

  it("reads the stored layouts and count back unchanged", () => {
    const state = setRowLines(
      setRowLayout({ rowLayouts: DEFAULT_ROW_LAYOUTS, rowLines: 4 }, 2, presetLayout("columns", 2)),
      2,
    );
    expect(parseRowLines(stored(state))).toEqual(state);
  });

  it("falls back to the standard row of a count whose layout is broken, and to four lines", () => {
    const read = parseRowLines(
      stored({
        rowLayouts: { 4: "grid", 2: [], 1: { lines: [{ left: ["title"] }] } },
        rowLines: 7,
      }),
    );
    expect(read.rowLines).toBe(4);
    expect(read.rowLayouts[4]).toBe(standardLayout(4));
    expect(read.rowLayouts[3]).toBe(standardLayout(3));
    expect(read.rowLayouts[2]).toBe(standardLayout(2));
    expect(read.rowLayouts[1].lines).toHaveLength(1);
    // Stored layouts that are no object at all: the defaults, also over an old layout.
    for (const rowLayouts of [null, "x", [], 3]) {
      expect(parseRowLines(stored({ rowLayouts, rowLayout: null }))).toEqual(
        parseRowLines(NOTHING),
      );
    }
  });

  describe("taking over the settings of an earlier version", () => {
    it("puts the one layout at the count of its lines and shows it, looking the same", () => {
      for (const [old, count] of [
        [DEFAULT_ROW_LAYOUT, 4],
        [presetLayout("ring"), 3],
        [presetLayout("compact"), 2],
        [OLD_ONE_LINE, 1],
      ] as const) {
        const read = parseRowLines(stored({ rowLayout: old }));
        expect(read.rowLines).toBe(count);
        expect(activeRowLayout(read).lines).toHaveLength(count);
        expect(drawn(activeRowLayout(read))).toEqual(drawn(old));
        // The other counts start with their standard row.
        for (const other of [4, 3, 2, 1] as const) {
          if (other !== count) expect(read.rowLayouts[other]).toBe(standardLayout(other));
        }
      }
    });

    it("counts only the lines a layout uses, wherever the empty ones are", () => {
      const gapped = { ...DEFAULT_ROW_LAYOUT, lines: [...DEFAULT_ROW_LAYOUT.lines] };
      gapped.lines[2] = { left: [], right: [] };
      const read = parseRowLines(stored({ rowLayout: gapped }));
      expect(read.rowLines).toBe(3);
      expect(planRow(activeRowLayout(read)).lines).toEqual(planRow(gapped).lines);
    });

    it("keeps the layout from before One line at its own count", () => {
      const before = presetLayout("tiles");
      const read = parseRowLines(stored({ rowLayout: OLD_ONE_LINE, rowLayoutBefore: before }));
      expect(read.rowLines).toBe(1);
      expect(drawn(read.rowLayouts[1])).toEqual(drawn(OLD_ONE_LINE));
      expect(read.rowLayouts[4]).toEqual(before);
      const ring = parseRowLines(
        stored({ rowLayout: OLD_ONE_LINE, rowLayoutBefore: presetLayout("ring") }),
      );
      expect(drawn(ring.rowLayouts[3])).toEqual(drawn(presetLayout("ring")));
      expect(ring.rowLayouts[4]).toBe(standardLayout(4));
    });

    it("lets the shown layout win when both need the same count, and ignores a broken one", () => {
      const shown = hideElement(DEFAULT_ROW_LAYOUT, "tokens");
      const read = parseRowLines(stored({ rowLayout: shown, rowLayoutBefore: DEFAULT_ROW_LAYOUT }));
      expect(read.rowLayouts[4]).toEqual(shown);
      for (const rowLayoutBefore of [null, "x", 3]) {
        expect(parseRowLines(stored({ rowLayout: OLD_ONE_LINE, rowLayoutBefore }))).toEqual(
          parseRowLines(stored({ rowLayout: OLD_ONE_LINE })),
        );
      }
    });

    it("turns a row style from before the row builder into its layout", () => {
      const read = parseRowLines(stored({ rowStyle: "card" }));
      expect(read.rowLines).toBe(3);
      expect(drawn(activeRowLayout(read))).toEqual(drawn(presetLayout("card")));
    });
  });
});
