// Whether a cloud provider's key is stored (ADR 0038), outside React state like the local servers
// (useLocalLlm.ts): read once when the window starts, then updated by `provider-keys-changed`,
// which the backend sends after Settings stored or deleted a key. The models picked last live in
// this window's localStorage: a convenience, so a failing storage only costs the list.

import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { api, PROVIDER_KEYS_CHANGED, PROVIDER_TOP_CHANGED, type CloudProviderId } from "./api";
import {
  CLOUD_PROVIDERS,
  parseRecent,
  parseTopChanged,
  ProviderKeysStore,
  RANKING_PAGES,
  TopModelsStore,
  withRecent,
  type RecentModel,
  type ProviderKeys,
  type RecentModels,
  type TopLists,
} from "./cloudModels";

const store = new ProviderKeysStore();
let started = false;

/** Starts listening once; outside Tauri the state stays unknown (`null`). */
function startWatch(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  try {
    listen(PROVIDER_KEYS_CHANGED, (event) => {
      store.accept(event.payload);
    }).catch(() => undefined);
    api
      .providerKeys()
      .then((value) => {
        store.accept(value);
      })
      .catch(() => undefined);
  } catch {
    // No backend outside Tauri.
  }
}

function subscribe(listener: () => void): () => void {
  startWatch();
  return store.subscribe(listener);
}

/** Takes an answer of the key commands at once, before the event arrives. */
export function acceptProviderKeys(value: unknown): void {
  store.accept(value);
}

/** Whether a key is stored per provider; `null` until the backend first answered. */
export function useProviderKeys(): ProviderKeys | null {
  return useSyncExternalStore(subscribe, () => store.state());
}

// The top models (cloud_top.rs): the backend keeps them in the config folder and refreshes an old
// list by itself when asked, then sends `provider-top-changed`. The window asks when a key is
// known, and again when a flyout opens, at most every ASK_EVERY_MS: a cheap read of the stored
// list, and the backend decides whether a request is due (6 hours).
const tops = new TopModelsStore();
let topsListening = false;
const ASK_EVERY_MS = 10 * 60 * 1000;
const lastAsked = new Map<CloudProviderId, number>();

function listenTops(): void {
  if (topsListening || typeof window === "undefined") return;
  topsListening = true;
  try {
    listen(PROVIDER_TOP_CHANGED, (event) => {
      const changed = parseTopChanged(event.payload);
      if (changed !== null) tops.accept(changed.provider, changed.top);
    }).catch(() => undefined);
  } catch {
    // No backend outside Tauri.
  }
}

/** Asks for the provider's top list unless that happened within ASK_EVERY_MS. */
function askTop(provider: CloudProviderId, now: number): void {
  const last = lastAsked.get(provider);
  if (last !== undefined && now - last >= 0 && now - last < ASK_EVERY_MS) return;
  lastAsked.set(provider, now);
  try {
    api
      .providerTopModels(provider)
      .then((value) => {
        tops.accept(provider, value);
      })
      .catch(() => undefined);
  } catch {
    // No backend outside Tauri.
  }
}

function subscribeTops(listener: () => void): () => void {
  listenTops();
  return tops.subscribe(listener);
}

/**
 * The top list per provider (`null` until there is one) and `ask`, for when a flyout opens: it
 * asks for each provider with a stored key. Asks once as soon as a key is known.
 */
export function useTopModels(keys: ProviderKeys | null): { top: TopLists; ask: () => void } {
  const top = useSyncExternalStore(subscribeTops, () => tops.state());
  const ask = useCallback(() => {
    if (keys === null) return;
    for (const provider of CLOUD_PROVIDERS) {
      if (keys[provider]) askTop(provider, Date.now());
    }
  }, [keys]);
  useEffect(() => {
    ask();
  }, [ask]);
  return { top, ask };
}

/** Opens the provider's rankings in the browser, the source the top list names. */
export function openRanking(provider: CloudProviderId): void {
  try {
    api.openWebUrl(RANKING_PAGES[provider]).catch(() => undefined);
  } catch {
    // No backend outside Tauri.
  }
}

const RECENT_KEY = "hangar.cloudModels.recent";

function readRecent(): RecentModels {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    return parseRecent(raw === null ? null : JSON.parse(raw));
  } catch {
    return parseRecent(null);
  }
}

function writeRecent(recent: RecentModels): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
  } catch {
    // Storage blocked or full: the list lives on until the window closes.
  }
}

/** The models picked last per provider and how to add one. */
export function useRecentModels(): {
  recent: RecentModels;
  remember: (provider: CloudProviderId, model: RecentModel) => void;
} {
  const [recent, setRecent] = useState(readRecent);
  const remember = useCallback((provider: CloudProviderId, model: RecentModel) => {
    setRecent((current) => {
      const next = withRecent(current, provider, model);
      writeRecent(next);
      return next;
    });
  }, []);
  return { recent, remember };
}
