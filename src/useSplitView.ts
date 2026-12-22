// Split view state for App: which session sits in which pane, which panes show a view instead
// (sub-agents, second brain), layout changes, placing a session in a zone, maximize and "show
// exactly these". The pure rules live in split.ts, paneContent.ts and snapLayouts.ts; this hook
// only holds the slots and wires them to the layout.

import { useState, type Dispatch, type SetStateAction } from "react";

import type { Layout } from "./layout";
import {
  availableViews,
  blockedZones,
  setPaneView,
  viewsFor,
  withViews,
  type OfferedViews,
  type PaneView,
  type PaneViews,
  type PaneViewsByLayout,
} from "./paneContent";
import { ratiosFor, sameRatios, withoutRatios, withRatios, type PaneRatios } from "./paneRatios";
import type { SessionView } from "./sessions";
import type { LayoutId, Ratios } from "./snapLayouts";
import {
  EMPTY_SLOTS,
  focusElsewhere,
  placeSession,
  reconcileSlots,
  showSessions,
  slotOf,
  type SplitSlots,
} from "./split";
import type { PaneSplit } from "./TerminalPane";

interface Options {
  layout: LayoutId;
  /** Splitter positions per layout, as stored with the layout. */
  ratios: PaneRatios;
  /** Panes that show a view instead of a session, per layout, as stored with the layout. */
  views: PaneViewsByLayout;
  /** Which views can show right now; a stored one that cannot leaves its pane to the sessions. */
  offered: OfferedViews;
  sessions: readonly SessionView[];
  activeId: number | null;
  setLayout: Dispatch<SetStateAction<Layout>>;
  activate: (id: number) => void;
  focusTerminal: () => void;
  /** The user arranges the panes anew; a temporary view on top of them (sub-agents) ends. */
  onArrange: () => void;
}

/** What a pane header shows besides its position (badge, attention state, status text). */
export type PaneLook = Omit<PaneSplit, "layout" | "slot" | "ratios" | "session">;

export interface SplitView {
  layout: LayoutId;
  split: SplitSlots;
  /** Panes of the current layout that show a view (none in the single view). */
  views: PaneViews;
  /** Splitter positions of the current layout. */
  ratios: Ratios;
  /** Moves the splitters of the current layout (dragging or keyboard on a splitter). */
  setRatios: (ratios: Ratios) => void;
  /** Double click on a splitter: the current layout gets its preset sizes back. */
  resetRatios: () => void;
  setSnapLayout: (layout: LayoutId) => void;
  /**
   * Shows this session in one zone of a layout and makes it active (drop from the sidebar,
   * layout picker); the other panes keep their sessions where they can.
   */
  place: (id: number, layout: LayoutId, zone: number) => void;
  /**
   * Double click on a pane header: show only this session (View > Snap layouts brings the split
   * back).
   */
  maximize: (id: number) => void;
  /**
   * Shows a remembered arrangement (a work state): this layout with `slots` as its panes (as many
   * as the layout has), the pane `focus` active. Panes that showed a view show sessions again.
   */
  arrange: (layout: LayoutId, slots: readonly (number | null)[], focus: number) => void;
  /** Shows exactly these sessions (after "Send to several"), the first one focused. */
  showOnly: (ids: readonly number[]) => void;
  /**
   * Shows a view in one pane of the current layout, or sessions again for `null`. A pane that
   * had the focus hands it to another visible session first, so its session simply steps aside.
   */
  setView: (zone: number, view: PaneView | null) => void;
  /** Header and position of a visible pane; `null` in single view or when it is hidden. */
  paneSplit: (session: SessionView, look: () => PaneLook) => PaneSplit | null;
}

export function useSplitView(options: Options): SplitView {
  const { layout, sessions, activeId, setLayout, activate, focusTerminal, onArrange } = options;
  const ratios = ratiosFor(options.ratios, layout);
  const views = availableViews(viewsFor(options.views, layout), options.offered);
  const blocked = blockedZones(views);
  const [slots, setSlots] = useState<SplitSlots>(EMPTY_SLOTS);
  const sessionIds = sessions.map((session) => session.id);

  // Panes follow the sessions: closed ones leave, the active one is always shown and focused.
  // Adjusted during render, so no frame shows a pane without its session.
  const split = reconcileSlots(slots, layout, sessionIds, activeId, blocked);
  if (split !== slots) setSlots(split);

  const setRatios = (next: Ratios) => {
    setLayout((current) => {
      const before = ratiosFor(current.paneRatios, current.snapLayout);
      if (sameRatios(before, next)) return current;
      return { ...current, paneRatios: withRatios(current.paneRatios, current.snapLayout, next) };
    });
  };

  const resetRatios = () => {
    setLayout((current) => {
      if (current.paneRatios[current.snapLayout] === undefined) return current;
      return { ...current, paneRatios: withoutRatios(current.paneRatios, current.snapLayout) };
    });
  };

  const setSnapLayout = (next: LayoutId) => {
    onArrange();
    setLayout((current) =>
      current.snapLayout === next ? current : { ...current, snapLayout: next },
    );
    focusTerminal();
  };

  const place = (id: number, next: LayoutId, zone: number) => {
    if (!sessionIds.includes(id)) return;
    onArrange();
    // A session dropped on a view takes its pane: the view gives way.
    const before = availableViews(viewsFor(options.views, next), options.offered);
    const after = setPaneView(before, next, zone, null);
    setLayout((current) => {
      const moved = current.snapLayout === next ? current : { ...current, snapLayout: next };
      return after === before
        ? moved
        : { ...moved, paneViews: withViews(current.paneViews, next, after) };
    });
    setSlots(placeSession(split, next, zone, id, sessionIds, blockedZones(after)));
    activate(id);
    focusTerminal();
  };

  const maximize = (id: number) => {
    onArrange();
    setLayout((current) => ({ ...current, snapLayout: "single" }));
    activate(id);
    focusTerminal();
  };

  const showOnly = (ids: readonly number[]) => {
    onArrange();
    const next = showSessions(ids, layout);
    // Exactly these sessions: the panes of that layout show sessions only.
    setLayout((current) => ({
      ...current,
      snapLayout: next.layout,
      paneViews: withViews(current.paneViews, next.layout, {}),
    }));
    setSlots(next.split);
    const first = ids[0];
    if (first !== undefined) activate(first);
    focusTerminal();
  };

  const arrange = (next: LayoutId, ids: readonly (number | null)[], focus: number) => {
    onArrange();
    setLayout((current) => ({
      ...current,
      snapLayout: next,
      paneViews: withViews(current.paneViews, next, {}),
    }));
    setSlots({ slots: ids, focus });
    const active = ids[focus];
    if (active !== null && active !== undefined) activate(active);
    focusTerminal();
  };

  const setView = (zone: number, view: PaneView | null) => {
    // From the views shown: one that cannot show now is dropped with the change.
    const after = setPaneView(views, layout, zone, view);
    if (after === views) return;
    if (view !== null && split.focus === zone) {
      const other = focusElsewhere(split, zone, blocked);
      if (other !== null) activate(other);
    }
    setLayout((current) => ({
      ...current,
      paneViews: withViews(current.paneViews, layout, after),
    }));
    if (view === null) focusTerminal();
  };

  const paneSplit = (session: SessionView, look: () => PaneLook): PaneSplit | null => {
    if (layout === "single") return null;
    const slot = slotOf(split, session.id);
    if (slot === null) return null;
    return { layout, slot, ratios, session, ...look() };
  };

  return {
    layout,
    split,
    views,
    ratios,
    setRatios,
    resetRatios,
    setSnapLayout,
    place,
    maximize,
    arrange,
    showOnly,
    setView,
    paneSplit,
  };
}
