import { useEffect, useLayoutEffect, useRef } from "react";

import {
  DialogResizeHandles,
  SIZED_CLASS,
  useDialogSize,
  type DialogSizeBounds,
} from "./DialogResize";
import { DIALOG_MIN, dialogSizeKey } from "./dialogSize";

interface Props {
  labelledBy: string;
  className?: string;
  /** Places the panel itself, e.g. next to where it was opened from; centered without. */
  style?: React.CSSProperties | undefined;
  /**
   * How the person may resize the dialog by its edges and corners. By default it opens at the
   * size its stylesheet gives it and keeps a size chosen by dragging per kind of dialog
   * (`dialogSizeKey`); bounds give it a standard size of its own; `false` for a dialog placed
   * beside something (the grips assume a centered dialog that grows to both sides).
   */
  resize?: DialogSizeBounds | false | undefined;
  /** Escape, a click outside or the close button. The caller returns focus to the terminal. */
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * The class that holds a dialog at the top of the window like the quick access (styles.css,
 * `.overlay:has(... .dialog.launcher)`): it grows downward only.
 */
const TOP_ANCHORED_CLASS = "launcher";

/** Everything reachable via Tab; the focus trap wraps between the first and the last. */
const FOCUSABLE = [
  "button:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  '[contenteditable]:not([contenteditable="false"])',
  "[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/**
 * Modal dialog: focus moves in on open (element with `data-autofocus`), Tab stays inside.
 *
 * The frame carries the role, the size and the grips; the panel inside it (`.dialog`) carries
 * the look and scrolls once the person made it smaller than its content. The grips sit beside
 * the panel, not in it, so they neither scroll away with the content nor get cut off by it, and
 * they stay inside the focus trap.
 */
export function Dialog({ labelledBy, className, style, resize, onClose, children }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const bounds: DialogSizeBounds = resize || {
    storageKey: dialogSizeKey(className, labelledBy),
    standard: null,
    min: DIALOG_MIN,
    anchor: (className ?? "").split(/\s+/).includes(TOP_ANCHORED_CLASS) ? "top" : "center",
  };
  const size = useDialogSize(bounds);
  const resizable = resize !== false;
  const sized = resizable && size.size !== null;

  // Layout effect, so focus is in place before the app hands it to the terminal next frame.
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const target =
      element.querySelector<HTMLElement>("[data-autofocus]") ??
      element.querySelector<HTMLElement>(FOCUSABLE) ??
      element;
    target.focus();
  }, []);

  // A control that was disabled or removed takes the focus with it, and Tab and Escape would no
  // longer reach the dialog: after every render the topmost one takes a lost focus back.
  useEffect(() => {
    const element = frame.current;
    const active = document.activeElement;
    const lost =
      active === null ||
      active === document.body ||
      (element?.contains(active) === true && active.matches(":disabled"));
    if (!lost || element === null) return;
    const dialogs = document.querySelectorAll('[aria-modal="true"]');
    if (dialogs[dialogs.length - 1] === element) element.focus();
  });

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !frame.current) return;
    const items = Array.from(frame.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={frame}
        className={sized ? `dialog-frame ${SIZED_CLASS}` : "dialog-frame"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        style={resizable ? size.style : undefined}
        onKeyDown={onKeyDown}
      >
        <div className={className ? `dialog ${className}` : "dialog"} style={style}>
          {children}
        </div>
        {resizable && <DialogResizeHandles state={size} />}
      </div>
    </div>
  );
}
