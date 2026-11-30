// Dragging a note row onto a terminal pane (ADR 0037), with pointer events as the Files tab's
// rows do (`PathDrag` in FilesPanel.tsx): Tauri's own file drop owns the webview's HTML5 drag
// events. The steps are a pure state machine, so a click stays a click below the threshold.

/** A note row dragged with the mouse, as the window that owns the panes receives it. */
export interface NoteDrag {
  phase: "move" | "drop" | "cancel";
  /** CSS pixels of the window. */
  x: number;
  y: number;
  /** The note's text as it is sent, cleaned; `null` when there is nothing to send. */
  text: () => Promise<string | null>;
}

/** The pointer travels this far before a press becomes a drag. */
export const NOTE_DRAG_THRESHOLD = 4;

export type NoteDragState = { kind: "pressed"; x: number; y: number } | { kind: "dragging" };

export type NoteDragInput =
  { kind: "move"; x: number; y: number } | { kind: "up" } | { kind: "cancel" } | { kind: "escape" };

export interface NoteDragStep {
  /** `null`: the press or drag is over. */
  state: NoteDragState | null;
  /** What the window hears; `null` while a press has not become a drag. */
  phase: NoteDrag["phase"] | null;
}

/** The next step of a press on a row. */
export function noteDragStep(state: NoteDragState, input: NoteDragInput): NoteDragStep {
  const dragging = state.kind === "dragging";
  switch (input.kind) {
    case "move": {
      if (dragging) return { state, phase: "move" };
      const far = Math.hypot(input.x - state.x, input.y - state.y) >= NOTE_DRAG_THRESHOLD;
      return far ? { state: { kind: "dragging" }, phase: "move" } : { state, phase: null };
    }
    case "up":
      return { state: null, phase: dragging ? "drop" : null };
    case "cancel":
      return { state: null, phase: dragging ? "cancel" : null };
    case "escape":
      // Escape before the drag began belongs to whatever has the focus.
      return dragging ? { state: null, phase: "cancel" } : { state, phase: null };
  }
}
