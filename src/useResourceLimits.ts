import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";

import { api, SESSION_MEMORY_CHANGED } from "./api";
import {
  parseLimitsView,
  parseMemoryState,
  type LimitsView,
  type MemoryState,
  type ResourceLimits,
} from "./resourceLimits";

export interface ResourceLimitsHandle {
  /** `undefined` until the backend answered, and without a backend: nothing is offered then. */
  view: LimitsView | undefined;
  /** Applies to running sessions at once; a refused limit keeps the old one. */
  save: (change: Partial<ResourceLimits>) => void;
  /** The standing memory warning; `null` while there is none or after `dismiss`. */
  warning: MemoryState | null;
  dismiss: () => void;
}

/** The limits all sessions share, kept by the backend (resource_limits.rs). */
export function useResourceLimits(onError: (error: unknown) => void): ResourceLimitsHandle {
  const [view, setView] = useState<LimitsView | undefined>(undefined);
  /** The limits the backend confirmed last; a change builds on them, not on the drawn ones. */
  const confirmed = useRef<ResourceLimits | null>(null);
  /** One save after the other: the last change of the person wins. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [warning, setWarning] = useState<MemoryState | null>(null);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    api
      .resourceLimits()
      .then((value) => {
        const parsed = parseLimitsView(value);
        if (!active || parsed === null) return;
        confirmed.current = parsed.limits;
        setView(parsed);
      })
      .catch(() => undefined);
    try {
      listen(SESSION_MEMORY_CHANGED, (event) => {
        const state = parseMemoryState(event.payload);
        if (state !== null) setWarning(state.over ? state : null);
      })
        .then((stop) => {
          if (active) unlisten = stop;
          else stop();
        })
        .catch(() => undefined);
    } catch {
      // No backend events outside Tauri.
    }
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const save = useCallback(
    (change: Partial<ResourceLimits>) => {
      queue.current = queue.current
        .then(async () => {
          if (confirmed.current === null) return;
          const limits = { ...confirmed.current, ...change };
          await api.saveResourceLimits(limits);
          confirmed.current = limits;
          setView((current) => (current === undefined ? current : { ...current, limits }));
          // The backend would take the warning back only at its next check.
          if (limits.memoryMb === null) setWarning(null);
        })
        .catch(onError);
    },
    [onError],
  );
  const dismiss = useCallback(() => {
    setWarning(null);
  }, []);
  return { view, save, warning, dismiss };
}
