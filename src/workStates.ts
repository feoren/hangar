// Work states (ADR 0046): a group of sessions remembered as one entry of "Recently opened", with
// what it takes to open it again as it was: per session the program, folder, title, marker,
// model and conversation, the tab order, the pane each one sat in and the link group (member
// names, lead, "Ask before pasting"). Remembered on its own when a link group is closed, or by
// the person ("Remember work state"). Kept by the backend for the main window alone
// (`work_states.rs`, mainStore.ts): an entry starts programs in folders and links agents, so a
// viewer that planted one could do what the person never chose. Invalid content yields an empty
// list. Pure: capturing, keeping, reading and planning the opening; App.tsx starts the sessions.

import { folderKey, folderName, samePath } from "./folders";
import {
  groupOf,
  leadOf,
  MAX_LINK_MEMBERS,
  templateLinkRequest,
  validMemberName,
  type LinkRole,
  type LinkState,
} from "./links";
import {
  isRecorded,
  parseRecentEntry,
  recentEntry,
  type RecentSession,
  type SessionSource,
} from "./recentlyOpened";
import { isLayoutId, zoneCount, type LayoutId } from "./snapLayouts";
import { normalizeCliSessionId } from "./workspace";

/** As the backend bounds them (`work_states.rs`). */
export const MAX_SESSIONS = 16;
export const MAX_NAME_CHARS = 60;
/** Entries the person asked for stay until removed; the ones made on their own are fewer. */
export const MANUAL_LIMIT = 20;
export const AUTO_LIMIT = 5;
/** `MAX_STATES` of the backend. */
export const KEEP_LIMIT = MANUAL_LIMIT + AUTO_LIMIT;
/** Shown at most in the sidebar, above the single sessions. */
export const SHOW_LIMIT = 3;
const MAX_TIME = Number.MAX_SAFE_INTEGER;

/** How an entry came to be: on its own when a link group was closed, or by the person. */
export type Origin = "auto" | "manual";

/** One session of an entry: a recently opened session without its time, plus its link part. */
export type StateSession = Omit<RecentSession, "closedAt"> & {
  /** Its name in the link group; only in an entry that links. */
  memberName?: string;
  /** It leads the link group. */
  lead?: true;
};

/** The snap layout and, per pane, the index of the session that sat in it. */
export interface Arrangement {
  layout: LayoutId;
  zones: (number | null)[];
  /** The pane with the active session. */
  focus: number;
}

export interface WorkState {
  /** `^[a-z0-9-]{1,40}$`, unique in the list. */
  id: string;
  /** The person's name for it; without one it is named after its folders (`workStateName`). */
  name?: string;
  origin: Origin;
  /** When it was remembered, milliseconds since the Unix epoch. */
  savedAt: number;
  /** In the order of the tabs. */
  sessions: StateSession[];
  /** Its agent sessions form a link group when it opens. */
  link?: true;
  askFirst?: true;
  arrangement?: Arrangement;
}

/** What remembering needs of an open session (`SessionView`). */
export interface CaptureSession extends SessionSource {
  id: number;
}

/** The link group to keep (`LinkGroup`): its members and "Ask before pasting". */
export interface CaptureGroup {
  askFirst: boolean;
  members: readonly { session: number; name: string; role: LinkRole }[];
}

/** The panes as they are (`SplitView`): the layout, the session in each pane, the focused pane. */
export interface CaptureArrangement {
  layout: LayoutId;
  slots: readonly (number | null)[];
  focus: number;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A name as the backend takes it: one line, not blank, at most MAX_NAME_CHARS; else `null`. */
function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (text === "" || CONTROL.test(text)) return null;
  return Array.from(text).slice(0, MAX_NAME_CHARS).join("");
}

function stateSession(entry: RecentSession): StateSession {
  return {
    profileId: entry.profileId,
    cwd: entry.cwd,
    title: entry.title,
    color: entry.color,
    emoji: entry.emoji,
    cliSessionId: entry.cliSessionId,
    ...(entry.model === undefined ? {} : { model: entry.model }),
    ...(entry.icon === undefined ? {} : { icon: entry.icon }),
  };
}

/**
 * The work state of `sessions` (in tab order) at `at`, without an id. Only sessions the recently
 * opened list would keep go in (not an update session, not a team or worktree session: they would
 * not come back), at most MAX_SESSIONS; fewer than two give `null`. `group`'s members among them
 * keep their link; the panes keep their order where the layout fits.
 */
export function captureWorkState(input: {
  sessions: readonly CaptureSession[];
  group: CaptureGroup | null;
  arrangement: CaptureArrangement | null;
  origin: Origin;
  at: number;
}): Omit<WorkState, "id"> | null {
  const kept: { id: number; session: StateSession }[] = [];
  const conversations = new Set<string>();
  for (const session of input.sessions) {
    if (kept.length >= MAX_SESSIONS) break;
    const entry = recentEntry(session, 0);
    if (entry === null) continue;
    // A conversation is resumed once: a second session with the same id starts afresh.
    const duplicate = entry.cliSessionId !== null && conversations.has(entry.cliSessionId);
    if (entry.cliSessionId !== null) conversations.add(entry.cliSessionId);
    kept.push({
      id: session.id,
      session: stateSession(duplicate ? { ...entry, cliSessionId: null } : entry),
    });
  }
  if (kept.length < 2 || !Number.isSafeInteger(input.at) || input.at < 0 || input.at > MAX_TIME) {
    return null;
  }
  const sessions = kept.map((entry) => entry.session);
  let link = false;
  const members = (input.group?.members ?? []).filter(
    (member, index, all) =>
      validMemberName(member.name) &&
      kept.some((entry) => entry.id === member.session) &&
      all.findIndex((other) => other.name === member.name) === index,
  );
  if (input.group !== null && members.length >= 2) {
    link = true;
    let lead = false;
    for (const member of members) {
      const at = kept.findIndex((entry) => entry.id === member.session);
      const session = sessions[at];
      if (session === undefined) continue;
      session.memberName = member.name;
      if (member.role === "lead" && !lead) {
        session.lead = true;
        lead = true;
      }
    }
  }
  const arrangement = arrangementOf(
    input.arrangement,
    kept.map((entry) => entry.id),
  );
  return {
    origin: input.origin,
    savedAt: input.at,
    sessions,
    ...(link ? { link: true as const } : {}),
    ...(link && input.group?.askFirst === true ? { askFirst: true as const } : {}),
    ...(arrangement === null ? {} : { arrangement }),
  };
}

function arrangementOf(
  panes: CaptureArrangement | null,
  ids: readonly number[],
): Arrangement | null {
  if (panes === null || panes.slots.length !== zoneCount(panes.layout)) return null;
  const zones = panes.slots.map((id) => {
    const at = id === null ? -1 : ids.indexOf(id);
    return at < 0 ? null : at;
  });
  const focus =
    zones[panes.focus] === null ? zones.findIndex((zone) => zone !== null) : panes.focus;
  return focus < 0 ? null : { layout: panes.layout, zones, focus };
}

/** What a session is, for comparing entries: its program and folder. */
function sessionKey(session: Pick<StateSession, "profileId" | "cwd">): string {
  return `${session.profileId}\u0000${folderKey(session.cwd)}`;
}

function counts(state: Pick<WorkState, "sessions">): Map<string, number> {
  const map = new Map<string, number>();
  for (const session of state.sessions) {
    const key = sessionKey(session);
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return map;
}

/** Whether `a` holds every session of `b` (the same program in the same folder, as often). */
function covers(a: Pick<WorkState, "sessions">, b: Pick<WorkState, "sessions">): boolean {
  const have = counts(a);
  return [...counts(b)].every(([key, count]) => (have.get(key) ?? 0) >= count);
}

function sameSessions(a: Pick<WorkState, "sessions">, b: Pick<WorkState, "sessions">): boolean {
  return a.sessions.length === b.sessions.length && covers(a, b);
}

function newId(taken: ReadonlySet<string>): string {
  for (let number = taken.size + 1; ; number += 1) {
    const candidate = `state-${String(number)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Newest first, the automatic ones cut to AUTO_LIMIT (the oldest go). */
function bounded(list: readonly WorkState[]): WorkState[] {
  let auto = 0;
  return list.filter((state) => state.origin !== "auto" || (auto += 1) <= AUTO_LIMIT);
}

/**
 * `draft` goes first. One for the same sessions replaces the older one, which keeps its id and
 * name, and stays one the person asked for if either was. An automatic one that an entry
 * already holds as a part of itself is not kept (closing the members of a group one by one
 * leaves the first, whole entry); an entry that a new one holds as a part of itself goes if it
 * was automatic. `full`: the person's own entries are at MANUAL_LIMIT and this would be a new one.
 */
export function rememberWorkState(
  list: readonly WorkState[],
  draft: Omit<WorkState, "id">,
): { list: WorkState[]; full: boolean } {
  const same = list.find((state) => sameSessions(state, draft));
  if (same === undefined) {
    if (draft.origin === "auto" && list.some((state) => covers(state, draft))) {
      return { list: [...list], full: false };
    }
    if (
      draft.origin === "manual" &&
      list.filter((s) => s.origin === "manual").length >= MANUAL_LIMIT
    ) {
      return { list: [...list], full: true };
    }
  }
  const rest = list.filter(
    (state) => state !== same && !(state.origin === "auto" && covers(draft, state)),
  );
  const id = same?.id ?? newId(new Set(list.map((state) => state.id)));
  const name = same?.name === undefined ? {} : { name: same.name };
  const origin: Origin = same?.origin === "manual" ? "manual" : draft.origin;
  return { list: bounded([{ ...draft, ...name, origin, id }, ...rest]), full: false };
}

export function removeWorkState(list: readonly WorkState[], id: string): WorkState[] {
  return list.filter((state) => state.id !== id);
}

/** Renames an entry; a blank name gives it its folder names back. */
export function renameWorkState(list: readonly WorkState[], id: string, name: string): WorkState[] {
  const clean = cleanName(name);
  return list.map((state) => {
    if (state.id !== id) return state;
    const next: WorkState = { ...state };
    delete next.name;
    return clean === null ? next : { ...next, name: clean };
  });
}

/** The name the sidebar shows: the person's, else the folders of its sessions ("app + web + 1"). */
export function workStateName(state: WorkState): string {
  if (state.name !== undefined) return state.name;
  const folders: string[] = [];
  for (const session of state.sessions) {
    const name = folderName(session.cwd);
    if (!folders.includes(name)) folders.push(name);
  }
  const shown = folders.slice(0, 2).join(" + ");
  return folders.length > 2 ? `${shown} + ${String(folders.length - 2)}` : shown;
}

/** A session that is open now, for matching. */
export interface OpenSession {
  id: number;
  profileId: string;
  cwd: string;
  cliSessionId?: string | null | undefined;
}

/** One session of an entry on its way back. */
export interface RestoreStep {
  index: number;
  session: StateSession;
  /** The open session that already is this one: used, not started a second time. */
  reuse: number | null;
  /**
   * How the start resumes: this conversation, the program's last one in the folder (only where
   * nothing else of the entry runs there, or two would resume the same), or fresh (`null`).
   */
  resume: { cliSessionId: string | null } | null;
}

/**
 * How `state` opens next to the sessions that are open: a session already running the same
 * conversation, or the same program in the same folder, is used instead of a second one.
 */
export function planRestore(state: WorkState, open: readonly OpenSession[]): RestoreStep[] {
  const taken = new Set<number>();
  const claim = (match: (session: OpenSession) => boolean): number | null => {
    const found = open.find((session) => !taken.has(session.id) && match(session));
    if (found === undefined) return null;
    taken.add(found.id);
    return found.id;
  };
  // Two passes: every conversation finds its own session first, so a step without an id (or with
  // another one) cannot take the session that holds a later step's conversation.
  const byConversation = state.sessions.map((session) => {
    const conversation = session.cliSessionId;
    return conversation === null
      ? null
      : claim((other) => normalizeCliSessionId(other.cliSessionId) === conversation);
  });
  const together = counts(state);
  return state.sessions.map((session, index) => {
    const conversation = session.cliSessionId;
    // By program and folder only a session that does not hold another known conversation: that
    // one is a different piece of work, and taking it would resume the wrong conversation.
    const reuse =
      byConversation[index] ??
      claim(
        (other) =>
          other.profileId === session.profileId &&
          samePath(other.cwd, session.cwd) &&
          (conversation === null || normalizeCliSessionId(other.cliSessionId) === null),
      );
    const alone = (together.get(sessionKey(session)) ?? 0) === 1;
    return {
      index,
      session,
      reuse,
      resume:
        conversation !== null
          ? { cliSessionId: conversation }
          : alone
            ? { cliSessionId: null }
            : null,
    };
  });
}

/** How the sessions an entry brought back join a link group (`planLink`). */
export type LinkPlan =
  | { kind: "none" }
  /** Not enough sessions can be linked (no send client, too few). */
  | { kind: "failed" }
  | { kind: "new"; ids: number[]; names: { session: number; name: string }[]; lead: number | null }
  /** A part of the old group still runs: the new sessions join it. */
  | {
      kind: "join";
      group: number;
      ids: number[];
      names: { session: number; name: string }[];
      lead: number | null;
    };

/**
 * What to do with the entry's link members (`linkMembersOf`) now that they run. A member that is
 * in a group already stays there. When such a group exists (the old one, still partly running),
 * the others join it with their remembered names, unless the group has the name or no room;
 * otherwise they form a new group, which needs two linkable sessions.
 */
export function planLink(
  members: readonly { id: number; memberName: string; role: LinkRole }[],
  live: LinkState,
): LinkPlan {
  const free = members.filter((member) => groupOf(live, member.id) === undefined);
  if (free.length === 0) return { kind: "none" };
  const counted = live.groups
    .map((group) => ({
      group,
      count: members.filter((member) => group.members.some((m) => m.session === member.id)).length,
    }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)[0];
  if (counted === undefined) {
    const request = templateLinkRequest(
      free.map((member) => ({ id: member.id, memberName: member.memberName, role: member.role })),
      live.sendable,
    );
    return request === null ? { kind: "failed" } : { kind: "new", ...request };
  }
  const { group } = counted;
  const room = MAX_LINK_MEMBERS - group.members.length;
  const linkable = free
    .filter((member) => live.sendable.has(member.id))
    .slice(0, Math.max(room, 0));
  if (linkable.length === 0) return { kind: "failed" };
  const taken = new Set(group.members.map((member) => member.name));
  const names: { session: number; name: string }[] = [];
  for (const member of linkable) {
    if (validMemberName(member.memberName) && !taken.has(member.memberName)) {
      taken.add(member.memberName);
      names.push({ session: member.id, name: member.memberName });
    }
  }
  const lead = leadOf(group) ?? linkable.find((member) => member.role === "lead")?.id ?? null;
  return { kind: "join", group: group.id, ids: linkable.map((member) => member.id), names, lead };
}

/** The panes of `state` with the sessions now running (`ids`, by the entry's session index). */
export function restoredArrangement(
  state: WorkState,
  ids: readonly (number | null)[],
): { layout: LayoutId; slots: (number | null)[]; focus: number } | null {
  const panes = state.arrangement;
  if (panes === undefined) return null;
  const slots = panes.zones.map((zone) => (zone === null ? null : (ids[zone] ?? null)));
  const focus = slots[panes.focus] === null ? slots.findIndex((id) => id !== null) : panes.focus;
  return focus < 0 ? null : { layout: panes.layout, slots, focus };
}

/** The sessions of `state` that join its link group, with their name and role. */
export function linkMembersOf(
  state: WorkState,
  ids: readonly (number | null)[],
): { id: number; memberName: string; role: LinkRole }[] {
  if (state.link !== true) return [];
  const members: { id: number; memberName: string; role: LinkRole }[] = [];
  state.sessions.slice(0, ids.length).forEach((session, index) => {
    const id = ids[index];
    if (id === null || id === undefined || session.memberName === undefined) return;
    members.push({
      id,
      memberName: session.memberName,
      role: session.lead === true ? "lead" : "member",
    });
  });
  return members.slice(0, MAX_LINK_MEMBERS);
}

/**
 * The entries the sidebar offers, at most SHOW_LIMIT: only what is not open. One is hidden while
 * every session of it runs already.
 */
export function shownWorkStates(
  list: readonly WorkState[],
  open: readonly OpenSession[],
): WorkState[] {
  return list
    .filter((state) => planRestore(state, open).some((step) => step.reuse === null))
    .slice(0, SHOW_LIMIT);
}

/** The sessions of the person's work worth remembering as one: recorded ones, two at least. */
export function rememberable(sessions: readonly SessionSource[]): boolean {
  return sessions.filter(isRecorded).length >= 2;
}

function optionalText(value: object, key: string): string | null | undefined {
  const field: unknown = Reflect.get(value, key) ?? null;
  return field === null ? null : typeof field === "string" ? field : undefined;
}

function parseSession(value: unknown): StateSession | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entry = parseRecentEntry({ ...value, closedAt: 0 });
  if (entry === null) return null;
  const memberName = optionalText(value, "memberName");
  const lead: unknown = Reflect.get(value, "lead");
  if (memberName === undefined || (memberName !== null && !validMemberName(memberName))) {
    return null;
  }
  if (lead !== undefined && typeof lead !== "boolean") return null;
  return {
    ...stateSession(entry),
    ...(memberName === null ? {} : { memberName }),
    ...(lead === true ? { lead: true as const } : {}),
  };
}

function parseArrangement(value: unknown, sessions: number): Arrangement | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const layout: unknown = Reflect.get(value, "layout");
  const zones: unknown = Reflect.get(value, "zones");
  const focus: unknown = Reflect.get(value, "focus");
  if (!isLayoutId(layout) || !Array.isArray(zones) || zones.length !== zoneCount(layout)) {
    return null;
  }
  const seen = new Set<number>();
  const placed: (number | null)[] = [];
  for (const item of zones) {
    const zone: unknown = item;
    if (zone === null) {
      placed.push(null);
      continue;
    }
    if (typeof zone !== "number" || !Number.isInteger(zone) || zone < 0 || zone >= sessions) {
      return null;
    }
    if (seen.has(zone)) return null;
    seen.add(zone);
    placed.push(zone);
  }
  if (typeof focus !== "number" || !Number.isInteger(focus) || focus < 0 || focus >= zones.length) {
    return null;
  }
  return { layout, zones: placed, focus };
}

function parseState(value: unknown): WorkState | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const id: unknown = Reflect.get(value, "id");
  const origin: unknown = Reflect.get(value, "origin");
  const savedAt: unknown = Reflect.get(value, "savedAt");
  const list: unknown = Reflect.get(value, "sessions");
  const name: unknown = Reflect.get(value, "name");
  if (typeof id !== "string" || !/^[a-z0-9-]{1,40}$/.test(id)) return null;
  if (origin !== "auto" && origin !== "manual") return null;
  if (typeof savedAt !== "number" || !Number.isSafeInteger(savedAt) || savedAt < 0) return null;
  if (!Array.isArray(list) || list.length < 2 || list.length > MAX_SESSIONS) return null;
  if (name !== undefined && name !== null && cleanName(name) !== name) return null;
  const sessions = list.map(parseSession);
  if (sessions.some((session) => session === null)) return null;
  const kept = sessions.filter((session): session is StateSession => session !== null);
  const names = kept.flatMap((session) => session.memberName ?? []);
  const leads = kept.filter((session) => session.lead === true).length;
  const ids = kept.flatMap((session) => session.cliSessionId ?? []);
  const link = Reflect.get(value, "link") === true;
  const askFirst = Reflect.get(value, "askFirst") === true;
  if (new Set(names).size !== names.length || leads > 1 || new Set(ids).size !== ids.length) {
    return null;
  }
  if ((names.length > 0 || leads > 0 || askFirst) && !link) return null;
  const arrangement = parseArrangement(Reflect.get(value, "arrangement"), kept.length);
  if (arrangement === null) return null;
  return {
    id,
    ...(typeof name === "string" ? { name } : {}),
    origin,
    savedAt,
    sessions: kept,
    ...(link ? { link: true as const } : {}),
    ...(askFirst ? { askFirst: true as const } : {}),
    ...(arrangement === undefined ? {} : { arrangement }),
  };
}

/**
 * The list the backend answered. Anything malformed, one bad entry, an id twice or too many
 * entries gives an empty list, as the backend reads a file like that.
 */
export function parseWorkStates(value: unknown): WorkState[] {
  if (!Array.isArray(value) || value.length > KEEP_LIMIT) return [];
  const states: WorkState[] = [];
  for (const item of value) {
    const state = parseState(item);
    if (state === null || states.some((other) => other.id === state.id)) return [];
    states.push(state);
  }
  return states;
}
