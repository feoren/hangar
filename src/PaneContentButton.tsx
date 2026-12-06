// The chooser at the end of a split pane's header (ADR 0044): what this pane shows, a session, the
// sub-agents of the active session or the second brain. One small button in the header every pane
// already has; the pane keeps its frame and size, only its content changes. The menu offers only
// what can show there (paneContent.ts `viewsOfferedIn`).

import { useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useT } from "./i18n";
import { ChevronIcon } from "./icons";
import type { PaneView } from "./paneContent";
import { PopupMenu, type PopupItem } from "./PopupMenu";

export interface PaneContentSession {
  id: number;
  title: string;
  icon?: React.ReactNode;
}

export interface PaneContentButtonProps {
  /** Name of the pane for screen readers ("Two side by side, right"). */
  zoneLabel: string;
  sessions: readonly PaneContentSession[];
  /** The session this pane shows; `null` for a view or an empty pane. */
  currentSession: number | null;
  /** The view this pane shows; `null` for a session. */
  currentView: PaneView | null;
  /** Views the menu lists for this pane, in this order. */
  views: readonly PaneView[];
  /** The second brain's project, named after its entry; `null`: none. */
  brainProject: string | null;
  onSession: (id: number) => void;
  onView: (view: PaneView) => void;
  /** After a choice: the keyboard goes back where it belongs (the active terminal). */
  onDone: () => void;
}

export function PaneContentButton(props: PaneContentButtonProps) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; above: number } | null>(null);
  /** What had the keyboard before the menu opened; a dismissal gives it back. */
  const before = useRef<HTMLElement | null>(null);
  const title = t("pane.choose");

  const items: PopupItem[] = [];
  if (props.sessions.length > 0) {
    items.push({ type: "heading", key: "heading-sessions", label: t("pane.sessions") });
    for (const session of props.sessions) {
      items.push({
        type: "action",
        key: `session-${String(session.id)}`,
        label: session.title,
        ...(session.icon === undefined ? {} : { icon: session.icon }),
        current: props.currentView === null && props.currentSession === session.id,
        run: () => {
          props.onSession(session.id);
        },
      });
    }
  }
  if (props.views.length > 0 && items.length > 0) items.push({ type: "separator", key: "views" });
  for (const view of props.views) {
    items.push({
      type: "action",
      key: `view-${view}`,
      label: view === "brain" ? t("brain.title") : t("pane.subAgents"),
      ...(view === "brain" && props.brainProject !== null ? { detail: props.brainProject } : {}),
      current: props.currentView === view,
      run: () => {
        props.onView(view);
      },
    });
  }

  const open = () => {
    const element = button.current;
    if (element === null) return;
    const active = document.activeElement;
    before.current = active instanceof HTMLElement && active !== document.body ? active : null;
    const rect = element.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.bottom + 4, above: rect.top - 4 });
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className="icon-button pane-content-button"
        aria-label={t("pane.chooseIn", { zone: props.zoneLabel })}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        title={title}
        // The header keeps the keyboard in the terminal; the button must not maximize the pane,
        // and a right click on it opens neither the session menu nor the browser's own.
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={() => {
          if (menu === null) open();
          else setMenu(null);
        }}
      >
        <ChevronIcon size={12} />
      </button>
      {/* In the body, not in the header: a double click, right click or pointer down in the menu
          must not maximize the pane, open the session menu or focus another pane. */}
      {menu !== null &&
        createPortal(
          <PopupMenu
            items={items}
            label={title}
            position={{ x: menu.x, y: menu.y }}
            flipAbove={menu.above}
            anchor={button}
            onClose={(reason) => {
              setMenu(null);
              const back = before.current;
              before.current = null;
              if (reason === "action") props.onDone();
              else if (back?.isConnected === true) back.focus({ preventScroll: true });
            }}
          />,
          document.body,
        )}
    </>
  );
}
