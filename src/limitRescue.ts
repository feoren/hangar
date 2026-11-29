// Limit rescue (ADR 0029): Claude Code's 5 hour and 7 day limits as its status line left them
// (backend `limit_usage.rs`), what state a session is in because of them, which other program
// could take over, and when a message prepared for the reset goes out. Pure, with the time passed
// in, so every rule can be tested; the app polls, renders and sends.

import type { Profile } from "./api";

/** From this share of a window on the notice offers the handover. Fixed, see ADR 0029. */
export const LIMIT_HIGH_PERCENT = 90;
/** A window at this share is used up. */
export const LIMIT_REACHED_PERCENT = 100;
/** The message goes out this long after the reset: a server time, and the first seconds after. */
export const START_BUFFER_MS = 2 * 60_000;
/** How often the window asks for the limits: the status line's own refresh. */
export const LIMITS_POLL_MS = 30_000;

export type LimitWindowName = "fiveHour" | "sevenDay";

export interface LimitWindow {
  /** Used share in percent. */
  used: number;
  /** When the window resets, epoch milliseconds; `null` when the program did not say. */
  resetsAt: number | null;
}

export interface SessionLimits {
  fiveHour: LimitWindow | null;
  sevenDay: LimitWindow | null;
}

/**
 * A session's state because of its limits. `clear`: nothing to say; `high`: a window is at
 * LIMIT_HIGH_PERCENT or more; `reached`: a window is used up, the session waits for `resetsAt`.
 */
export type LimitState =
  | { kind: "clear" }
  | { kind: "high"; window: LimitWindowName; used: number; resetsAt: number | null }
  | { kind: "reached"; window: LimitWindowName; resetsAt: number | null };

export const CLEAR: LimitState = { kind: "clear" };

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseWindow(value: unknown): LimitWindow | null {
  if (typeof value !== "object" || value === null) return null;
  const used: unknown = Reflect.get(value, "used");
  const resets: unknown = Reflect.get(value, "resetsAt");
  if (!finite(used) || used < 0) return null;
  // The backend sends Unix seconds.
  return { used, resetsAt: finite(resets) && resets > 0 ? Math.round(resets * 1000) : null };
}

/** Reads the answer of `session_limits`; anything malformed is dropped, the rest kept. */
export function parseSessionLimits(value: unknown): Map<number, SessionLimits> {
  const result = new Map<number, SessionLimits>();
  if (!Array.isArray(value)) return result;
  const entries: readonly unknown[] = value;
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const id: unknown = Reflect.get(entry, "sessionId");
    if (!finite(id) || !Number.isInteger(id)) continue;
    const limits = {
      fiveHour: parseWindow(Reflect.get(entry, "fiveHour")),
      sevenDay: parseWindow(Reflect.get(entry, "sevenDay")),
    };
    if (limits.fiveHour !== null || limits.sevenDay !== null) result.set(id, limits);
  }
  return result;
}

function sameWindow(a: LimitWindow | null, b: LimitWindow | null): boolean {
  return a === b || (a !== null && b !== null && a.used === b.used && a.resetsAt === b.resetsAt);
}

/** Whether two readings say the same, so an unchanged poll renders nothing. */
export function sameLimits(
  a: ReadonlyMap<number, SessionLimits>,
  b: ReadonlyMap<number, SessionLimits>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, limits] of a) {
    const other = b.get(id);
    if (
      other === undefined ||
      !sameWindow(limits.fiveHour, other.fiveHour) ||
      !sameWindow(limits.sevenDay, other.sevenDay)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The state at `now`. A window whose reset lies in the past has reset: its share is old. Reached
 * wins over high; of two reached windows the later reset counts, as only that one lets the session
 * work again; of two high ones the fuller.
 */
export function limitState(limits: SessionLimits | undefined, now: number): LimitState {
  if (limits === undefined) return CLEAR;
  const windows = (["fiveHour", "sevenDay"] as const)
    .map((name) => ({ name, window: limits[name] }))
    .filter(
      (entry): entry is { name: LimitWindowName; window: LimitWindow } =>
        entry.window !== null && (entry.window.resetsAt === null || entry.window.resetsAt > now),
    );
  const reached = windows.filter((entry) => entry.window.used >= LIMIT_REACHED_PERCENT);
  if (reached.length > 0) {
    const last = reached.reduce((a, b) =>
      (b.window.resetsAt ?? Infinity) > (a.window.resetsAt ?? Infinity) ? b : a,
    );
    return { kind: "reached", window: last.name, resetsAt: last.window.resetsAt };
  }
  const high = windows.filter((entry) => entry.window.used >= LIMIT_HIGH_PERCENT);
  if (high.length === 0) return CLEAR;
  const fullest = high.reduce((a, b) => (b.window.used > a.window.used ? b : a));
  return {
    kind: "high",
    window: fullest.name,
    used: fullest.window.used,
    resetsAt: fullest.window.resetsAt,
  };
}

/** When a message prepared for the reset goes out; `null` without a reached limit and a reset. */
export function resetStartAt(state: LimitState): number | null {
  return state.kind === "reached" && state.resetsAt !== null
    ? state.resetsAt + START_BUFFER_MS
    : null;
}

/** The program a command starts, by its file name: `C:\x\claude.cmd` is `claude`. */
function programOf(command: string): string {
  const file = command.trim().split(/[\\/]/).pop() ?? "";
  return file.toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, "");
}

/**
 * The program the notice offers to take over: the first handover target (handover.ts
 * `handoverTargets`) that runs another program. A second profile of the same program shares
 * the account and so the limit. `null`: nothing to offer.
 */
export function rescueTarget(targets: readonly Profile[], command: string): Profile | null {
  const own = programOf(command);
  return targets.find((profile) => programOf(profile.command) !== own) ?? null;
}

/**
 * What the notice can offer in `state`: the handover with a target, the start at the reset once
 * reached with a known reset. A notice without anything to offer is not shown.
 */
export interface RescueOffer {
  handover: boolean;
  startAtReset: boolean;
}

export function rescueOffer(state: LimitState, target: Profile | null): RescueOffer | null {
  if (state.kind === "clear") return null;
  const offer = {
    handover: target !== null,
    startAtReset: resetStartAt(state) !== null,
  };
  return offer.handover || offer.startAtReset ? offer : null;
}

/** One key per state, window and reset: a notice the person closed comes back when it changes. */
export function noticeKey(state: LimitState): string {
  if (state.kind === "clear") return "clear";
  return `${state.kind}:${state.window}:${String(state.resetsAt)}`;
}

/**
 * A time as the notice says it: "18:02" today, with the short weekday on another day ("Tue
 * 18:02"), in the interface language and the local time zone.
 */
export function formatClock(at: number, now: number, language: string): string {
  const when = new Date(at);
  const today = new Date(now);
  const sameDay =
    when.getFullYear() === today.getFullYear() &&
    when.getMonth() === today.getMonth() &&
    when.getDate() === today.getDate();
  return new Intl.DateTimeFormat(language, {
    ...(sameDay ? {} : { weekday: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(when);
}
