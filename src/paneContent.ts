// What each pane of the split view shows (ADR 0044): a session, the sub-agents of the active
// session or the second brain. The sessions still follow split.ts; a pane given to a view is left
// out of it ("blocked"). Each view shows in at most one pane: the sub-agents have one watch
// (useSubAgents.ts) and the brain one WebGL context at a time (ADR 0040). At least one pane always
// stays for the sessions, so the active session keeps a pane and the keyboard. The choice is kept
// per snap layout in the layout (layout.ts), like the splitter positions. Pure, tested in
// paneContent.test.ts.

import { LAYOUT_IDS, zoneCount, type LayoutId } from "./snapLayouts";

export const PANE_VIEWS = ["subAgents", "brain"] as const;
export type PaneView = (typeof PANE_VIEWS)[number];

/** The pane (zone) of each view shown in one layout; a missing view is not shown. */
export type PaneViews = Readonly<Partial<Record<PaneView, number>>>;

export const NO_VIEWS: PaneViews = {};

/** The views per split layout, as the layout keeps them. */
export type PaneViewsByLayout = Readonly<Partial<Record<LayoutId, PaneViews>>>;

/** Which views can show at all right now ("only offer what works"). */
export type OfferedViews = Readonly<Record<PaneView, boolean>>;

/** The views of `layout`; the single view has no panes to give away. */
export function viewsFor(byLayout: PaneViewsByLayout, layout: LayoutId): PaneViews {
  return layout === "single" ? NO_VIEWS : (byLayout[layout] ?? NO_VIEWS);
}

/** The view shown in `zone`, `null` for a session pane. */
export function viewAt(views: PaneViews, zone: number): PaneView | null {
  return PANE_VIEWS.find((view) => views[view] === zone) ?? null;
}

/** The panes the sessions leave out, because a view shows there. */
export function blockedZones(views: PaneViews): ReadonlySet<number> {
  const zones = new Set<number>();
  for (const view of PANE_VIEWS) {
    const zone = views[view];
    if (zone !== undefined) zones.add(zone);
  }
  return zones;
}

/** Each view in a pane of the layout, no two in one pane, and one pane left for the sessions. */
export function validViews(layout: LayoutId, views: PaneViews): boolean {
  const count = zoneCount(layout);
  const zones: number[] = [];
  for (const view of PANE_VIEWS) {
    const zone = views[view];
    if (zone === undefined) continue;
    if (!Number.isInteger(zone) || zone < 0 || zone >= count || zones.includes(zone)) return false;
    zones.push(zone);
  }
  return zones.length < count;
}

function sameViews(a: PaneViews, b: PaneViews): boolean {
  return PANE_VIEWS.every((view) => a[view] === b[view]);
}

/**
 * Shows `view` in `zone`, or a session again for `null`. A view shown elsewhere moves here; a view
 * shown here gives way. Returns the same object when nothing changes or the change cannot work
 * (a pane outside the layout, or no pane left for the sessions).
 */
export function setPaneView(
  views: PaneViews,
  layout: LayoutId,
  zone: number,
  view: PaneView | null,
): PaneViews {
  if (layout === "single" || !Number.isInteger(zone) || zone < 0 || zone >= zoneCount(layout)) {
    return views;
  }
  const next: Partial<Record<PaneView, number>> = {};
  for (const other of PANE_VIEWS) {
    const at = views[other];
    if (at !== undefined && at !== zone && other !== view) next[other] = at;
  }
  if (view !== null) next[view] = zone;
  if (!validViews(layout, next) || sameViews(views, next)) return views;
  return next;
}

/** The views offered now; one that cannot show leaves its pane to the sessions until it can. */
export function availableViews(views: PaneViews, offered: OfferedViews): PaneViews {
  if (PANE_VIEWS.every((view) => views[view] === undefined || offered[view])) return views;
  const next: Partial<Record<PaneView, number>> = {};
  for (const view of PANE_VIEWS) {
    const zone = views[view];
    if (zone !== undefined && offered[view]) next[view] = zone;
  }
  return next;
}

/**
 * The views a pane's chooser lists: those offered that can show in `zone`, the one already there
 * included. A view that would take the last session pane is left out.
 */
export function viewsOfferedIn(
  views: PaneViews,
  layout: LayoutId,
  zone: number,
  offered: OfferedViews,
): PaneView[] {
  return PANE_VIEWS.filter(
    (view) =>
      offered[view] && (views[view] === zone || setPaneView(views, layout, zone, view) !== views),
  );
}

/**
 * Where a view goes when it is switched on without naming a pane (View > Snap layouts, quick
 * access): the last pane that is neither the focused one nor another view's, so the active session
 * stays where it is. `null` when there is none.
 */
export function freeZone(views: PaneViews, layout: LayoutId, focus: number): number | null {
  const blocked = blockedZones(views);
  for (let zone = zoneCount(layout) - 1; zone >= 0; zone -= 1) {
    if (zone !== focus && !blocked.has(zone)) return zone;
  }
  return null;
}

/** What the window shows around the split view's panes, as far as the views care. */
export interface PaneScreen {
  /** The work area shows the sessions (not the home view or the brain's big view). */
  sessions: boolean;
  /** The sub-agent view lays the panes out its own way. */
  subAgentView: boolean;
  /** A session is active, whose sub-agents a pane can show. */
  active: boolean;
  /** The brain has a project to show. */
  brainPlace: boolean;
}

/** The panes that show a view on screen now; `null`: the view is not on screen. */
export interface ShownViews {
  subAgents: number | null;
  brain: number | null;
}

/**
 * The panes whose view is on screen now: only while the split view lays out the sessions and a
 * session is active. The big view of the brain takes the whole work area, so no pane shows the
 * brain then and one WebGL context runs at a time (ADR 0040).
 */
export function viewsOnScreen(views: PaneViews, screen: PaneScreen): ShownViews {
  const shown = screen.sessions && !screen.subAgentView && screen.active;
  return {
    subAgents: shown ? (views.subAgents ?? null) : null,
    brain: shown && screen.brainPlace ? (views.brain ?? null) : null,
  };
}

/** The views of `layout` replaced; a layout without views is left out of the stored map. */
export function withViews(
  byLayout: PaneViewsByLayout,
  layout: LayoutId,
  views: PaneViews,
): PaneViewsByLayout {
  const keep = PANE_VIEWS.some((view) => views[view] !== undefined);
  const next: Partial<Record<LayoutId, PaneViews>> = {};
  for (const other of LAYOUT_IDS) {
    const stored = other === layout ? (keep ? views : undefined) : byLayout[other];
    if (stored !== undefined) next[other] = stored;
  }
  return next;
}

/** Reads the stored views; a layout whose views are broken or no longer fit starts without them. */
export function parsePaneViews(raw: unknown): PaneViewsByLayout {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const parsed: Partial<Record<LayoutId, PaneViews>> = {};
  for (const layout of LAYOUT_IDS) {
    if (layout === "single") continue;
    const value: unknown = Reflect.get(raw, layout);
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const views: Partial<Record<PaneView, number>> = {};
    for (const view of PANE_VIEWS) {
      const zone: unknown = Reflect.get(value, view);
      if (typeof zone === "number") views[view] = zone;
    }
    if (validViews(layout, views) && PANE_VIEWS.some((view) => views[view] !== undefined)) {
      parsed[layout] = views;
    }
  }
  return parsed;
}
