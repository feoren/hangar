// Session sets the agents' notice hooks report (ADR 0016) in the main window: the sessions
// waiting for an agent's dialog (permissionWaits.ts) and those whose agent waits at its prompt
// after a turn (ADR 0014). Each is read once and again on every `permission-waits-changed`
// signal, which carries no payload and stands for both.

import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";

import { api, PERMISSION_WAITS_CHANGED } from "./api";
import { parsePermissionWaiting } from "./permissionWaits";

function useNoticeSessions(read: () => Promise<unknown>): ReadonlySet<number> {
  const [sessions, setSessions] = useState<ReadonlySet<number>>(() => new Set());
  // Only the answer to the newest read counts: two reads may answer out of order.
  const reads = useRef(0);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | null = null;
    const refresh = () => {
      const ticket = ++reads.current;
      read()
        .then((value) => {
          if (!disposed && ticket === reads.current) setSessions(parsePermissionWaiting(value));
        })
        .catch(() => undefined);
    };
    try {
      listen(PERMISSION_WAITS_CHANGED, refresh)
        .then((unlisten) => {
          if (disposed) unlisten();
          else stop = unlisten;
        })
        .catch(() => undefined);
      refresh();
    } catch {
      // Outside Tauri (browser preview) there are no backend events.
    }
    return () => {
      disposed = true;
      stop?.();
    };
  }, [read]);
  return sessions;
}

/** The sessions whose agent shows a permission or input dialog. */
export function usePermissionWaits(): ReadonlySet<number> {
  return useNoticeSessions(api.permissionWaiting);
}

/** The sessions whose agent ended its turn and waits at its prompt (`Stop` hook). */
export function useAgentsAtPrompt(): ReadonlySet<number> {
  return useNoticeSessions(api.agentsAtPrompt);
}
