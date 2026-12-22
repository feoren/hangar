import { describe, expect, it } from "vitest";

import {
  firstIndex,
  fitInViewport,
  headingFor,
  INITIAL_SUBMENU,
  lastIndex,
  menuCommand,
  pointerMoved,
  reorderDrop,
  secondaryCommand,
  stepIndex,
  submenuAfterFocus,
  submenuPlace,
  typeaheadIndex,
  type NavEntry,
} from "./menuNav";

const action = (label: string, enabled = true): NavEntry => ({ label, enabled, submenu: false });
const sub = (label: string, enabled = true): NavEntry => ({ label, enabled, submenu: true });

// Copy, (separator), Paste (disabled), Select all, File ›
const ENTRIES: NavEntry[] = [
  action("Copy"),
  null,
  action("Paste", false),
  action("Select all"),
  sub("File"),
];

describe("stepIndex", () => {
  it("skips separators and disabled entries", () => {
    expect(stepIndex(ENTRIES, 0, 1)).toBe(3);
    expect(stepIndex(ENTRIES, 3, -1)).toBe(0);
  });

  it("wraps around at the ends", () => {
    expect(stepIndex(ENTRIES, 4, 1)).toBe(0);
    expect(stepIndex(ENTRIES, 0, -1)).toBe(4);
  });

  it("finds the first or last entry without a current one", () => {
    expect(firstIndex(ENTRIES)).toBe(0);
    expect(lastIndex(ENTRIES)).toBe(4);
    expect(firstIndex([null, action("A", false)])).toBe(-1);
    expect(firstIndex([])).toBe(-1);
  });
});

describe("typeaheadIndex", () => {
  it("jumps to the next entry with the first letter", () => {
    expect(typeaheadIndex(ENTRIES, 0, "s")).toBe(3);
    expect(typeaheadIndex(ENTRIES, 3, "C")).toBe(0);
    expect(typeaheadIndex(ENTRIES, 0, "f")).toBe(4);
  });

  it("skips disabled entries and returns -1 without a match", () => {
    expect(typeaheadIndex(ENTRIES, 0, "p")).toBe(-1);
    expect(typeaheadIndex(ENTRIES, 0, "x")).toBe(-1);
  });

  it("cycles through entries with the same first letter", () => {
    const entries = [action("Font larger"), action("Font smaller"), action("Fullscreen")];
    expect(typeaheadIndex(entries, 0, "f")).toBe(1);
    expect(typeaheadIndex(entries, 1, "f")).toBe(2);
    expect(typeaheadIndex(entries, 2, "f")).toBe(0);
  });
});

describe("menuCommand", () => {
  const key = (k: string, mods: { ctrlKey?: boolean } = {}) => ({ key: k, ...mods });

  it("arrows, Home and End move the focus", () => {
    expect(menuCommand(key("ArrowDown"), ENTRIES, 0, false)).toEqual({ kind: "focus", index: 3 });
    expect(menuCommand(key("ArrowUp"), ENTRIES, 0, false)).toEqual({ kind: "focus", index: 4 });
    expect(menuCommand(key("Home"), ENTRIES, 4, false)).toEqual({ kind: "focus", index: 0 });
    expect(menuCommand(key("End"), ENTRIES, 0, false)).toEqual({ kind: "focus", index: 4 });
  });

  it("right only opens a submenu, left only closes a submenu", () => {
    expect(menuCommand(key("ArrowRight"), ENTRIES, 4, false)).toEqual({ kind: "openSubmenu" });
    expect(menuCommand(key("ArrowRight"), ENTRIES, 0, false)).toEqual({ kind: "none" });
    expect(menuCommand(key("ArrowLeft"), ENTRIES, 0, true)).toEqual({ kind: "closeSubmenu" });
    expect(menuCommand(key("ArrowLeft"), ENTRIES, 0, false)).toEqual({ kind: "none" });
  });

  it("Enter and Space activate or open", () => {
    expect(menuCommand(key("Enter"), ENTRIES, 0, false)).toEqual({ kind: "activate" });
    expect(menuCommand(key(" "), ENTRIES, 3, true)).toEqual({ kind: "activate" });
    expect(menuCommand(key("Enter"), ENTRIES, 4, false)).toEqual({ kind: "openSubmenu" });
    expect(menuCommand(key("Enter"), ENTRIES, 2, false)).toEqual({ kind: "none" });
  });

  it("Escape closes one level, Tab the whole menu", () => {
    expect(menuCommand(key("Escape"), ENTRIES, 0, true)).toEqual({ kind: "closeSubmenu" });
    expect(menuCommand(key("Escape"), ENTRIES, 0, false)).toEqual({ kind: "closeAll" });
    expect(menuCommand(key("Tab"), ENTRIES, 0, true)).toEqual({ kind: "closeAll" });
  });

  it("a first letter jumps, but not with Ctrl", () => {
    expect(menuCommand(key("s"), ENTRIES, 0, false)).toEqual({ kind: "focus", index: 3 });
    expect(menuCommand(key("s", { ctrlKey: true }), ENTRIES, 0, false)).toEqual({ kind: "none" });
    expect(menuCommand(key("F2"), ENTRIES, 0, false)).toEqual({ kind: "none" });
  });
});

describe("fitInViewport", () => {
  const viewport = { width: 800, height: 600 };
  const size = { width: 200, height: 150 };

  it("keeps menus that fit at the pointer", () => {
    expect(fitInViewport({ x: 100, y: 120 }, size, viewport)).toEqual({ x: 100, y: 120 });
  });

  it("pushes menus at the edge into the window", () => {
    expect(fitInViewport({ x: 750, y: 580 }, size, viewport)).toEqual({ x: 592, y: 442 });
    expect(fitInViewport({ x: -5, y: 2 }, size, viewport)).toEqual({ x: 8, y: 8 });
  });

  it("keeps the top left margin in windows that are too small", () => {
    expect(fitInViewport({ x: 50, y: 50 }, { width: 900, height: 700 }, viewport)).toEqual({
      x: 8,
      y: 8,
    });
  });
});

describe("secondaryCommand", () => {
  it("moves between a row and its second button", () => {
    expect(secondaryCommand({ key: "ArrowRight" }, 1, -1)).toEqual({ kind: "focus", at: 0 });
    expect(secondaryCommand({ key: "ArrowLeft" }, 1, 0)).toEqual({ kind: "focus", at: -1 });
    expect(secondaryCommand({ key: "Enter" }, 1, 0)).toEqual({ kind: "run", at: 0 });
    expect(secondaryCommand({ key: " " }, 1, 0)).toEqual({ kind: "run", at: 0 });
  });

  it("walks along several buttons and stops at the last", () => {
    expect(secondaryCommand({ key: "ArrowRight" }, 2, 0)).toEqual({ kind: "focus", at: 1 });
    expect(secondaryCommand({ key: "ArrowRight" }, 2, 1)).toEqual({ kind: "focus", at: 1 });
    expect(secondaryCommand({ key: "ArrowLeft" }, 2, 1)).toEqual({ kind: "focus", at: 0 });
    expect(secondaryCommand({ key: "Enter" }, 2, 1)).toEqual({ kind: "run", at: 1 });
  });

  it("runs the first one from the row with Shift+Enter only", () => {
    expect(secondaryCommand({ key: "Enter", shiftKey: true }, 2, -1)).toEqual({
      kind: "run",
      at: 0,
    });
    expect(secondaryCommand({ key: "Enter" }, 1, -1)).toBeNull();
  });

  it("leaves rows without a second button alone", () => {
    expect(secondaryCommand({ key: "ArrowRight" }, 0, -1)).toBeNull();
    expect(secondaryCommand({ key: "ArrowDown" }, 1, 0)).toBeNull();
  });
});

describe("reorderDrop", () => {
  // Rows 20 px apart: a, b, c, d.
  const rows = [
    { key: "a", mid: 10 },
    { key: "b", mid: 30 },
    { key: "c", mid: 50 },
    { key: "d", mid: 70 },
  ];

  it("lands before the first row below the pointer, or after the last", () => {
    expect(reorderDrop(rows, "a", 55)).toEqual({ key: "d", after: false });
    expect(reorderDrop(rows, "d", 0)).toEqual({ key: "a", after: false });
    expect(reorderDrop(rows, "a", 200)).toEqual({ key: "d", after: true });
    expect(reorderDrop(rows, "c", 25)).toEqual({ key: "b", after: false });
  });

  it("is null where the row already is or for an unknown row", () => {
    expect(reorderDrop(rows, "b", 25)).toBeNull();
    expect(reorderDrop(rows, "b", 45)).toBeNull();
    expect(reorderDrop(rows, "d", 200)).toBeNull();
    expect(reorderDrop(rows, "x", 25)).toBeNull();
    expect(reorderDrop([{ key: "a", mid: 10 }], "a", 50)).toBeNull();
  });
});

describe("submenuPlace", () => {
  const viewport = { width: 720, height: 420 };
  const size = { width: 200, height: 150 };

  it("goes right of the level, its first row level with the entry", () => {
    expect(submenuPlace({ left: 10, right: 160, top: 100 }, size, viewport)).toEqual({
      x: 162,
      y: 95,
    });
  });

  it("goes left where the right side has no room", () => {
    expect(submenuPlace({ left: 400, right: 600, top: 100 }, size, viewport).x).toBe(198);
  });

  it("lies over the level where neither side has room, still inside the window", () => {
    expect(submenuPlace({ left: 162, right: 560, top: 100 }, size, viewport).x).toBe(512);
  });

  it("goes below or above the row instead of under the pointer where neither side has room", () => {
    const row = { left: 162, right: 560 };
    expect(submenuPlace({ ...row, top: 100, bottom: 130 }, size, viewport)).toEqual({
      x: 512,
      y: 132,
    });
    expect(submenuPlace({ ...row, top: 300, bottom: 330 }, size, viewport).y).toBe(148);
    // Beside the level, the row's lower edge changes nothing.
    expect(submenuPlace({ left: 10, right: 160, top: 100, bottom: 130 }, size, viewport)).toEqual({
      x: 162,
      y: 95,
    });
  });

  it("moves up from the lower edge and never above the upper one", () => {
    expect(submenuPlace({ left: 10, right: 160, top: 380 }, size, viewport).y).toBe(262);
    const tall = { width: 200, height: 404 };
    expect(submenuPlace({ left: 10, right: 160, top: 380 }, tall, viewport).y).toBe(8);
  });
});

describe("submenus open only on purpose", () => {
  it("opens the menu with every submenu closed", () => {
    expect(INITIAL_SUBMENU).toBeNull();
  });

  it("closes an open submenu when the keyboard moves on, without opening the next one", () => {
    expect(submenuAfterFocus(null, 1)).toBeNull();
    expect(submenuAfterFocus(0, 1)).toBeNull();
    expect(submenuAfterFocus(1, 1)).toBe(1);
  });

  it("ignores a pointer that rests where the menu appeared", () => {
    expect(pointerMoved(null, { x: 10, y: 20 })).toBe(false);
    expect(pointerMoved({ x: 10, y: 20 }, { x: 10, y: 20 })).toBe(false);
  });

  it("counts real movement as hover", () => {
    expect(pointerMoved({ x: 10, y: 20 }, { x: 11, y: 20 })).toBe(true);
    expect(pointerMoved({ x: 10, y: 20 }, { x: 10, y: 18 })).toBe(true);
  });
});

describe("headingFor", () => {
  // A flyout whose left edge runs at x = 200 from y = 100 to y = 300.
  const edge = { x: 200, top: 100, bottom: 300 };

  it("sees a move into the triangle towards the flyout", () => {
    expect(headingFor({ x: 100, y: 110 }, { x: 110, y: 120 }, edge)).toBe(true);
    expect(headingFor({ x: 100, y: 110 }, { x: 130, y: 150 }, edge)).toBe(true);
  });

  it("does not see a move straight down or away", () => {
    expect(headingFor({ x: 100, y: 110 }, { x: 100, y: 140 }, edge)).toBe(false);
    expect(headingFor({ x: 100, y: 110 }, { x: 90, y: 130 }, edge)).toBe(false);
  });

  it("does not see a move that misses the flyout", () => {
    expect(headingFor({ x: 100, y: 110 }, { x: 105, y: 160 }, edge)).toBe(false);
    expect(headingFor({ x: 100, y: 110 }, { x: 110, y: 50 }, edge)).toBe(false);
  });
});
