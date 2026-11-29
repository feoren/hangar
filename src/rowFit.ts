// A session row's line keeps everything inside the row, whatever the layout puts on it
// (rowLayout.ts). The title, the folder and the branch give way first through their flex rules
// (styles.css, "First line"); once they are at their minimum and the line is still wider than the
// row, whole elements step back one by one, the least telling first, until the line fits. The
// title and the state always stay. A line that is wide again gets everything back.
//
// CSS alone cannot do this for any layout: container queries need fixed widths, and those differ
// with every element a person puts on the line.

import { useLayoutEffect, useRef, type RefObject } from "react";

import type { RowElement } from "./rowLayout";

/** What a line may hold besides its row elements: the tree flow's output rate. */
export type RowCell = RowElement | "rate";

/**
 * The order in which elements step back from a line that does not fit. The rates go first (the
 * peek and the tooltip still say them), the context and the program last; the title and the
 * state never.
 */
export const FIT_DROP_ORDER: readonly RowCell[] = [
  "rate",
  "speed",
  "cost",
  "tokens",
  "runtime",
  "recap",
  "branch",
  "folder",
  "model",
  "tests",
  "load",
  "context",
  "signs",
  "program",
];

/** The attribute that hides a cell (styles.css, "Row cells"); React never sets it. */
const DROPPED = "data-dropped";

/** A line is too wide once its content runs half a pixel or more past its box. */
function overflows(line: HTMLElement): boolean {
  return line.scrollWidth > line.clientWidth + 0.5;
}

/**
 * Shows every cell of `line` again, then hides cells in `FIT_DROP_ORDER` until the line fits.
 * Returns the cells it hid. Reads the layout once per hidden cell, so a line that fits costs one
 * read.
 */
export function fitLine(line: HTMLElement): RowCell[] {
  const cells = [...line.querySelectorAll<HTMLElement>(`[data-cell]`)].filter(
    (cell) => cell.closest(".row-line") === line,
  );
  for (const cell of cells) cell.removeAttribute(DROPPED);
  const dropped: RowCell[] = [];
  if (!overflows(line)) return dropped;
  for (const id of FIT_DROP_ORDER) {
    const matching = cells.filter((cell) => cell.dataset.cell === id);
    if (matching.length === 0) continue;
    for (const cell of matching) cell.setAttribute(DROPPED, "");
    dropped.push(id);
    if (!overflows(line)) break;
  }
  return dropped;
}

/**
 * Fits the line after every render (its values change width) and whenever its own width changes
 * (the sidebar is dragged). Runs before paint, so a cell never flashes in and out. `shown`: the
 * line is drawn at all (a line with nothing to show is gone).
 */
export function useFitLine(shown: boolean): RefObject<HTMLSpanElement | null> {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current !== null) fitLine(ref.current);
  });
  useLayoutEffect(() => {
    const line = ref.current;
    if (line === null || typeof ResizeObserver === "undefined") return;
    let width = -1;
    const observer = new ResizeObserver((entries) => {
      const next = entries[entries.length - 1]?.contentRect.width ?? -1;
      if (next === width) return;
      width = next;
      fitLine(line);
    });
    observer.observe(line);
    return () => {
      observer.disconnect();
    };
  }, [shown]);
  return ref;
}
