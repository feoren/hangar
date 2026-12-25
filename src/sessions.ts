// Sidebar state: which sessions exist and which one is visible.
// A pure reducer, so the logic can be tested without UI and without backend.

import type { Profile, SessionInfo, SessionModel, Worktree } from "./api";
import { hasMarker, type Marker } from "./marker";
import {
  agentGroupOrder,
  gatherMembers,
  groupedOrder,
  type SessionGrouping,
} from "./sessionGroups";

/** A session as the UI shows it: backend data plus flags of our own. */
export interface SessionView extends SessionInfo {
  /** The user chose "End process"; the exit that follows is not a crash. */
  stoppedByUser?: boolean;
  /** Slot in the saved workspace; only set when restoring. */
  restoreOrder?: number;
  /** Color and emoji chosen by the user; kept across rename and restart. */
  marker?: Marker;
  /** Pinned to the top of its sidebar group (ADR 0042); kept across rename and restart. */
  pinned?: boolean;
  /** The session's own git worktree; removed when the session is closed. */
  worktree?: Worktree;
}

export interface SessionsState {
  sessions: SessionView[];
  activeId: number | null;
  /** How the sidebar groups the list (sessionGroups.ts); missing: by program. */
  grouping?: SessionGrouping;
}

export type SessionsAction =
  | { type: "added"; session: SessionInfo; worktree?: Worktree }
  /**
   * A restored session at its saved slot, even if it finishes sooner or later than the others.
   * Becomes active only if no session is active yet.
   */
  | {
      type: "restored";
      session: SessionInfo;
      order: number;
      marker?: Marker;
      pinned?: boolean;
      worktree?: Worktree;
    }
  | { type: "stopRequested"; id: number }
  | { type: "stopFailed"; id: number }
  | { type: "updated"; session: SessionInfo }
  /** The same session with a new ID at the same spot (placeholder after a successful start). */
  | { type: "replaced"; oldId: number; session: SessionInfo }
  | { type: "exited"; id: number; code: number | null }
  /**
   * Resuming failed and the backend started the session normally (`resumeFallback`): the
   * conversation id and the sub-agent flag it sent replace the old ones.
   */
  | { type: "fellBack"; id: number; cliSessionId: string | null; subAgents: boolean }
  /** The program went on to another conversation in the same process (`/clear`, `/resume`). */
  | { type: "conversationChanged"; id: number; cliSessionId: string | null; subAgents: boolean }
  | { type: "removed"; id: number }
  | { type: "activated"; id: number }
  /** New marker; no color and no emoji removes it. */
  | { type: "marked"; id: number; marker: Marker }
  /** Pins the session to the top of its group, or releases it; the list follows. */
  | { type: "pinned"; id: number; pinned: boolean }
  | { type: "cycled"; step: 1 | -1 }
  /** Dragged or moved by keyboard in the sidebar: the session now sits at `index`. */
  | { type: "moved"; id: number; index: number }
  /**
   * A link group formed or grew: its members move together in each sidebar group, at the place of
   * the topmost one (sessionGroups.ts `gatherMembers`), so they share one box.
   */
  | { type: "gathered"; ids: readonly number[] }
  /** The sidebar groups by program or by project now; the list follows that grouping. */
  | { type: "regrouped"; by: SessionGrouping };

export const initialSessions: SessionsState = { sessions: [], activeId: null };

export function sessionsReducer(state: SessionsState, action: SessionsAction): SessionsState {
  switch (action.type) {
    case "added": {
      if (state.sessions.some((s) => s.id === action.session.id)) return state;
      const view = withWorktree({ ...action.session }, action.worktree);
      return {
        ...state,
        sessions: groupedOrder([...state.sessions, view], state.grouping),
        activeId: action.session.id,
      };
    }
    case "restored": {
      if (state.sessions.some((s) => s.id === action.session.id)) return state;
      const view: SessionView = withWorktree(
        withPinned(
          withMarker({ ...action.session, restoreOrder: action.order }, action.marker),
          action.pinned,
        ),
        action.worktree,
      );
      // Restored sessions in their remembered slot order, newly started ones (no slot) after
      // them, then grouped. Grouping the slot order (not the list as it grew) keeps the result
      // independent of the order the sessions arrive in, also for slots saved ungrouped.
      const slot = (s: SessionView) => s.restoreOrder ?? Number.POSITIVE_INFINITY;
      const bySlot = [...state.sessions, view].sort((a, b) => slot(a) - slot(b));
      return {
        ...state,
        sessions: groupedOrder(bySlot, state.grouping),
        activeId: state.activeId ?? view.id,
      };
    }
    case "stopRequested":
      return mark(state, action.id, true);
    case "stopFailed":
      return mark(state, action.id, false);
    case "updated":
      return {
        ...state,
        // A new working folder can move the session to another project group.
        sessions: groupedOrder(
          state.sessions.map((s) => (s.id === action.session.id ? keep(s, action.session) : s)),
          state.grouping,
        ),
      };
    case "replaced": {
      if (!state.sessions.some((s) => s.id === action.oldId)) return state;
      if (state.sessions.some((s) => s.id === action.session.id)) return state;
      return {
        // The slot stays, or a session restored later would sort in wrongly; "ended by you"
        // no longer applies to the new process.
        sessions: state.sessions.map((s) =>
          s.id === action.oldId
            ? withWorktree(
                withPinned(
                  withMarker(withOrder({ ...action.session }, s.restoreOrder), s.marker),
                  s.pinned,
                ),
                s.worktree,
              )
            : s,
        ),
        activeId: state.activeId === action.oldId ? action.session.id : state.activeId,
      };
    }
    case "exited":
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.id ? { ...s, status: "exited", exitCode: action.code } : s,
        ),
      };
    case "fellBack": {
      const session = state.sessions.find((s) => s.id === action.id);
      if (!session) return state;
      if (
        session.cliSessionId === action.cliSessionId &&
        session.subAgents === action.subAgents &&
        session.resumed !== true
      ) {
        return state;
      }
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.id
            ? {
                ...s,
                cliSessionId: action.cliSessionId,
                subAgents: action.subAgents,
                resumed: false,
              }
            : s,
        ),
      };
    }
    case "conversationChanged":
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.id
            ? { ...s, cliSessionId: action.cliSessionId, subAgents: action.subAgents }
            : s,
        ),
      };
    case "removed": {
      const index = state.sessions.findIndex((s) => s.id === action.id);
      if (index < 0) return state;
      const sessions = state.sessions.filter((s) => s.id !== action.id);
      if (state.activeId !== action.id) return { ...state, sessions };
      // The neighbouring session takes over: the next one, otherwise the previous one.
      const neighbour = sessions[index] ?? sessions[index - 1];
      return { ...state, sessions, activeId: neighbour?.id ?? null };
    }
    case "marked": {
      const session = state.sessions.find((s) => s.id === action.id);
      if (!session) return state;
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.id ? withMarker(s, action.marker) : s,
        ),
      };
    }
    case "pinned": {
      const session = state.sessions.find((s) => s.id === action.id);
      if (!session || (session.pinned === true) === action.pinned) return state;
      return {
        ...state,
        sessions: groupedOrder(
          state.sessions.map((s) => (s.id === action.id ? withPinned(s, action.pinned) : s)),
          state.grouping,
        ),
      };
    }
    case "activated":
      if (!state.sessions.some((s) => s.id === action.id)) return state;
      return { ...state, activeId: action.id };
    case "cycled": {
      const count = state.sessions.length;
      if (count === 0) return state;
      const current = state.sessions.findIndex((s) => s.id === state.activeId);
      const next = (((current < 0 ? 0 : current + action.step) % count) + count) % count;
      return { ...state, activeId: state.sessions[next]?.id ?? null };
    }
    case "moved": {
      const sessions = moveItem(state.sessions, action.id, action.index);
      if (sessions === null) return state;
      // Across the group border the session stays in its own group (sessionGroups.ts), and the
      // agent groups keep their order: a lone session moved to the top must not pull its whole
      // group up with it.
      const grouped = groupedOrder(sessions, state.grouping);
      const before = agentGroupOrder(state.sessions, state.grouping);
      if (agentGroupOrder(grouped, state.grouping).some((key, index) => key !== before[index])) {
        return state;
      }
      return grouped.every((s, index) => s === state.sessions[index])
        ? state
        : { ...state, sessions: grouped };
    }
    case "gathered": {
      // Grouped again: pinned sessions keep the top of their group, also inside a link box.
      const sessions = groupedOrder(
        gatherMembers(state.sessions, action.ids, state.grouping),
        state.grouping,
      );
      return sessions === state.sessions ? state : { ...state, sessions };
    }
    case "regrouped": {
      // A stable partition: within each new group the sessions keep the order they had.
      const sessions = groupedOrder(state.sessions, action.by);
      if ((state.grouping ?? "program") === action.by && sessions === state.sessions) return state;
      return { ...state, sessions, grouping: action.by };
    }
  }
}

/**
 * Moves the item with this ID so that it ends up at `index` (clamped to the list). `null` when
 * nothing moves (unknown ID, same place).
 */
export function moveItem<T extends { id: number }>(
  items: readonly T[],
  id: number,
  index: number,
): T[] | null {
  const from = items.findIndex((item) => item.id === id);
  const item = items[from];
  if (item === undefined) return null;
  const to = Math.min(Math.max(Math.trunc(index), 0), items.length - 1);
  if (to === from) return null;
  const rest = items.filter((other) => other.id !== id);
  return [...rest.slice(0, to), item, ...rest.slice(to)];
}

function mark(state: SessionsState, id: number, stoppedByUser: boolean): SessionsState {
  const session = state.sessions.find((s) => s.id === id);
  if (!session || (session.stoppedByUser ?? false) === stoppedByUser) return state;
  return {
    ...state,
    sessions: state.sessions.map((s) => (s.id === id ? { ...s, stoppedByUser } : s)),
  };
}

/**
 * New backend data, our own flags stay: the slot always, "ended by you" only while the session
 * stays exited (rename yes, restart no).
 */
function keep(previous: SessionView, next: SessionInfo): SessionView {
  const view = withWorktree(
    withPinned(
      withMarker(withOrder({ ...next }, previous.restoreOrder), previous.marker),
      previous.pinned,
    ),
    previous.worktree,
  );
  if (previous.stoppedByUser === true && next.status === "exited") view.stoppedByUser = true;
  return view;
}

/** Sets or removes the marker; an empty one is not stored. */
function withMarker(view: SessionView, marker: Marker | undefined): SessionView {
  const next = { ...view };
  if (hasMarker(marker)) next.marker = marker;
  else delete next.marker;
  return next;
}

/** Sets or removes the pin; an unpinned session carries no field. */
function withPinned(view: SessionView, pinned: boolean | undefined): SessionView {
  const next = { ...view };
  if (pinned === true) next.pinned = true;
  else delete next.pinned;
  return next;
}

function withWorktree(view: SessionView, worktree: Worktree | undefined): SessionView {
  if (worktree !== undefined) view.worktree = worktree;
  return view;
}

function withOrder(view: SessionView, order: number | undefined): SessionView {
  if (order !== undefined) view.restoreOrder = order;
  return view;
}

/**
 * Name for a new session: the program name, or if that is taken, the name with the smallest free
 * number from 2 ("PowerShell 7 (2)"). Case does not matter, nor does surrounding whitespace.
 */
export function numberedTitle(base: string, existing: readonly string[]): string {
  const taken = new Set(existing.map((title) => title.trim().toLocaleLowerCase()));
  if (!taken.has(base.trim().toLocaleLowerCase())) return base;
  for (let number = 2; ; number += 1) {
    const title = `${base} (${String(number)})`;
    if (!taken.has(title.toLocaleLowerCase())) return title;
  }
}

/**
 * Running update session for this program, otherwise `null`. A second update next to it (double
 * click, sidebar and Settings) would work on the same files; the running one is shown instead.
 */
export function runningUpdateId(
  sessions: readonly Pick<SessionInfo, "id" | "profileId" | "kind" | "status">[],
  profileId: string,
): number | null {
  const found = sessions.find(
    (s) => s.kind === "update" && s.profileId === profileId && s.status !== "exited",
  );
  return found?.id ?? null;
}

/**
 * A program that can resume was asked to, with a chosen model, and started fresh all the same:
 * Kimi Code would leave the chosen model on a resume (ADR 0022). The session has to say so, since
 * the earlier conversation may still stand above it.
 */
export function startedFresh(
  info: Pick<SessionInfo, "resumed">,
  model: SessionModel | null,
  profile: Pick<Profile, "resumeArgs"> | undefined,
): boolean {
  return info.resumed !== true && model !== null && (profile?.resumeArgs?.length ?? 0) > 0;
}

/** Running backend sessions that the UI does not know about (after a reload). */
export function backgroundSessions(
  running: readonly SessionInfo[],
  knownIds: ReadonlySet<number>,
): SessionInfo[] {
  return running.filter((session) => session.status !== "exited" && !knownIds.has(session.id));
}
