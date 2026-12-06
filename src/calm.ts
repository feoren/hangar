// Calm mode (ADR 0042): one switch that leaves the terminal and the session list with its status
// and takes the rest away: numbers (context, tokens, cost, load, speed, run time), the system
// bar, the bar above the terminal, animations, figures and the minimap. Nothing is turned off in
// the settings; the mode only decides what shows, so leaving it brings everything back as it was.
// Pure parts here; App.tsx sets `data-calm` on the root and tells the store below.

import { useSyncExternalStore } from "react";

import type { RowElement, RowLayout } from "./rowLayout";

let calm = false;
const listeners = new Set<() => void>();

/** App.tsx: the setting changed. The store lets deep components (the figures) follow it. */
export function setCalm(on: boolean): void {
  if (on === calm) return;
  calm = on;
  for (const listener of listeners) listener();
}

/** Whether calm mode is on, for the components that draw figures and the row. */
export function useCalm(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => calm,
    () => false,
  );
}

/**
 * What a row keeps in calm mode: the title with its marker, the state in its form, the program
 * and the signs (problems first of all). Folder, branch, numbers, test light and recap go.
 */
export const CALM_ROW_ELEMENTS: readonly RowElement[] = ["title", "state", "program", "signs"];

/**
 * The row layout in calm mode: the person's layout without the elements calm mode leaves out.
 * Lines and forms stay as they are, so a row keeps its look and only loses what it counts; a
 * line left empty takes no room (rowLayout.ts planRow).
 */
export function calmRowLayout(layout: RowLayout): RowLayout {
  const keep = (elements: readonly RowElement[]) =>
    elements.filter((element) => CALM_ROW_ELEMENTS.includes(element));
  return {
    ...layout,
    lines: layout.lines.map((line) => ({ left: keep(line.left), right: keep(line.right) })),
  };
}
