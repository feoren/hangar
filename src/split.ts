// Split view: which session sits in which pane (slot) of the snap layout (snapLayouts.ts; one
// pane per zone). Pure logic; the sessions reducer still decides which session is active, and the
// active session is always the focused pane. Panes that show a view instead of a session
// (paneContent.ts: sub-agents, second brain) are "blocked": they hold no session and never get
// the focus.

import { layoutForCount, zoneCount, type LayoutId } from "./snapLayouts";

/** Session ID per pane, `null` for an empty pane; `focus` is the pane with the active session. */
export interface SplitSlots {
  slots: readonly (number | null)[];
  focus: number;
}

export const EMPTY_SLOTS: SplitSlots = { slots: [null], focus: 0 };

/** No pane shows a view. */
export const NO_BLOCKED: ReadonlySet<number> = new Set();

/**
 * The panes open to sessions. Without any (which paneContent.ts never stores), every pane counts
 * as open, so the active session always has a pane.
 */
function openZones(count: number, blocked: ReadonlySet<number>): number[] {
  const all = Array.from({ length: count }, (_, zone) => zone);
  const open = all.filter((zone) => !blocked.has(zone));
  return open.length > 0 ? open : all;
}

/**
 * Fills every open pane from scratch: the active session first, then the others in sidebar
 * order. Used when the number of zones changes.
 */
export function fillSlots(
  layout: LayoutId,
  sessionIds: readonly number[],
  activeId: number | null,
  blocked: ReadonlySet<number> = NO_BLOCKED,
): SplitSlots {
  const count = zoneCount(layout);
  const order =
    activeId !== null && sessionIds.includes(activeId)
      ? [activeId, ...sessionIds.filter((id) => id !== activeId)]
      : [...sessionIds];
  const open = openZones(count, blocked);
  const slots: (number | null)[] = Array.from({ length: count }, () => null);
  open.forEach((zone, index) => {
    slots[zone] = order[index] ?? null;
  });
  return { slots, focus: open[0] ?? 0 };
}

/**
 * Brings the panes in line with the sessions after any change:
 * - a layout with another number of zones: fill again (`fillSlots`); one with the same number
 *   keeps every session in its pane;
 * - closed sessions leave their pane, and so do sessions in a pane that now shows a view;
 * - the active session, if visible, gets the focus; if hidden, it takes the first empty pane or,
 *   without one, replaces the session in the focused pane (like clicking it in the sidebar);
 * - empty panes take hidden sessions in sidebar order, so a pane stays empty only while there are
 *   fewer sessions than panes.
 * Returns the same object when nothing changes, so it can run on every render.
 */
export function reconcileSlots(
  current: SplitSlots,
  layout: LayoutId,
  sessionIds: readonly number[],
  activeId: number | null,
  blocked: ReadonlySet<number> = NO_BLOCKED,
): SplitSlots {
  const count = zoneCount(layout);
  if (current.slots.length !== count) return fillSlots(layout, sessionIds, activeId, blocked);
  const open = openZones(count, blocked);
  const isOpen = (zone: number) => open.includes(zone);
  const alive = new Set(sessionIds);
  const slots = current.slots.map((id, zone) =>
    id !== null && alive.has(id) && isOpen(zone) ? id : null,
  );
  let focus = Math.min(Math.max(current.focus, 0), slots.length - 1);
  if (!isOpen(focus)) focus = open[0] ?? 0;
  if (activeId !== null && alive.has(activeId)) {
    const visible = slots.indexOf(activeId);
    if (visible >= 0) {
      focus = visible;
    } else {
      const empty = open.find((zone) => slots[zone] === null);
      focus = empty ?? focus;
      slots[focus] = activeId;
    }
  }
  const shown = new Set(slots);
  const hidden = sessionIds.filter((id) => !shown.has(id));
  for (const zone of open) {
    if (hidden.length === 0) break;
    if (slots[zone] === null) slots[zone] = hidden.shift() ?? null;
  }
  return sameSlots(current, { slots, focus }) ? current : { slots, focus };
}

export function sameSlots(a: SplitSlots, b: SplitSlots): boolean {
  return (
    a.focus === b.focus &&
    a.slots.length === b.slots.length &&
    a.slots.every((id, index) => id === b.slots[index])
  );
}

/** Pane of this session, `null` when it is not visible. */
export function slotOf(split: SplitSlots, id: number): number | null {
  const index = split.slots.indexOf(id);
  return index < 0 ? null : index;
}

/**
 * The session to make active before the focused pane turns into a view: the one in the first
 * other pane that keeps a session, `null` when no other pane holds one (the active session then
 * moves to an empty pane, `reconcileSlots`).
 */
export function focusElsewhere(
  split: SplitSlots,
  zone: number,
  blocked: ReadonlySet<number> = NO_BLOCKED,
): number | null {
  for (let other = 0; other < split.slots.length; other += 1) {
    const id = split.slots[other];
    if (other !== zone && !blocked.has(other) && id !== null && id !== undefined) return id;
  }
  return null;
}

/**
 * Shows exactly these sessions (after "Send to several") in the smallest layout that fits them,
 * at most four. One session keeps the current layout. The first one gets the focus.
 */
export function showSessions(
  ids: readonly number[],
  layout: LayoutId,
): { layout: LayoutId; split: SplitSlots } {
  const unique = ids.filter((id, index) => ids.indexOf(id) === index).slice(0, 4);
  const next = unique.length <= 1 ? layout : layoutForCount(unique.length);
  const count = zoneCount(next);
  const slots = Array.from({ length: count }, (_, index) => unique[index] ?? null);
  return { layout: next, split: { slots, focus: 0 } };
}

/**
 * Puts a session into one zone of a layout (drop from the sidebar, layout picker, a pane's
 * chooser) and focuses it. The zone must be open; the caller frees it of its view first.
 * - Same number of zones as now: every other session stays in its pane; if the session was
 *   already visible, it swaps places with the zone's session.
 * - Another number: the zone gets the session, the other open zones take the sessions visible so
 *   far in their order.
 * Zones still empty then take hidden sessions in sidebar order, as in `reconcileSlots`.
 */
export function placeSession(
  current: SplitSlots,
  layout: LayoutId,
  zone: number,
  id: number,
  sessionIds: readonly number[],
  blocked: ReadonlySet<number> = NO_BLOCKED,
): SplitSlots {
  const count = zoneCount(layout);
  const target = Math.min(Math.max(Math.trunc(zone), 0), count - 1);
  const open = openZones(count, blocked).filter((other) => other !== target);
  const isOpen = (other: number) => other === target || open.includes(other);
  const alive = new Set(sessionIds);
  const kept = current.slots.map((other) => (other !== null && alive.has(other) ? other : null));
  let slots: (number | null)[];
  if (kept.length === count) {
    slots = kept.map((other, at) => (isOpen(at) ? other : null));
    const from = slots.indexOf(id);
    if (from >= 0) slots[from] = slots[target] ?? null;
    slots[target] = id;
  } else {
    const visible = kept.filter((other): other is number => other !== null && other !== id);
    slots = Array.from({ length: count }, () => null);
    slots[target] = id;
    for (const other of open) slots[other] = visible.shift() ?? null;
  }
  const shown = new Set(slots);
  const hidden = sessionIds.filter((other) => !shown.has(other));
  slots = slots.map((other, at) => other ?? (isOpen(at) ? (hidden.shift() ?? null) : null));
  return { slots, focus: target };
}
