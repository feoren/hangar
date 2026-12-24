// The sessions' context use and output rate, outside React state: the backend sends a snapshot
// after every response of any agent (and when a rate stops being live), and only the meter of a session
// whose numbers changed re-renders, never the sidebar or the app. The listener starts with the
// first meter and asks once for the current snapshot, so a reloaded window does not wait for the
// next response.

import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";

import { api, CONTEXT_USAGE_CHANGED } from "./api";
import {
  parseContextSnapshot,
  parseOutputRates,
  parseSessionModels,
  type OutputRate,
  type SessionContext,
} from "./contextUsage";

let sessions: ReadonlyMap<number, SessionContext> = new Map();
let rates: ReadonlyMap<number, OutputRate> = new Map();
let models: ReadonlyMap<number, string> = new Map();
/**
 * The newest model seen per session, kept after the backend stops listing the session: a close
 * reads it once the process is gone. Dropped by `forgetSeenModel`.
 */
const seenModels = new Map<number, string>();
const listeners = new Set<() => void>();
let started = false;

function accept(value: unknown): void {
  const parsed = parseContextSnapshot(value);
  const parsedRates = parseOutputRates(value);
  const parsedModels = parseSessionModels(value);
  if (parsed === null || parsedRates === null || parsedModels === null) return;
  // Unchanged numbers keep their object, so their meter does not re-render.
  for (const [id, context] of parsed) {
    const before = sessions.get(id);
    if (
      before?.used === context.used &&
      before.window === context.window &&
      before.model === context.model
    ) {
      parsed.set(id, before);
    }
  }
  for (const [id, model] of parsedModels) seenModels.set(id, model);
  for (const [id, rate] of parsedRates) {
    const before = rates.get(id);
    if (before?.value === rate.value && before.live === rate.live) parsedRates.set(id, before);
  }
  sessions = parsed;
  rates = parsedRates;
  models = parsedModels;
  for (const listener of listeners) listener();
}

function start(): void {
  if (started) return;
  started = true;
  // The first answer may arrive after a change sent meanwhile; the change is the newer one.
  let changed = false;
  try {
    listen(CONTEXT_USAGE_CHANGED, (event) => {
      changed = true;
      accept(event.payload);
    }).catch(() => undefined);
    api
      .contextUsage()
      .then((value) => {
        if (!changed) accept(value);
      })
      .catch(() => undefined);
  } catch {
    // Outside Tauri (browser preview) there are no backend events.
  }
}

function subscribe(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Context use of one session; `undefined` until its agent answered once (or not an agent), and
 * after a compaction until the next response tells the new size.
 */
export function useSessionContext(sessionId: number): SessionContext | undefined {
  return useSyncExternalStore(subscribe, () => sessions.get(sessionId));
}

/**
 * Output rate of one session: live while its responses end, then the last one kept; `undefined`
 * before its first measured response, and for every program other than Claude Code.
 */
export function useSessionOutputRate(sessionId: number): OutputRate | undefined {
  return useSyncExternalStore(subscribe, () => rates.get(sessionId));
}

/** The model that wrote the session's newest response; `undefined` like its context before one. */
export function useSessionModel(sessionId: number): string | undefined {
  return useSyncExternalStore(subscribe, () => models.get(sessionId));
}

/** The model the session was last seen to run with (its newest response), for a closing entry. */
export function seenModelOf(sessionId: number): string | undefined {
  return seenModels.get(sessionId);
}

/** Drops what `seenModelOf` kept for a session that is gone. */
export function forgetSeenModel(sessionId: number): void {
  seenModels.delete(sessionId);
}
