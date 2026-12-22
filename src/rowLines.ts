// Lines per session row: the person designs one row layout for each line count (four, three, two
// and one line, each in the row builder) and picks the count the sidebar shows, in the editor, in
// the group menu or under View > Lines per session. Switching keeps every layout; only the shown
// one changes.
// Settings of earlier versions held one layout and, while "One line" was on, the layout from
// before it: each goes to the count of the lines it uses, so the sidebar looks as it did. Pure.

import type { MessageKey } from "./i18n";
import {
  isRowLineCount,
  MAX_ROW_LINES,
  neededLines,
  parseRowLayout,
  standardLayout,
  withLineCount,
  type RowLayout,
  type RowLineCount,
} from "./rowLayout";

/** One layout per line count, each with exactly that many lines. */
export type RowLayouts = Readonly<Record<RowLineCount, RowLayout>>;

export interface RowLinesState {
  rowLayouts: RowLayouts;
  /** The line count the sidebar shows. */
  rowLines: RowLineCount;
}

export const DEFAULT_ROW_LAYOUTS: RowLayouts = {
  4: standardLayout(4),
  3: standardLayout(3),
  2: standardLayout(2),
  1: standardLayout(1),
};

/** The long-standing row of four lines. */
export const DEFAULT_ROW_LINES: RowLineCount = MAX_ROW_LINES;

/** "4 lines", "3 lines", ... in the editor's switch and in both menus. */
export const ROW_LINE_NAMES: Readonly<Record<RowLineCount, MessageKey>> = {
  4: "rowLines.four",
  3: "rowLines.three",
  2: "rowLines.two",
  1: "rowLines.one",
};

/** The layout the sidebar shows. */
export function activeRowLayout(state: RowLinesState): RowLayout {
  return state.rowLayouts[state.rowLines];
}

/** Shows the layout of `count` lines; every layout stays as it is. */
export function setRowLines(state: RowLinesState, count: RowLineCount): RowLinesState {
  return state.rowLines === count ? state : { ...state, rowLines: count };
}

/** Stores the layout of `count` lines, brought to exactly that many lines. */
export function setRowLayout(
  state: RowLinesState,
  count: RowLineCount,
  layout: RowLayout,
): RowLinesState {
  return { ...state, rowLayouts: { ...state.rowLayouts, [count]: withLineCount(layout, count) } };
}

/** The stored values `parseRowLines` reads, `undefined` where nothing is stored. */
export interface StoredRowLines {
  rowLayouts: unknown;
  rowLines: unknown;
  /** The one layout of earlier versions. */
  rowLayout: unknown;
  /** The layout from before "One line" of earlier versions; `null` while it was off. */
  rowLayoutBefore: unknown;
  /** The row style of versions before the row builder. */
  rowStyle: unknown;
}

function field(value: object, key: string): unknown {
  return key in value ? Reflect.get(value, key) : undefined;
}

/**
 * The layouts and the shown count, checked strictly: each layout through `parseRowLayout` for its
 * count (a missing or broken one is that count's standard row), an unknown count shows four lines.
 * Without stored layouts (an earlier version), the one layout goes to the count of the lines it
 * uses and is shown, the layout from before "One line" to its own count unless that is taken;
 * every other count gets its standard row.
 */
export function parseRowLines(stored: StoredRowLines): RowLinesState {
  const { rowLayouts } = stored;
  if (typeof rowLayouts === "object" && rowLayouts !== null && !Array.isArray(rowLayouts)) {
    const layoutFor = (count: RowLineCount) =>
      parseRowLayout(field(rowLayouts, String(count)), undefined, count);
    return {
      rowLayouts: { 4: layoutFor(4), 3: layoutFor(3), 2: layoutFor(2), 1: layoutFor(1) },
      rowLines: isRowLineCount(stored.rowLines) ? stored.rowLines : DEFAULT_ROW_LINES,
    };
  }
  const shown = parseRowLayout(stored.rowLayout, stored.rowStyle);
  const count = neededLines(shown);
  let state = setRowLayout({ rowLayouts: DEFAULT_ROW_LAYOUTS, rowLines: count }, count, shown);
  const { rowLayoutBefore } = stored;
  if (typeof rowLayoutBefore === "object" && rowLayoutBefore !== null) {
    const before = parseRowLayout(rowLayoutBefore);
    const beforeCount = neededLines(before);
    if (beforeCount !== count) state = setRowLayout(state, beforeCount, before);
  }
  return state;
}
