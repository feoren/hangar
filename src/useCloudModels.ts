// Whether a cloud provider's key is stored (ADR 0038), outside React state like the local servers
// (useLocalLlm.ts): read once when the window starts, then updated by `provider-keys-changed`,
// which the backend sends after Settings stored or deleted a key. The models picked last live in
// this window's localStorage: a convenience, so a failing storage only costs the list.

import { listen } from "@tauri-apps/api/event";
import { useCallback, useState, useSyncExternalStore } from "react";

import { api, PROVIDER_KEYS_CHANGED, type CloudProviderId } from "./api";
import {
  parseRecent,
  ProviderKeysStore,
  withRecent,
  type RecentModel,
  type ProviderKeys,
  type RecentModels,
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
