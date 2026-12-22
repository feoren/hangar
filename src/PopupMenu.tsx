import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { CloseIcon } from "./icons";
import {
  firstIndex,
  fitInViewport,
  menuCommand,
  reorderDrop,
  secondaryCommand,
  submenuPlace,
  type NavEntry,
} from "./menuNav";
import { beyondThreshold } from "./sessionDrag";
import { rowMoveStep } from "./shortcuts";

/** A button at the end of a row, e.g. the favorite star or "+ Worktree". */
export interface PopupSecondary {
  label: string;
  icon: React.ReactNode;
  /** Toggle state (favorite star): announced as a checkbox item. */
  checked?: boolean;
  /** The menu stays open (toggles); otherwise it closes like for the row. */
  keepOpen?: boolean;
  run: () => void;
}

/**
 * A row the person can move among the other rows that have one (favorite folders): by dragging
 * it, or with Alt+Up and Alt+Down while it has the focus. The caller moves it; the focus follows
 * the row's key.
 */
export interface PopupReorder {
  onStep: (step: 1 | -1) => void;
  onDrop: (targetKey: string, after: boolean) => void;
}

/** A submenu of one row: its name for screen readers and its entries. */
export interface PopupSubmenu {
  label: string;
  items: readonly PopupItem[];
}

/** How long the pointer rests on a row before its submenu opens: passing over it does nothing. */
export const SUBMENU_OPEN_DELAY_MS = 150;
/**
 * How long an open submenu stays after the pointer moved onto another row: time to cross a
 * neighbor on the way into the submenu.
 */
export const SUBMENU_GRACE_MS = 250;

export type PopupItem =
  | {
      type: "action";
      key: string;
      label: string;
      /**
       * Shown instead of `label` when that runs too long (a model id); `label` stays what screen
       * readers say and what typing jumps to, and belongs in `title`.
       */
      shortLabel?: string;
      /** Dimmed suffix after the name, e.g. the version. */
      detail?: string;
      /** Cells at the row's end, before the hint: a model's size and traffic light. */
      meta?: React.ReactNode;
      /**
       * Two lines in two equal halves, for rows people compare: the name and `tag` top left; `meta`
       * brings the cells below it and on the right (styles: `.menu-item.halves`). A long name gives
       * way in its middle, as far as its half is too narrow for it.
       */
      halves?: boolean;
      /** A short mark right after the name, never cut: "loaded". Only with `halves`. */
      tag?: React.ReactNode;
      /** A row that adds something ("Add model …"): it stands out from the choices around it. */
      accent?: boolean;
      shortcut?: string;
      /** Leading image, e.g. a program's badge. */
      icon?: React.ReactNode;
      /** Tooltip, e.g. the full path behind a shortened label. */
      title?: string;
      disabled?: boolean;
      /** Marks the row (e.g. the current folder); read out as "checked". */
      current?: boolean;
      /**
       * The row switches something on or off on its own (`current` says whether it is on), not
       * one choice among its neighbors: read out as a checkbox, not as part of a radio group.
       */
      toggle?: boolean;
      /**
       * Buttons at the row's end, reached with Right arrow; the first one also with Shift+Enter
       * and Shift+click on the row.
       */
      secondary?: PopupSecondary | readonly PopupSecondary[];
      /**
       * Takes the row out of its list (a folder from the menu): a small x at the row's end, shown
       * on hover and focus, and the Delete key on the row. The menu stays open.
       */
      remove?: { label: string; run: () => void };
      reorder?: PopupReorder;
      /**
       * More choices beside the row (a model's reasoning efforts): they open once the pointer
       * rests on the row, or with Right arrow; Left arrow and Escape go back. A click or Enter on
       * the row itself still runs `run`. Not combined with `secondary`.
       */
      submenu?: PopupSubmenu;
      /**
       * The row only opens its `submenu` (a list such as the top models): a click, Enter or
       * Space opens it with its first entry focused, the menu stays open and `run` is not called.
       */
      opensSubmenu?: boolean;
      /** Small and dimmed, e.g. the source under a list; still focusable and clickable. */
      quiet?: boolean;
      run: () => void;
    }
  | { type: "separator"; key: string }
  /** Small caption above a group of entries, with an optional mark; not focusable. */
  | {
      type: "heading";
      key: string;
      label: string;
      icon?: React.ReactNode;
      /** A few quiet words at the end of the line. Only with `grouped`. */
      detail?: string;
      /** Names the group's color for the styles (`data-tone`). Only with `grouped`. */
      tone?: string;
    }
  /**
   * A short sentence in the menu, e.g. why an option is missing; not focusable. `describes`
   * names the key of the entry it explains: screen readers read it along with that entry.
   */
  | {
      type: "note";
      key: string;
      label: string;
      describes?: string;
      /** The label is a model's name: one line, cut in its middle when long, `tag` beside it. */
      named?: boolean;
      tag?: React.ReactNode;
      meta?: React.ReactNode;
      title?: string;
    };

/**
 * A field at the top of a long menu that narrows its rows. Typing on a row goes into it, Down
 * arrow goes from it to the first row and Up arrow on the first row back to it; Escape empties it
 * first. The caller filters `items`.
 */
export interface PopupFilter {
  value: string;
  label: string;
  placeholder: string;
  onChange: (value: string) => void;
}

/** The menu level a submenu goes beside (left, right) and the row it belongs to (top, bottom). */
interface SubmenuAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Props {
  items: readonly PopupItem[];
  /**
   * Each heading and the rows up to the next one form a group, for screen readers and for the
   * styles (`.menu-group`). Focus and keys stay those of one list.
   */
  grouped?: boolean;
  filter?: PopupFilter | undefined;
  /** Name of the menu for screen readers. */
  label: string;
  /** Top left corner in the window (clientX/clientY); the menu moves into the window if space is short. */
  position: { x: number; y: number };
  /**
   * Opened from a button near the bottom: if the menu does not fit below `position`, its bottom
   * edge goes to this y instead (above the button) rather than covering the button.
   */
  flipAbove?: number;
  /**
   * The menu is a submenu: it goes beside this level and its row (menuNav.ts `submenuPlace`)
   * instead of to `position`.
   */
  beside?: SubmenuAnchor;
  className?: string;
  /** Button that opens the menu: clicking it toggles instead of closing and reopening. */
  anchor?: React.RefObject<HTMLElement | null>;
  /**
   * Focus the first entry on open (default). False for a menu the pointer opened by resting on
   * something (a flyout): it must not take the focus from the terminal; an entry takes it once
   * the pointer reaches it.
   */
  autoFocus?: boolean;
  /**
   * The menu is a submenu of something outside it (a flyout beside a row): Left arrow and Escape
   * call this instead of closing as a dismissal. The caller closes it and returns the focus.
   */
  onBack?: () => void;
  /**
   * Closed after an action (`action`) or via Escape, Tab, a click outside, a window switch
   * (`dismiss`). The caller returns focus.
   */
  onClose: (reason: "action" | "dismiss") => void;
}

function secondariesOf(item: PopupItem | undefined): readonly PopupSecondary[] {
  if (item?.type !== "action" || item.secondary === undefined) return [];
  const secondary = item.secondary;
  return "run" in secondary ? [secondary] : secondary;
}

type PopupHeading = Extract<PopupItem, { type: "heading" }>;

/** The rows under each heading, with their place in the whole list; `null`: before the first. */
function groupItems(items: readonly PopupItem[]) {
  const groups: {
    heading: PopupHeading | null;
    rows: { item: PopupItem; index: number }[];
  }[] = [];
  items.forEach((item, index) => {
    if (item.type === "heading") groups.push({ heading: item, rows: [] });
    else {
      const last = groups[groups.length - 1];
      if (last === undefined) groups.push({ heading: null, rows: [{ item, index }] });
      else last.rows.push({ item, index });
    }
  });
  return groups;
}

/** A drag of a reorderable row, from pointer down to release. */
interface RowDrag {
  key: string;
  pointerId: number;
  startX: number;
  startY: number;
  started: boolean;
  drop: { key: string; after: boolean } | null;
  stop: (commit: boolean) => void;
}

/**
 * Floating menu (terminal and session context menu, program picker of the collapsed sidebar,
 * folder menu); a row can open a submenu beside it. Same keyboard control as the app menu: focus on
 * the first entry, arrows, Home, End, first letter, Enter, Escape; Right and Left reach a row's
 * buttons or its submenu.
 */
export function PopupMenu({
  items,
  grouped = false,
  filter,
  label,
  position,
  flipAbove,
  beside,
  className,
  anchor,
  autoFocus = true,
  onBack,
  onClose,
}: Props) {
  const entries: NavEntry[] = items.map((item) =>
    item.type !== "action"
      ? null
      : { label: item.label, enabled: item.disabled !== true, submenu: false },
  );
  const [current, setCurrent] = useState(() => firstIndex(entries));
  /** Focused button at the end of the current row; -1: the row itself. */
  const [secondaryAt, setSecondaryAt] = useState(-1);
  const [placed, setPlaced] = useState(position);
  /** Row being dragged and where it would land, for the drop line. */
  const [dragView, setDragView] = useState<{
    key: string;
    drop: { key: string; after: boolean } | null;
  } | null>(null);
  const panel = useRef<HTMLUListElement>(null);
  const filterField = useRef<HTMLInputElement>(null);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  /** Buttons at a row's end, by `${index}:${position}`. */
  const secondaries = useRef(new Map<string, HTMLButtonElement>());
  const closeRef = useRef(onClose);
  /** Key of the focused entry, so the focus follows it when rows move or appear. */
  const focusKey = useRef<string | null>(items[current]?.key ?? null);
  const rowDrag = useRef<RowDrag | null>(null);
  /** After a drag, the click that ends it must not choose the row. */
  const swallowClick = useRef(false);
  /** The row whose submenu is open; `focus`: opened with the keyboard, its first entry focused. */
  const [submenu, setSubmenu] = useState<{
    key: string;
    focus: boolean;
    place: SubmenuAnchor;
  } | null>(null);
  /** A submenu waiting to open, switch or close while the pointer moves. */
  const submenuTimer = useRef<number | null>(null);
  const submenuKey = useRef<string | null>(null);
  const noteId = useId();
  /** Note ids per described entry key. */
  const notesFor = new Map<string, string[]>();
  items.forEach((item, index) => {
    if (item.type !== "note" || item.describes === undefined) return;
    const ids = notesFor.get(item.describes) ?? [];
    ids.push(`${noteId}-${String(index)}`);
    notesFor.set(item.describes, ids);
  });
  useEffect(() => {
    closeRef.current = onClose;
  });

  // Measure before the first paint and push into the window, so nothing jumps.
  useLayoutEffect(() => {
    const element = panel.current;
    if (element) {
      const rect = element.getBoundingClientRect();
      const size = { width: rect.width, height: rect.height };
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const fitsBelow = position.y + rect.height + 8 <= window.innerHeight;
      const start =
        !fitsBelow && flipAbove !== undefined
          ? { x: position.x, y: flipAbove - rect.height }
          : position;
      setPlaced(
        beside === undefined
          ? fitInViewport(start, size, viewport)
          : submenuPlace(beside, size, viewport),
      );
    }
    if (autoFocus) {
      const first = buttons.current.get(current);
      if (first) first.focus();
      else element?.focus();
    }
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const dismiss = () => {
      closeRef.current("dismiss");
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && panel.current?.contains(target)) return;
      if (target instanceof Node && anchor?.current?.contains(target)) return;
      dismiss();
    };
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
      rowDrag.current?.stop(false);
    };
  }, [anchor]);

  useEffect(
    () => () => {
      if (submenuTimer.current !== null) window.clearTimeout(submenuTimer.current);
    },
    [],
  );

  const cancelSubmenuTimer = () => {
    if (submenuTimer.current !== null) window.clearTimeout(submenuTimer.current);
    submenuTimer.current = null;
  };

  /** Opens the submenu of the row at `index` beside it, or closes the open one (`null`). */
  const showSubmenu = (index: number | null, focus: boolean) => {
    cancelSubmenuTimer();
    const item = index === null ? undefined : items[index];
    const row = index === null ? undefined : buttons.current.get(index);
    if (item?.type !== "action" || item.submenu === undefined || row === undefined) {
      submenuKey.current = null;
      setSubmenu(null);
      return;
    }
    const rect = row.getBoundingClientRect();
    const own = panel.current?.getBoundingClientRect();
    submenuKey.current = item.key;
    setSubmenu({
      key: item.key,
      focus,
      // Beside the whole menu, level with the row.
      place: {
        left: own?.left ?? rect.left,
        right: own?.right ?? rect.right,
        top: rect.top,
        bottom: rect.bottom,
      },
    });
  };

  /** The pointer reached the row at `index`: its submenu opens after a rest, another one goes. */
  const hoverSubmenu = (index: number) => {
    const item = items[index];
    const wants = item?.type === "action" && item.submenu !== undefined;
    const open = submenuKey.current;
    if (open !== null && open === item?.key) {
      cancelSubmenuTimer();
      return;
    }
    if (open === null && !wants) {
      cancelSubmenuTimer();
      return;
    }
    // With a submenu open the pointer may only be crossing this row on its way into it.
    const delay = open === null ? SUBMENU_OPEN_DELAY_MS : SUBMENU_GRACE_MS;
    cancelSubmenuTimer();
    submenuTimer.current = window.setTimeout(() => {
      submenuTimer.current = null;
      showSubmenu(wants ? index : null, false);
    }, delay);
  };

  /** Puts the focus on an entry: the row or one of its buttons (`at`). */
  const focusAt = (index: number, at: number) => {
    setCurrent(index);
    setSecondaryAt(at);
    focusKey.current = items[index]?.key ?? null;
    const element =
      at >= 0
        ? secondaries.current.get(`${String(index)}:${String(at)}`)
        : buttons.current.get(index);
    element?.focus();
  };

  // Rows that move, appear or go: the focus stays with its entry.
  useLayoutEffect(() => {
    // Typing in the filter changes the rows: the focus stays in the field, Down arrow starts over.
    if (filterField.current !== null && document.activeElement === filterField.current) {
      setCurrent(firstIndex(entries));
      setSecondaryAt(-1);
      return;
    }
    const found = items.findIndex((item) => item.key === focusKey.current);
    const active = document.activeElement;
    // The focused entry went (a state it depended on changed): the keyboard goes to the first one.
    const gone = found < 0;
    if (gone && active !== null && active !== document.body) return;
    const index = gone ? firstIndex(entries) : found;
    if (index < 0) return;
    // A menu that has not taken the focus yet leaves it where it is.
    if (!autoFocus && !(active instanceof Node && panel.current?.contains(active) === true)) {
      return;
    }
    // The focus is inside the row's open submenu: the row may move, the focus stays there.
    if (
      submenuKey.current === focusKey.current &&
      active?.closest(".menu-panel") !== panel.current &&
      panel.current?.contains(active) === true
    ) {
      setCurrent(index);
      return;
    }
    const lost = active === null || active === document.body || active === panel.current;
    if (index !== current || lost) focusAt(index, gone ? -1 : secondaryAt);
    // Only when the items change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  const activate = (index: number) => {
    const item = items[index];
    if (!item || item.type !== "action" || item.disabled === true) return;
    if (item.opensSubmenu === true && item.submenu !== undefined) {
      showSubmenu(index, true);
      return;
    }
    onClose("action");
    item.run();
  };

  const runSecondary = (index: number, at: number) => {
    const item = items[index];
    const button = secondariesOf(item)[at];
    if (!item || item.type !== "action" || item.disabled === true || !button) return;
    if (button.keepOpen !== true) onClose("action");
    button.run();
  };

  const runRemove = (index: number) => {
    const item = items[index];
    if (!item || item.type !== "action" || !item.remove) return;
    // The row goes, and the focus moves to the one after it (the one before it at the end).
    const usable = items.filter((_, at) => at === index || entries[at]?.enabled === true);
    const at = usable.indexOf(item);
    focusKey.current = (usable[at + 1] ?? usable[at - 1])?.key ?? null;
    setSecondaryAt(-1);
    item.remove.run();
    // Until the rows follow, the keyboard stays in the menu.
    panel.current?.focus();
  };

  /** Pointer down on a reorderable row: becomes a drag once it moves past the threshold. */
  const beginDrag = (key: string, event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary || rowDrag.current !== null) return;
    const element = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      element.setPointerCapture(pointerId);
    } catch {
      return;
    }
    const rows = () =>
      items.flatMap((item, index) => {
        if (item.type !== "action" || item.reorder === undefined) return [];
        const rect = buttons.current.get(index)?.getBoundingClientRect();
        return rect === undefined ? [] : [{ key: item.key, mid: rect.top + rect.height / 2 }];
      });
    const onMove = (move: PointerEvent) => {
      const drag = rowDrag.current;
      if (drag === null || move.pointerId !== pointerId) return;
      if (!drag.started) {
        if (!beyondThreshold(move.clientX - drag.startX, move.clientY - drag.startY)) return;
        drag.started = true;
      }
      drag.drop = reorderDrop(rows(), key, move.clientY);
      setDragView({ key, drop: drag.drop });
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId === pointerId) stop(true);
    };
    const onCancel = () => {
      stop(false);
    };
    const stop = (commit: boolean) => {
      const drag = rowDrag.current;
      if (drag === null) return;
      rowDrag.current = null;
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", onCancel);
      element.removeEventListener("lostpointercapture", onCancel);
      try {
        if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
      } catch {
        // The row may be gone already.
      }
      if (!drag.started) return;
      setDragView(null);
      // The click that follows the release belongs to the drag.
      swallowClick.current = true;
      window.setTimeout(() => {
        swallowClick.current = false;
      }, 0);
      const item = items.find((entry) => entry.key === key);
      if (commit && drag.drop !== null && item?.type === "action") {
        focusKey.current = key;
        item.reorder?.onDrop(drag.drop.key, drag.drop.after);
      }
    };
    rowDrag.current = {
      key,
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      started: false,
      drop: null,
      stop,
    };
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
    element.addEventListener("pointercancel", onCancel);
    element.addEventListener("lostpointercapture", onCancel);
  };

  /** Keys in the filter field: typing stays there, the arrows and Enter reach the rows. */
  const onFilterKey = (event: React.KeyboardEvent, field: PopupFilter) => {
    const first = firstIndex(entries);
    switch (event.key) {
      case "ArrowDown":
        if (first >= 0) focusAt(first, -1);
        break;
      case "Enter":
        if (first >= 0) activate(first);
        break;
      case "Escape":
        if (field.value !== "") field.onChange("");
        else if (onBack !== undefined) onBack();
        else onClose("dismiss");
        break;
      case "Tab":
        onClose("dismiss");
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (filter !== undefined && event.target === filterField.current) {
      onFilterKey(event, filter);
      return;
    }
    if (filter !== undefined && secondaryAt < 0) {
      const typed =
        event.key.length === 1 &&
        event.key !== " " &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey;
      const top = event.key === "ArrowUp" && current === firstIndex(entries);
      if (typed || top) {
        event.preventDefault();
        if (typed) filter.onChange(filter.value + event.key);
        filterField.current?.focus();
        return;
      }
    }
    if (event.key === "Escape" && rowDrag.current?.started === true) {
      event.preventDefault();
      rowDrag.current.stop(false);
      return;
    }
    const item = items[current];
    if (item?.type === "action" && item.reorder !== undefined && secondaryAt < 0) {
      const step = rowMoveStep(event);
      if (step !== null) {
        event.preventDefault();
        item.reorder.onStep(step);
        return;
      }
    }
    if (event.key === "Delete" && item?.type === "action" && item.remove) {
      event.preventDefault();
      runRemove(current);
      return;
    }
    if (event.key === "ArrowRight" && item?.type === "action" && item.submenu !== undefined) {
      event.preventDefault();
      if (item.disabled !== true) showSubmenu(current, true);
      return;
    }
    const second = secondaryCommand(event, secondariesOf(item).length, secondaryAt);
    if (second !== null) {
      event.preventDefault();
      if (second.kind === "focus") focusAt(current, second.at);
      else runSecondary(current, second.at);
      return;
    }
    const command = menuCommand(event, entries, current, onBack !== undefined);
    switch (command.kind) {
      case "none":
        return;
      case "focus":
        // The keyboard moved on: an open submenu belongs to the row it left.
        if (submenuKey.current !== null) showSubmenu(null, false);
        focusAt(command.index, -1);
        break;
      case "activate":
        activate(current);
        break;
      case "openSubmenu":
        return;
      case "closeSubmenu":
        onBack?.();
        break;
      case "closeAll":
        onClose("dismiss");
        break;
    }
    event.preventDefault();
  };

  /** Classes of a row while one is dragged: the dragged one fades, one shows the drop line. */
  const dragClass = (key: string) => {
    if (dragView === null) return "";
    if (dragView.key === key) return " dragging";
    if (dragView.drop?.key === key) return dragView.drop.after ? " drop-after" : " drop-before";
    return "";
  };

  const renderItem = (item: PopupItem, index: number) => {
    if (item.type === "separator") {
      return <li key={item.key} role="separator" className="menu-separator" />;
    }
    if (item.type === "heading") {
      return (
        <li key={item.key} role="presentation" className="menu-heading">
          {item.icon}
          {item.label}
        </li>
      );
    }
    if (item.type === "note") {
      return (
        <li
          key={item.key}
          id={`${noteId}-${String(index)}`}
          role="presentation"
          className="menu-note"
          title={item.title}
        >
          {item.named === true ? (
            <span className="menu-note-name">
              <CutName name={item.label} />
              {item.tag}
            </span>
          ) : (
            item.label
          )}
          {item.meta}
        </li>
      );
    }
    const buttonsAtEnd = secondariesOf(item);
    const remove = item.remove;
    const sub = item.submenu;
    const subOpen = sub !== undefined && submenu?.key === item.key ? submenu : null;
    return (
      <li
        key={item.key}
        className={
          (buttonsAtEnd.length > 0 || remove
            ? `menu-entry with-secondary${remove ? " removable" : ""}`
            : "menu-entry") +
          (item.reorder ? " reorderable" : "") +
          dragClass(item.key)
        }
        role="none"
        onPointerMove={
          subOpen === null
            ? undefined
            : () => {
                // Back on the row or inside its submenu: it stays.
                cancelSubmenuTimer();
              }
        }
      >
        <button
          type="button"
          role={
            item.current === undefined
              ? "menuitem"
              : item.toggle === true
                ? "menuitemcheckbox"
                : "menuitemradio"
          }
          aria-checked={item.current}
          aria-describedby={notesFor.get(item.key)?.join(" ")}
          ref={(element) => {
            if (element) buttons.current.set(index, element);
            else buttons.current.delete(index);
          }}
          tabIndex={index === current && secondaryAt < 0 ? 0 : -1}
          className={
            (item.current === true ? "menu-item current" : "menu-item") +
            (item.quiet === true ? " quiet" : "") +
            (item.accent === true ? " accent" : "") +
            (item.halves === true ? " halves" : "") +
            (subOpen === null ? "" : " open")
          }
          title={item.title}
          disabled={item.disabled}
          aria-haspopup={sub === undefined ? undefined : "menu"}
          aria-expanded={sub === undefined ? undefined : subOpen !== null}
          onPointerEnter={() => {
            if (item.disabled === true || rowDrag.current?.started === true) return;
            focusAt(index, -1);
            hoverSubmenu(index);
          }}
          onPointerDown={
            item.reorder === undefined
              ? undefined
              : (event) => {
                  beginDrag(item.key, event);
                }
          }
          onClick={(event) => {
            if (swallowClick.current) {
              swallowClick.current = false;
              return;
            }
            if (event.shiftKey && buttonsAtEnd.length > 0) runSecondary(index, 0);
            else activate(index);
          }}
        >
          {item.icon}
          <span className="menu-label">
            {item.halves === true ? (
              <CutName name={item.label} />
            ) : item.shortLabel === undefined ? (
              item.label
            ) : (
              <>
                <span aria-hidden="true">{item.shortLabel}</span>
                <span className="sr-only">{item.label}</span>
              </>
            )}
            {item.detail && (
              <span className="menu-detail">
                <span aria-hidden="true"> · </span>
                {item.detail}
              </span>
            )}
            {item.tag}
          </span>
          {item.meta}
          <span className="menu-hint" aria-hidden={sub === undefined ? undefined : true}>
            {sub === undefined ? (item.shortcut ?? "") : "›"}
          </span>
        </button>
        {subOpen !== null && sub !== undefined && (
          <PopupMenu
            // A submenu the pointer opened turns into one with focus on Right arrow.
            key={subOpen.focus ? "focus" : "hover"}
            items={sub.items}
            label={sub.label}
            position={{ x: subOpen.place.right, y: subOpen.place.top }}
            beside={subOpen.place}
            className="popup-submenu"
            anchor={panel}
            autoFocus={subOpen.focus}
            onBack={() => {
              showSubmenu(null, false);
              focusAt(index, -1);
            }}
            onClose={onClose}
          />
        )}
        {buttonsAtEnd.map((button, at) => (
          <button
            key={button.label}
            type="button"
            role={button.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={button.checked}
            aria-label={button.label}
            title={button.label}
            ref={(element) => {
              const id = `${String(index)}:${String(at)}`;
              if (element) secondaries.current.set(id, element);
              else secondaries.current.delete(id);
            }}
            tabIndex={index === current && secondaryAt === at ? 0 : -1}
            className={
              button.checked === true
                ? "menu-secondary icon-button on"
                : "menu-secondary icon-button"
            }
            disabled={item.disabled}
            onPointerEnter={() => {
              if (item.disabled === true) return;
              focusAt(index, at);
            }}
            onClick={() => {
              runSecondary(index, at);
            }}
          >
            {button.icon}
          </button>
        ))}
        {remove && (
          <button
            type="button"
            className="menu-remove icon-button"
            aria-label={remove.label}
            title={remove.label}
            tabIndex={-1}
            onClick={() => {
              runRemove(index);
            }}
          >
            <CloseIcon size={12} />
          </button>
        )}
      </li>
    );
  };

  return (
    <ul
      ref={panel}
      className={className ? `menu-panel popup-menu ${className}` : "menu-panel popup-menu"}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: placed.x, top: placed.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      {filter !== undefined && (
        <li role="none" className="menu-filter">
          <input
            ref={filterField}
            type="search"
            className="menu-filter-input"
            aria-label={filter.label}
            placeholder={filter.placeholder}
            value={filter.value}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              filter.onChange(event.currentTarget.value);
            }}
          />
        </li>
      )}
      {grouped
        ? groupItems(items).map((group) => {
            const { heading } = group;
            if (heading === null)
              return group.rows.map(({ item, index }) => renderItem(item, index));
            const headingId = `${noteId}-group-${heading.key}`;
            return (
              <li key={heading.key} role="none" className="menu-group" data-tone={heading.tone}>
                <ul role="group" aria-labelledby={headingId}>
                  <li id={headingId} role="presentation" className="menu-heading">
                    {heading.icon}
                    <span className="menu-heading-name">{heading.label}</span>
                    {heading.detail !== undefined && (
                      <>
                        {" "}
                        <span className="menu-heading-detail">{heading.detail}</span>
                      </>
                    )}
                  </li>
                  {group.rows.map(({ item, index }) => renderItem(item, index))}
                </ul>
              </li>
            );
          })
        : items.map(renderItem)}
    </ul>
  );
}

/** How much of a long name's end always stays: size and quantization ("GGUF:Q4_K_M"). */
const NAME_END = 14;

/**
 * A name that gives way in its middle, exactly as far as its column asks: the start shrinks with
 * an ellipsis, the end stays. Screen readers get it whole.
 */
function CutName({ name }: { name: string }) {
  const chars = Array.from(name);
  if (chars.length <= NAME_END * 1.5) return <span className="cut-start">{name}</span>;
  return (
    <>
      <span className="cut-start" aria-hidden="true">
        {chars.slice(0, -NAME_END).join("")}
      </span>
      <span className="cut-end" aria-hidden="true">
        {chars.slice(-NAME_END).join("")}
      </span>
      <span className="sr-only">{name}</span>
    </>
  );
}
