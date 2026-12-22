// Keyboard control of menus following the WAI-ARIA menu pattern (app menu, terminal context menu,
// program picker of the collapsed sidebar). Pure logic: key and entries yield a command that the
// component carries out.

/** Entry as seen by navigation; `null` is a separator. */
export type NavEntry = { label: string; enabled: boolean; submenu: boolean } | null;

export type MenuCommand =
  | { kind: "focus"; index: number }
  /** Enter or Space on an action. */
  | { kind: "activate" }
  /** Open the submenu and focus its first entry. */
  | { kind: "openSubmenu" }
  /** Close the submenu, focus back on the entry that opened it. */
  | { kind: "closeSubmenu" }
  /** Close the whole menu (Escape at the top level, Tab). */
  | { kind: "closeAll" }
  | { kind: "none" };

function usable(entry: NavEntry | undefined): boolean {
  return entry !== null && entry !== undefined && entry.enabled;
}

/** Next operable entry in direction `step`; past the end it wraps around. */
export function stepIndex(entries: readonly NavEntry[], current: number, step: 1 | -1): number {
  const count = entries.length;
  if (count === 0) return -1;
  let index = current < 0 ? (step === 1 ? -1 : count) : current;
  for (let tries = 0; tries < count; tries += 1) {
    index = (((index + step) % count) + count) % count;
    if (usable(entries[index])) return index;
  }
  return current < count && usable(entries[current]) ? current : -1;
}

export function firstIndex(entries: readonly NavEntry[]): number {
  return stepIndex(entries, -1, 1);
}

export function lastIndex(entries: readonly NavEntry[]): number {
  return stepIndex(entries, -1, -1);
}

/** Next entry after `current` whose name starts with `char` (case insensitive), otherwise -1. */
export function typeaheadIndex(
  entries: readonly NavEntry[],
  current: number,
  char: string,
): number {
  const wanted = char.toLocaleLowerCase();
  const count = entries.length;
  for (let offset = 1; offset <= count; offset += 1) {
    const index = (((current + offset) % count) + count) % count;
    const entry = entries[index];
    if (usable(entry) && entry?.label.trim().toLocaleLowerCase().startsWith(wanted) === true) {
      return index;
    }
  }
  return -1;
}

/** A single printable character without Ctrl, Alt or Meta (first letter). */
function printable(key: string): boolean {
  return Array.from(key).length === 1 && key.trim() !== "";
}

export interface KeyInput {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

/**
 * Command for a key. `nested`: the menu is a submenu (Left arrow and Escape then close only
 * this one).
 */
export function menuCommand(
  input: KeyInput,
  entries: readonly NavEntry[],
  current: number,
  nested: boolean,
): MenuCommand {
  const entry = entries[current];
  const focus = (index: number): MenuCommand =>
    index < 0 ? { kind: "none" } : { kind: "focus", index };
  switch (input.key) {
    case "ArrowDown":
      return focus(stepIndex(entries, current, 1));
    case "ArrowUp":
      return focus(stepIndex(entries, current, -1));
    case "Home":
    case "PageUp":
      return focus(firstIndex(entries));
    case "End":
    case "PageDown":
      return focus(lastIndex(entries));
    case "ArrowRight":
      return usable(entry) && entry?.submenu === true ? { kind: "openSubmenu" } : { kind: "none" };
    case "ArrowLeft":
      return nested ? { kind: "closeSubmenu" } : { kind: "none" };
    case "Escape":
      return nested ? { kind: "closeSubmenu" } : { kind: "closeAll" };
    case "Tab":
      return { kind: "closeAll" };
    case "Enter":
    case " ":
      if (!usable(entry)) return { kind: "none" };
      return entry?.submenu === true ? { kind: "openSubmenu" } : { kind: "activate" };
    default:
      if (input.ctrlKey === true || input.altKey === true || input.metaKey === true) {
        return { kind: "none" };
      }
      return printable(input.key)
        ? focus(typeaheadIndex(entries, current, input.key))
        : { kind: "none" };
  }
}

/**
 * Submenu open when a menu appears: none. Opening the menu is not a request for a submenu; only
 * a click, Right arrow, Enter or Space, or a pointer moved onto an entry opens one.
 */
export const INITIAL_SUBMENU: number | null = null;

/**
 * Submenu after the keyboard moved focus to `index`: one already open there stays, any other
 * closes. Arrow keys never open a submenu by themselves.
 */
export function submenuAfterFocus(openIndex: number | null, index: number): number | null {
  return openIndex === index ? index : null;
}

export interface PointerPoint {
  x: number;
  y: number;
}

/**
 * Whether the pointer really moved since the last event (`last`; `null`: none seen yet in this
 * menu). A pointer resting where the menu appeared, or a move the browser sends after layout
 * without any movement, is no hover.
 */
export function pointerMoved(last: PointerPoint | null, next: PointerPoint): boolean {
  return last !== null && (last.x !== next.x || last.y !== next.y);
}

/** Move a menu at a point so that it lies entirely within the window (distance `margin`). */
export function fitInViewport(
  point: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { x: number; y: number } {
  const maxX = Math.max(margin, viewport.width - size.width - margin);
  const maxY = Math.max(margin, viewport.height - size.height - margin);
  return {
    x: Math.min(Math.max(point.x, margin), maxX),
    y: Math.min(Math.max(point.y, margin), maxY),
  };
}

/** Gap between a menu level and its submenu; the submenu's padding and border above its first row. */
const SUBMENU_GAP = 2;
const SUBMENU_INSET = 5;

/**
 * Where a submenu goes: right of its menu level and level with its row; left of the level when it
 * does not fit on the right, over the level when neither side has room. Always inside the window.
 * With the row's `bottom` it then goes below the row, or above it, so that it does not appear under
 * a pointer resting on the row, where the next click would hit one of its entries.
 */
export function submenuPlace(
  beside: { left: number; right: number; top: number; bottom?: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): PointerPoint {
  const right = beside.right + SUBMENU_GAP;
  const left = beside.left - SUBMENU_GAP - size.width;
  const fitsRight = right + size.width + margin <= viewport.width;
  const fitsLeft = left >= margin;
  const x = fitsRight || !fitsLeft ? right : left;
  let y = beside.top - SUBMENU_INSET;
  if (!fitsRight && !fitsLeft && beside.bottom !== undefined) {
    const below = beside.bottom + SUBMENU_GAP;
    const above = beside.top - SUBMENU_GAP - size.height;
    if (below + size.height + margin <= viewport.height) y = below;
    else if (above >= margin) y = above;
  }
  return fitInViewport({ x, y }, size, viewport, margin);
}

/**
 * What a key does to the buttons at the end of a menu row (a folder's star and color,
 * "+ Worktree"): focus the button at `at` (-1: the row itself) or run it.
 */
export type SecondaryCommand = { kind: "focus"; at: number } | { kind: "run"; at: number } | null;

/**
 * `count` buttons follow the row, `at` is the focused one (-1: the row). Right arrow moves on to
 * the next button, Left back towards the row; Enter or Space runs the focused button, Shift+Enter
 * runs the first one straight from the row. Everything else is the row's normal navigation.
 */
export function secondaryCommand(
  input: KeyInput & { shiftKey?: boolean },
  count: number,
  at: number,
): SecondaryCommand {
  if (count <= 0) return null;
  if (at >= 0) {
    if (input.key === "ArrowLeft") return { kind: "focus", at: at - 1 };
    if (input.key === "ArrowRight") return { kind: "focus", at: Math.min(at + 1, count - 1) };
    if (input.key === "Enter" || input.key === " ") return { kind: "run", at };
    return null;
  }
  if (input.key === "ArrowRight") return { kind: "focus", at: 0 };
  if (input.key === "Enter" && input.shiftKey === true) return { kind: "run", at: 0 };
  return null;
}

/** A row that can be dragged to another place: its key and vertical middle on screen. */
export interface ReorderRow {
  key: string;
  mid: number;
}

/**
 * Where a row dragged to `y` lands among the other draggable rows (`rows` in screen order):
 * before the first row whose middle lies below the pointer, otherwise after the last one.
 * `null` when it would land where it is.
 */
export function reorderDrop(
  rows: readonly ReorderRow[],
  draggedKey: string,
  y: number,
): { key: string; after: boolean } | null {
  const from = rows.findIndex((row) => row.key === draggedKey);
  if (from < 0) return null;
  const below = rows.findIndex((row) => row.key !== draggedKey && row.mid > y);
  if (below >= 0) {
    // Right before the row that follows it: no move.
    if (below === from + 1) return null;
    const target = rows[below];
    return target === undefined ? null : { key: target.key, after: false };
  }
  const others = rows.filter((row) => row.key !== draggedKey);
  const last = others[others.length - 1];
  if (last === undefined || from === rows.length - 1) return null;
  return { key: last.key, after: true };
}

/**
 * Whether a pointer that moved from `from` to `to` is heading for a flyout whose near edge runs
 * from (`edge.x`, `edge.top`) to (`edge.x`, `edge.bottom`): `to` lies in the triangle between
 * `from` and that edge. On the way from a row to its flyout the pointer may cross other rows;
 * while it heads for the flyout, they wait instead of taking over at once.
 */
export function headingFor(
  from: PointerPoint,
  to: PointerPoint,
  edge: { x: number; top: number; bottom: number },
): boolean {
  // Moving away from the edge, or not at all, is no approach.
  if (Math.sign(edge.x - from.x) !== Math.sign(to.x - from.x) || to.x === from.x) return false;
  const cross = (a: PointerPoint, b: PointerPoint, c: PointerPoint) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const top = { x: edge.x, y: edge.top };
  const bottom = { x: edge.x, y: edge.bottom };
  const d1 = cross(from, top, to);
  const d2 = cross(top, bottom, to);
  const d3 = cross(bottom, from, to);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}
