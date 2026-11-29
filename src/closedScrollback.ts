// The text of closed sessions for the search across sessions (ADR 0034). When a session closes or
// its program ends, its buffer is joined into plain lines here and handed to the backend
// (`closed_scrollback.rs`), which cleans, masks and keeps it. Pure: the terminal hands in its rows,
// and the backend's answers are checked here, so nothing unchecked reaches the dialog.

import { lineEndingAt, type RowSource } from "./sessionSearch";
import {
  parseRecentSessions,
  recentEntry,
  type RecentSession,
  type SessionSource,
} from "./recentlyOpened";
import { normalizeCliSessionId } from "./workspace";

/** Text sent per session at most, as the backend keeps it (`MAX_ENTRY_BYTES`). */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
/** Hits asked for at most, as the backend caps them (`SEARCH_LIMIT`). */
export const CLOSED_SEARCH_LIMIT = 200;

/** UTF-8 length of a string, without encoding it. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    // Each half of a surrogate pair counts two of the pair's four bytes.
    else if (unit >= 0xd800 && unit <= 0xdfff) bytes += 2;
    else bytes += 3;
  }
  return bytes;
}

/**
 * The buffer as the lines the program wrote (soft wraps joined, trailing spaces and blank lines at
 * the end dropped), the newest that fit `maxBytes` with their newlines. Read from the end, so a
 * long scrollback costs only what is kept.
 */
export function plainText(source: RowSource, maxBytes: number = MAX_TEXT_BYTES): string {
  const lines: string[] = [];
  let bytes = 0;
  let end = source.length - 1;
  let trailing = true;
  while (end >= 0) {
    const line = lineEndingAt(source, end);
    if (line === null) break;
    end = line.row - 1;
    if (trailing && line.text.trim() === "") continue;
    trailing = false;
    const size = utf8Length(line.text) + 1;
    if (bytes + size > maxBytes) break;
    bytes += size;
    lines.push(line.text);
  }
  lines.reverse();
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** What the backend is told about a closed session (`EntryInput`). */
export interface ClosedInput {
  key: string;
  title: string;
  cwd: string;
  profileId: string;
  /** What "Reopen session" starts; `null` for sessions that are not reopened. */
  reopen: RecentSession | null;
}

/**
 * What the backend is told about a session that closed or ended: `null` for update sessions,
 * which are Hangar's own and not worth finding again. The reopen is the recently opened entry,
 * so sessions that list does not take (team, worktree, sub-agent) are not reopened either.
 */
export function closedInput(key: string, session: SessionSource, now: number): ClosedInput | null {
  if (session.kind === "update") return null;
  return {
    key,
    title: session.title,
    cwd: session.cwd,
    profileId: session.profileId,
    reopen: recentEntry(session, now),
  };
}

/**
 * The reopen a closed entry offers: none while an open session holds its conversation, since a
 * second start would resume one conversation twice (the rule of `shownRecent`). The kept text
 * stays searchable after a reopen, so this is asked each time the view opens.
 */
export function offeredReopen(
  reopen: RecentSession | null,
  sessions: readonly { cliSessionId?: string | null | undefined }[],
): RecentSession | null {
  if (reopen === null || reopen.cliSessionId === null) return reopen;
  const held = sessions.some(
    (session) => normalizeCliSessionId(session.cliSessionId) === reopen.cliSessionId,
  );
  return held ? null : reopen;
}

export interface ClosedMeta {
  key: string;
  title: string;
  cwd: string;
  profileId: string;
  /** When it was kept, in milliseconds since the Unix epoch. */
  closedAt: number;
  reopen: RecentSession | null;
}

export interface ClosedHit {
  key: string;
  /** Line number in the entry's text (`text.split("\n")`). */
  line: number;
  /** The hit's offset in the whole line, in UTF-16 units. */
  column: number;
  /** A piece of the line around the hit, and the hit's offset in it. */
  excerpt: string;
  start: number;
  length: number;
}

export interface ClosedSearch {
  hits: ClosedHit[];
  /** The entries the hits belong to, newest first. */
  entries: ClosedMeta[];
  truncated: boolean;
  cancelled: boolean;
}

export interface ClosedEntry {
  meta: ClosedMeta;
  text: string;
}

function isRecord(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** `null` for anything that is not a complete, valid entry description. */
export function parseClosedMeta(value: unknown): ClosedMeta | null {
  if (!isRecord(value)) return null;
  const key = text(field(value, "key"));
  const title = text(field(value, "title"));
  const cwd = text(field(value, "cwd"));
  const profileId = text(field(value, "profileId"));
  const closedAt = count(field(value, "closedAt"));
  if (key === null || title === null || cwd === null || profileId === null || closedAt === null) {
    return null;
  }
  const rawReopen = field(value, "reopen") ?? null;
  let reopen: RecentSession | null = null;
  if (rawReopen !== null) {
    // The same checks as the recently opened sessions; an invalid one only costs the reopen.
    reopen = parseRecentSessions([rawReopen])[0] ?? null;
  }
  return { key, title, cwd, profileId, closedAt, reopen };
}

function parseHit(value: unknown): ClosedHit | null {
  if (!isRecord(value)) return null;
  const key = text(field(value, "key"));
  const excerpt = text(field(value, "excerpt"));
  const line = count(field(value, "line"));
  const column = count(field(value, "column"));
  const start = count(field(value, "start"));
  const length = count(field(value, "length"));
  if (
    key === null ||
    excerpt === null ||
    line === null ||
    column === null ||
    start === null ||
    length === null
  ) {
    return null;
  }
  return { key, line, column, excerpt, start, length };
}

/** The backend's search answer; anything malformed is no hits at all. */
export function parseClosedSearch(value: unknown): ClosedSearch {
  const empty: ClosedSearch = { hits: [], entries: [], truncated: false, cancelled: false };
  if (!isRecord(value)) return empty;
  const hits = field(value, "hits");
  const entries = field(value, "entries");
  if (!Array.isArray(hits) || !Array.isArray(entries)) return empty;
  const parsedHits = hits.map(parseHit);
  const parsedEntries = entries.map(parseClosedMeta);
  if (parsedHits.some((hit) => hit === null) || parsedEntries.some((entry) => entry === null)) {
    return empty;
  }
  const known = new Set(parsedEntries.map((entry) => entry?.key));
  const kept = parsedHits.filter((hit): hit is ClosedHit => hit !== null && known.has(hit.key));
  return {
    hits: kept,
    entries: parsedEntries.filter((entry): entry is ClosedMeta => entry !== null),
    truncated: field(value, "truncated") === true,
    cancelled: field(value, "cancelled") === true,
  };
}

/** `null` when the entry is gone or malformed. */
export function parseClosedEntry(value: unknown): ClosedEntry | null {
  if (!isRecord(value)) return null;
  const meta = parseClosedMeta(field(value, "meta"));
  const body = text(field(value, "text"));
  return meta === null || body === null ? null : { meta, text: body };
}

/**
 * The answer of a save: whether the text was kept and whether this was the first kept history,
 * which the window tells the person about once. Anything malformed is neither.
 */
export function parseSaveOutcome(value: unknown): { kept: boolean; notice: boolean } {
  if (!isRecord(value)) return { kept: false, notice: false };
  const kept = field(value, "kept") === true;
  return { kept, notice: kept && field(value, "notice") === true };
}

/** `true` unless the backend said off; a malformed answer counts as off. */
export function parseEnabled(value: unknown): boolean {
  return value === true;
}

/** The line of a hit split into the part before, the hit and the part after. */
export function hitParts(
  entryText: string,
  hit: Pick<ClosedHit, "line" | "column" | "length">,
): { before: string; match: string; after: string } | null {
  const lines = entryText.split("\n");
  if (hit.line >= lines.length) return null;
  let offset = 0;
  for (let index = 0; index < hit.line; index += 1) offset += (lines[index]?.length ?? 0) + 1;
  const start = offset + hit.column;
  return {
    before: entryText.slice(0, start),
    match: entryText.slice(start, start + hit.length),
    after: entryText.slice(start + hit.length),
  };
}
