// The local model servers' state (ADR 0022), outside React state like the power store
// (usePower.ts): the backend probes the local servers on its own and sends `local-llm-changed`
// only on a change. The window reads the state once when it starts and asks for a probe at once
// whenever it gains focus or becomes visible again, so a server started a moment ago shows up
// without waiting for the next round.

import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";

import { api, LOCAL_LLM_CHANGED, type LocalServerId } from "./api";
import { LocalLlmStore, type LocalLlmState } from "./localLlm";

const store = new LocalLlmStore();
let started = false;
let refreshing = false;

function read(): void {
  api
    .localLlmStatus()
    .then((value) => {
      store.accept(value);
    })
    .catch(() => undefined);
}

/** Focus and visibility often fire together: one probe at a time is enough. */
function refresh(): void {
  if (refreshing) return;
  refreshing = true;
  api
    .localLlmRefresh()
    .then((value) => {
      store.accept(value);
    })
    .catch(() => undefined)
    .finally(() => {
      refreshing = false;
    });
}

function refreshWhenVisible(): void {
  if (document.visibilityState === "visible") refresh();
}

/** Starts listening once; outside Tauri (browser preview) the state stays unknown (`null`). */
export function startLocalLlmWatch(): void {
  if (started || typeof document === "undefined") return;
  started = true;
  try {
    listen(LOCAL_LLM_CHANGED, (event) => {
      store.accept(event.payload);
    }).catch(() => undefined);
    read();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
  } catch {
    // No backend events outside Tauri.
  }
}

/** Takes a state the backend answered elsewhere (Settings after a new address). */
export function acceptLocalLlm(value: unknown): void {
  store.accept(value);
}

/** Where a start of a server stands: running now, or failed the last time. Absent: nothing to say. */
export type StartStatus = "starting" | "failed";
export type StartStatuses = Readonly<Partial<Record<LocalServerId, StartStatus>>>;

let starts: StartStatuses = {};
const startListeners = new Set<() => void>();

function omit(statuses: StartStatuses, server: LocalServerId): StartStatuses {
  return Object.fromEntries(Object.entries(statuses).filter(([id]) => id !== server));
}

function setStart(server: LocalServerId, status: StartStatus | undefined): void {
  starts = status === undefined ? omit(starts, server) : { ...starts, [server]: status };
  for (const listener of startListeners) listener();
}

/**
 * Starts a server whose program runs without it (LM Studio's `lms server start`) and takes the new
 * state. While it runs the server is "starting" (a second call does nothing: the tool would only
 * race itself), and a start that did not work is "failed" until the next try. Never throws.
 */
export async function startLocalServer(server: LocalServerId): Promise<void> {
  if (starts[server] === "starting") return;
  setStart(server, "starting");
  try {
    store.accept(await api.startLocalServer(server));
    setStart(server, undefined);
  } catch {
    setStart(server, "failed");
  }
}

function subscribeStarts(listener: () => void): () => void {
  startListeners.add(listener);
  return () => {
    startListeners.delete(listener);
  };
}

/** Which servers are being started and which start failed, for the menu and Settings. */
export function useStartStatus(): StartStatuses {
  return useSyncExternalStore(subscribeStarts, () => starts);
}

function subscribe(listener: () => void): () => void {
  startLocalLlmWatch();
  return store.subscribe(listener);
}

/** The local servers' state; `null` until the backend first answered. */
export function useLocalLlm(): LocalLlmState | null {
  return useSyncExternalStore(subscribe, () => store.state());
}
