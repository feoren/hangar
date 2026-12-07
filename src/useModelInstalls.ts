// The installations of models from Hugging Face (modelHub.ts), outside React state like the local
// servers' store (useLocalLlm.ts): the backend sends `model-install-progress` while an
// installation runs, also when the dialog is closed, so the dialog shows the right state when it
// opens again.

import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";

import { api } from "./api";
import {
  MODEL_INSTALL_PROGRESS,
  parseInstallView,
  parseInstallViews,
  type InstallView,
} from "./modelHub";

/** Holds the newest view of every installation; listeners hear only real changes. */
export class InstallStore {
  private views: readonly InstallView[] = [];
  private readonly listeners = new Set<() => void>();

  /** A view from an event or an answer; one older than the one held for its job is ignored. */
  accept(value: unknown): void {
    const view = parseInstallView(value);
    if (view === null) return;
    this.merge([view]);
  }

  /** The list the backend answers on opening. */
  acceptAll(value: unknown): void {
    this.merge(parseInstallViews(value));
  }

  private merge(incoming: readonly InstallView[]): void {
    const next = new Map(this.views.map((view) => [view.job, view]));
    let changed = false;
    for (const view of incoming) {
      const held = next.get(view.job);
      // A final state is never replaced by a late progress event.
      if (held !== undefined && (held.phase === "done" || held.phase === "failed")) continue;
      if (held !== undefined && JSON.stringify(held) === JSON.stringify(view)) continue;
      next.set(view.job, view);
      changed = true;
    }
    if (!changed) return;
    // The 30 newest are plenty: the backend keeps 12.
    this.views = [...next.values()].sort((a, b) => a.job - b.job).slice(-30);
    for (const listener of this.listeners) listener();
  }

  state(): readonly InstallView[] {
    return this.views;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

const store = new InstallStore();
let started = false;

/** Starts listening once; outside Tauri (browser preview) the list stays empty. */
function start(): void {
  if (started || typeof document === "undefined") return;
  started = true;
  try {
    listen(MODEL_INSTALL_PROGRESS, (event) => {
      store.accept(event.payload);
    }).catch(() => undefined);
    api
      .modelInstallJobs()
      .then((value) => {
        store.acceptAll(value);
      })
      .catch(() => undefined);
  } catch {
    // No backend events outside Tauri.
  }
}

/** Takes a view the backend answered elsewhere (the answer of starting an installation). */
export function acceptInstall(value: unknown): void {
  store.accept(value);
}

function subscribe(listener: () => void): () => void {
  start();
  return store.subscribe(listener);
}

/** Every installation the window knows, oldest first. */
export function useModelInstalls(): readonly InstallView[] {
  return useSyncExternalStore(subscribe, () => store.state());
}
