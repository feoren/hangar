// The cost report outside React state, like the context meter (useContextUsage.ts): the backend
// signals only when a number changed, and only components that read it re-render. The signal
// carries nothing (any window may listen, and the report holds session titles); each one reads
// the report anew, and only the answer to the newest read counts.

import { listen } from "@tauri-apps/api/event";
import { useEffect, useState, useSyncExternalStore } from "react";

import { api, COST_USAGE_CHANGED } from "./api";
import {
  costText,
  overCostLimit,
  parseCostReport,
  parseKeyUsage,
  type CostReport,
  type KeyUsage,
  type SessionCost,
} from "./costs";

let report: CostReport | null = null;
const listeners = new Set<() => void>();
let started = false;
let reads = 0;

function accept(value: unknown): void {
  const parsed = parseCostReport(value);
  if (parsed === null) return;
  report = parsed;
  for (const listener of listeners) listener();
}

/** Two reads may answer out of order: an older answer never replaces a newer one. */
function read(): void {
  reads += 1;
  const mine = reads;
  api
    .costReport()
    .then((value) => {
      if (mine === reads) accept(value);
    })
    .catch(() => undefined);
}

function start(): void {
  if (started) return;
  started = true;
  try {
    listen(COST_USAGE_CHANGED, read).catch(() => undefined);
    read();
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

/** The newest report; `null` until the backend sent one. */
export function useCostReport(): CostReport | null {
  // The same snapshot on the server: static renders (tests) see the report as it is.
  const snapshot = () => report;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

let costLimit: number | null = null;

/** The person's cost limit per session (`Settings.sessionCostLimit`); `null`: none. */
export function setSessionCostLimit(limit: number | null): void {
  if (limit === costLimit) return;
  costLimit = limit;
  for (const listener of listeners) listener();
}

/** The limit now in force; `null`: none. */
export function useSessionCostLimit(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => costLimit,
    () => costLimit,
  );
}

/**
 * The session's estimated cost while it is at or over the limit, else `null`. A number, so a row
 * re-renders only when it crosses the limit or the amount changes, not on every report.
 */
export function useSessionOverCostLimit(sessionId: number): number | null {
  const snapshot = () => overCostLimit(report?.sessions.get(sessionId), costLimit);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** One session's tokens and cost so far; `undefined` without readable usage. */
export function useSessionCost(sessionId: number): SessionCost | undefined {
  return useSyncExternalStore(subscribe, () => report?.sessions.get(sessionId));
}

/**
 * One session's cost so far as the row shows it ("~$0.42", "~$0.42+"); `null` without a price.
 * A text, so the row re-renders only when what it shows changed, not on every report.
 */
export function useSessionCostText(sessionId: number, language: string): string | null {
  const snapshot = () => {
    const cost = report?.sessions.get(sessionId);
    return cost === undefined ? null : costText(cost, language);
  };
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** How often the open cost dialog asks; the backend reuses an answer for five minutes anyway. */
export const PROVIDER_USAGE_POLL_MS = 60_000;

/**
 * What the stored OpenRouter key has spent: asked when the component mounts (the dialog opens),
 * then every minute while it stays. `null` without a key, without an answer, or outside Tauri.
 */
export function useProviderUsage(): KeyUsage | null {
  const [usage, setUsage] = useState<KeyUsage | null>(null);
  useEffect(() => {
    let alive = true;
    const ask = () => {
      try {
        api
          .providerUsage("openrouter")
          .then((value) => {
            if (alive) setUsage(parseKeyUsage(value));
          })
          .catch(() => undefined);
      } catch {
        // Outside Tauri (browser preview) there is no backend.
      }
    };
    ask();
    const timer = window.setInterval(ask, PROVIDER_USAGE_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);
  return usage;
}
