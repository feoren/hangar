import { describe, expect, it } from "vitest";

import { NOTE_DRAG_THRESHOLD, noteDragStep, type NoteDragState } from "./noteDrag";

const pressed: NoteDragState = { kind: "pressed", x: 100, y: 100 };
const dragging: NoteDragState = { kind: "dragging" };

describe("noteDragStep", () => {
  it("keeps a press below the threshold a click", () => {
    const near = noteDragStep(pressed, { kind: "move", x: 102, y: 102 });
    expect(near).toEqual({ state: pressed, phase: null });
    expect(noteDragStep(pressed, { kind: "up" })).toEqual({ state: null, phase: null });
  });

  it("becomes a drag at the threshold and reports every move", () => {
    const far = noteDragStep(pressed, { kind: "move", x: 100 + NOTE_DRAG_THRESHOLD, y: 100 });
    expect(far).toEqual({ state: dragging, phase: "move" });
    expect(noteDragStep(dragging, { kind: "move", x: 0, y: 0 })).toEqual({
      state: dragging,
      phase: "move",
    });
  });

  it("drops where the pointer is let go", () => {
    expect(noteDragStep(dragging, { kind: "up" })).toEqual({ state: null, phase: "drop" });
  });

  it("cancels on Escape and on a lost pointer", () => {
    expect(noteDragStep(dragging, { kind: "escape" })).toEqual({ state: null, phase: "cancel" });
    expect(noteDragStep(dragging, { kind: "cancel" })).toEqual({ state: null, phase: "cancel" });
    expect(noteDragStep(pressed, { kind: "cancel" })).toEqual({ state: null, phase: null });
  });

  it("leaves Escape alone before the drag began", () => {
    expect(noteDragStep(pressed, { kind: "escape" })).toEqual({ state: pressed, phase: null });
  });
});
