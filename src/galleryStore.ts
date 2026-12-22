// Opening the gallery from anywhere (the Tools menu, the Settings pages for programs, sub-agents
// and skills) without passing handlers through the tree: a small store holds what to show, the
// host in the app window renders it. Also whether the gallery is offered at all, and the signal
// that an entry was taken, so the lists it ends up in read themselves again.

import { useEffect, useSyncExternalStore } from "react";

import { api } from "./api";
import {
  parseAvailability,
  type Availability,
  type GalleryInstalled,
  type GalleryKind,
} from "./gallery";

export type GalleryView = "browse" | "mine" | "share";

export interface GalleryRequest {
  view: GalleryView;
  /** A kind to start the list with (the Settings page it was opened from). */
  kind: GalleryKind | null;
}

let request: GalleryRequest | null = null;
const requestListeners = new Set<() => void>();

function publishRequest(next: GalleryRequest | null): void {
  request = next;
  for (const listener of requestListeners) listener();
}

export function openGallery(view: GalleryView = "browse", kind: GalleryKind | null = null): void {
  publishRequest({ view, kind });
}

export function closeGallery(): void {
  publishRequest(null);
}

export function useGalleryRequest(): GalleryRequest | null {
  return useSyncExternalStore(
    (listener) => {
      requestListeners.add(listener);
      return () => {
        requestListeners.delete(listener);
      };
    },
    () => request,
  );
}

const takenListeners = new Set<(entry: GalleryInstalled) => void>();

/** Tells the lists an entry was taken (profiles, sub-agent definitions, skills). */
export function announceTaken(entry: GalleryInstalled): void {
  for (const listener of takenListeners) listener(entry);
}

/** Calls `listener` after every entry taken, until the returned function is called. */
export function onTaken(listener: (entry: GalleryInstalled) => void): () => void {
  takenListeners.add(listener);
  return () => {
    takenListeners.delete(listener);
  };
}

/**
 * Whether to offer the gallery: only with a server that has one ("only offer what works"). The
 * backend answers at once for the official server and asks another one a single time; an
 * unanswered question (offline) offers nothing and is asked again the next time.
 */
export function useGalleryAvailable(): boolean {
  const state = useSyncExternalStore(
    (listener) => {
      availabilityListeners.add(listener);
      return () => {
        availabilityListeners.delete(listener);
      };
    },
    () => availability,
  );
  useEffect(() => {
    void refreshAvailability();
  }, []);
  return state === "available";
}

let availability: Availability = "unknown";
const availabilityListeners = new Set<() => void>();
let asking = false;

export async function refreshAvailability(): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    const next = parseAvailability(await api.galleryAvailable());
    if (next !== availability) {
      availability = next;
      for (const listener of availabilityListeners) listener();
    }
  } catch {
    // Not answered: nothing is offered, the next page that asks tries again.
  } finally {
    asking = false;
  }
}
