// Workspace for restoring after a restart: which sessions were open in which order and which
// one was active and the message queued for each, plus trimming the saved scrollback.
// Pure logic without backend; contract: docs/wiki/pages/syntheses/session-restore.md.

import type { SessionKind, SessionModel, Worktree } from "./api";
import { parseSessionModel } from "./localLlm";
import { normalizeMarkerColor, storedEmoji, storedIcon } from "./marker";
import { cleanQueuedText } from "./messageQueue";
import { parseStoredRecap, type StoredRecap } from "./sessionRecap";
import { validAgentName } from "./subAgentLibrary";
import { parseWorktree } from "./worktree";

export const WORKSPACE_VERSION = 1;
/** Backend limit for one scrollback (UTF-8). Leaves some room for the separator line on load. */
export const MAX_SCROLLBACK_BYTES = 2 * 1024 * 1024 - 4096;
/** Backend limit for the number of sessions. */
const MAX_SESSIONS = 512;

export interface SavedSession {
  /** UUID, lowercase; stays the same across restarts (unlike the session ID). */
  key: string;
  profileId: string;
  cwd: string;
  title: string;
  /** Position in the sidebar, starting at 0. */
  order: number;
  /** Session marker (marker.ts): `#rrggbb` lowercase, or `null`. */
  color: string | null;
  /** Session marker: 1 to 16 bytes UTF-8, or `null` (never an empty string). */
  emoji: string | null;
  /**
   * Session marker: the id of a line icon (markerIcons.tsx). Left out without one, so older files
   * read as before; an id this version does not know is dropped on reading.
   */
  icon?: string;
  /** The session's own git worktree, or `null`. */
  worktree: Worktree | null;
  /**
   * Conversation id of the agent CLI (lowercase UUID, unique across entries), passed to
   * `create_session` on restore so the session resumes its own conversation. `null` for older
   * files and programs without one.
   */
  cliSessionId: string | null;
  /** The sub-agent definition the session runs as, started as that one again; else `null`. */
  subAgent: string | null;
  /**
   * The model chosen at the start (ADR 0022), started with it again. Left out without one, so a
   * workspace without models reads as before.
   */
  model?: SessionModel;
  /**
   * The message queued for the session (messageQueue.ts), as it is queued: not blank, at most
   * MAX_QUEUED_CHARS; else `null`. Comes back disarmed after a restart.
   */
  queuedMessage: string | null;
  /**
   * When Hangar sends the queued message on its own (the start at a limit reset, ADR 0029), epoch
   * milliseconds; only with a `queuedMessage`, left out without one, so the file reads as before.
   */
  queuedStartAt?: number;
  /**
   * "Where was I?" (ADR 0030): the last task, a question open at the last save and the newest
   * test run, shown again after a restart. Left out without one, so older files read as before.
   */
  recap?: StoredRecap;
  /**
   * The session is pinned to the top of its sidebar group (ADR 0042). Left out when not pinned,
   * so older files read as before.
   */
  pinned?: true;
}

export interface Workspace {
  version: typeof WORKSPACE_VERSION;
  sessions: SavedSession[];
  activeKey: string | null;
}

export const EMPTY_WORKSPACE: Workspace = {
  version: WORKSPACE_VERSION,
  sessions: [],
  activeKey: null,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionKey(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function newSessionKey(): string {
  return crypto.randomUUID();
}

export interface SessionEntry {
  key: string;
  profileId: string;
  cwd: string;
  title: string;
  /** Update sessions (`kind: "update"`) never go into the workspace. */
  kind?: SessionKind | undefined;
  color?: string | null | undefined;
  emoji?: string | null | undefined;
  icon?: string | null | undefined;
  worktree?: Worktree | null | undefined;
  cliSessionId?: string | null | undefined;
  subAgent?: string | null | undefined;
  model?: SessionModel | null | undefined;
  queuedMessage?: string | null | undefined;
  queuedStartAt?: number | null | undefined;
  recap?: StoredRecap | null | undefined;
  pinned?: boolean | null | undefined;
}

/** A queued message as the backend stores it: cleaned like the editor does, blank is `null`. */
export function storedQueuedMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = cleanQueuedText(value);
  return clean.trim() === "" ? null : clean;
}

/** The backend's bound for a start time: before the year 3000 (`persist.rs` `MAX_QUEUED_START_AT`). */
const MAX_START_AT = 32_503_680_000_000;

/** The `queuedStartAt` field of a saved session: present only with a message and a valid time. */
function startField(message: string | null, value: unknown): { queuedStartAt?: number } {
  return message !== null &&
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_START_AT
    ? { queuedStartAt: value }
    : {};
}

/** The start times of the workspace's timed messages, by session key. */
export function queuedStartsOf(workspace: Workspace): Map<string, number> {
  const starts = new Map<string, number>();
  for (const session of workspace.sessions) {
    if (session.queuedStartAt !== undefined) starts.set(session.key, session.queuedStartAt);
  }
  return starts;
}

/** The queued messages of the workspace's sessions, by session key. */
export function queuedMessagesOf(workspace: Workspace): Map<string, string> {
  const messages = new Map<string, string>();
  for (const session of workspace.sessions) {
    if (session.queuedMessage !== null) messages.set(session.key, session.queuedMessage);
  }
  return messages;
}

/**
 * Gives the sessions without a queued message the one `entries` holds for their key (texts kept
 * elsewhere by an older Hangar); a message the workspace has already stays. Keys of sessions the
 * workspace does not know are dropped: their message would never be sent.
 */
export function withQueuedMessages(
  workspace: Workspace,
  entries: Readonly<Record<string, string>>,
): Workspace {
  const byKey = new Map(Object.entries(entries).map(([key, text]) => [key.toLowerCase(), text]));
  const sessions = workspace.sessions.map((session) => {
    const text = storedQueuedMessage(byKey.get(session.key));
    return session.queuedMessage !== null || text === null
      ? session
      : { ...session, queuedMessage: text };
  });
  const changed = sessions.some((session, index) => session !== workspace.sessions[index]);
  return changed ? { ...workspace, sessions } : workspace;
}

/** A conversation id as the backend accepts it: a UUID, stored in lower case; else `null`. */
export function normalizeCliSessionId(value: unknown): string | null {
  return isSessionKey(value) ? value.toLowerCase() : null;
}

/** Started again on restore. An update after a restart would come as a surprise. */
export function restorable(entry: { kind?: SessionKind | undefined }): boolean {
  return entry.kind !== "update";
}

/**
 * Builds the workspace from the sessions in sidebar order. Entries the backend would reject
 * (invalid or duplicate key, empty profile ID) are dropped, so a single broken session does
 * not prevent saving all the others. A conversation id that is invalid or already taken by an
 * earlier entry is left out (the backend refuses duplicates), so only that one session starts a
 * fresh conversation on restore. Update sessions are dropped as well; if one of them was
 * active, the workspace records no active session.
 */
export function buildWorkspace(
  entries: readonly SessionEntry[],
  activeKey: string | null,
): Workspace {
  const seen = new Set<string>();
  const conversations = new Set<string>();
  const sessions: SavedSession[] = [];
  for (const entry of entries) {
    if (sessions.length >= MAX_SESSIONS) break;
    if (!restorable(entry)) continue;
    if (!isSessionKey(entry.key) || entry.profileId.trim() === "") continue;
    const key = entry.key.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const queuedMessage = storedQueuedMessage(entry.queuedMessage);
    let cliSessionId = normalizeCliSessionId(entry.cliSessionId);
    if (cliSessionId !== null) {
      if (conversations.has(cliSessionId)) cliSessionId = null;
      else conversations.add(cliSessionId);
    }
    sessions.push({
      key,
      profileId: entry.profileId,
      cwd: entry.cwd,
      title: entry.title,
      order: sessions.length,
      color: normalizeMarkerColor(entry.color),
      emoji: storedEmoji(entry.emoji),
      ...iconField(entry.icon),
      worktree: parseWorktree(entry.worktree ?? null),
      cliSessionId,
      subAgent: validAgentName(entry.subAgent) ? entry.subAgent : null,
      ...modelField(entry.model),
      queuedMessage,
      ...startField(queuedMessage, entry.queuedStartAt),
      ...recapField(entry.recap),
      ...pinnedField(entry.pinned),
    });
  }
  const active = activeKey?.toLowerCase() ?? null;
  return {
    version: WORKSPACE_VERSION,
    sessions,
    activeKey: active !== null && seen.has(active) ? active : null,
  };
}

/** The `icon` field of a saved session: present only for an icon this version knows. */
function iconField(value: unknown): { icon?: string } {
  const icon = storedIcon(value);
  return icon === null ? {} : { icon };
}

/** The `pinned` field of a saved session: present only for a pinned one (`true` exactly). */
function pinnedField(value: unknown): { pinned?: true } {
  return value === true ? { pinned: true } : {};
}

/** The `recap` field of a saved session: present only with something to recall. */
function recapField(value: unknown): { recap?: StoredRecap } {
  const recap = parseStoredRecap(value);
  return recap === null ? {} : { recap };
}

/** The `model` field of a saved session: present only with a valid choice. */
function modelField(value: unknown): { model?: SessionModel } {
  const model = parseSessionModel(value);
  return model === null ? {} : { model };
}

function savedSession(value: unknown): SavedSession | null {
  if (typeof value !== "object" || value === null) return null;
  const field = (name: string): unknown => (name in value ? Reflect.get(value, name) : undefined);
  const key = field("key");
  const profileId = field("profileId");
  const cwd = field("cwd");
  const title = field("title");
  const order = field("order");
  if (!isSessionKey(key)) return null;
  if (typeof profileId !== "string" || profileId.trim() === "") return null;
  if (typeof cwd !== "string" || typeof title !== "string") return null;
  if (typeof order !== "number" || !Number.isInteger(order) || order < 0) return null;
  // Older files have no marker; invalid values are dropped instead of losing the session.
  const color = normalizeMarkerColor(field("color"));
  const emoji = storedEmoji(field("emoji"));
  const worktree = parseWorktree(field("worktree"));
  // Missing before 0.3.0; an invalid id only costs the exact resume, not the session.
  const cliSessionId = normalizeCliSessionId(field("cliSessionId"));
  // Missing before 0.9.0; an invalid name only costs the agent, not the session.
  const subAgent = field("subAgent");
  const queuedMessage = storedQueuedMessage(field("queuedMessage"));
  return {
    key: key.toLowerCase(),
    profileId,
    cwd,
    title,
    order,
    color,
    emoji,
    ...iconField(field("icon")),
    worktree,
    cliSessionId,
    subAgent: validAgentName(subAgent) ? subAgent : null,
    // Missing before 0.17.0; an invalid choice only costs the model, not the session.
    ...modelField(field("model")),
    // Missing before 0.14.0; a malformed message only costs the message.
    queuedMessage,
    // Missing before 0.18.0; a malformed time only costs the timing, not the message.
    ...startField(queuedMessage, field("queuedStartAt")),
    // Missing before 0.18.0; a broken part only costs that part.
    ...recapField(field("recap")),
    // Missing before 0.21.0; anything but `true` only costs the pin.
    ...pinnedField(field("pinned")),
  };
}

/**
 * Validates the response of `load_workspace`. Returns the sessions sorted by `order` and
 * renumbered; invalid entries and duplicate keys are dropped. `null` means there is nothing
 * to restore.
 */
export function parseWorkspace(value: unknown): Workspace | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const version: unknown = "version" in value ? value.version : undefined;
  const list: unknown = "sessions" in value ? value.sessions : undefined;
  const active: unknown = "activeKey" in value ? value.activeKey : null;
  if (version !== WORKSPACE_VERSION || !Array.isArray(list)) return null;
  const sessions = list
    .map(savedSession)
    .filter((session): session is SavedSession => session !== null)
    .sort((a, b) => a.order - b.order);
  return buildWorkspace(sessions, isSessionKey(active) ? active : null);
}

/**
 * Workspace to save when the UI was reloaded and the backend still has sessions from before
 * that the UI cannot show: the saved state stays at the front, new sessions go after it.
 * That way a save after the reload overwrites nothing.
 */
export function mergeWorkspace(current: Workspace, remembered: Workspace | null): Workspace {
  if (remembered === null || remembered.sessions.length === 0) return current;
  return buildWorkspace(
    [...remembered.sessions, ...current.sessions],
    current.activeKey ?? remembered.activeKey,
  );
}

/** Enough to decide whether a session's scrollback gets saved now. */
export interface ScrollbackCandidate {
  /** New output since the last save. */
  dirty: boolean;
  /** Time of the last output (ms, same clock as `now`). */
  lastOutputAt: number;
}

/**
 * Periodic saving only takes sessions that have been quiet for `quietMs`: a session printing a
 * lot will have new output again right away, and serializing costs several milliseconds each.
 * `force` (quit, update) takes every changed session.
 */
export function scrollbackDue(
  candidate: ScrollbackCandidate,
  now: number,
  quietMs: number,
  force: boolean,
): boolean {
  return candidate.dirty && (force || now - candidate.lastOutputAt >= quietMs);
}

export function sameWorkspace(a: Workspace, b: Workspace): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const encoder = new TextEncoder();

export function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

/**
 * Trims a serialized scrollback from the front to at most `maxBytes` (UTF-8). It cuts only at
 * line ends so no escape sequence or character breaks in the middle; the rest starts with a
 * color reset, because the color setting that was cut off would otherwise be missing.
 */
export function trimScrollback(text: string, maxBytes: number = MAX_SCROLLBACK_BYTES): string {
  if (utf8Length(text) <= maxBytes) return text;
  const reset = "\x1b[0m";
  const lines = text.split("\n");
  let total = utf8Length(reset);
  let start = lines.length;
  // Take as many whole lines from the end as fit (+1 for the line break).
  while (start > 0) {
    const line = lines[start - 1] ?? "";
    const size = utf8Length(line) + (start < lines.length ? 1 : 0);
    if (total + size > maxBytes) break;
    total += size;
    start -= 1;
  }
  if (start === lines.length) return "";
  return reset + lines.slice(start).join("\n");
}
