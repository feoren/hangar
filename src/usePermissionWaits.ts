// Session sets the agents' notice hooks report (ADR 0016) in the main window: the sessions
// waiting for an agent's dialog (permissionWaits.ts), those whose agent waits at its prompt
// after a turn (ADR 0014) and those whose last turn ended on an API error (turnFailures.ts).
// Each is read once and again on every `permission-waits-changed` signal, which carries no
// payload and stands for all of them.

import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";

import { api, PERMISSION_WAITS_CHANGED } from "./api";
import { parsePermissionWaiting } from "./permissionWaits";
import { parseTurnFailures, type TurnFailure } from "./turnFailures";

function useNoticeRead<T>(read: () => Promise<unknown>, parse: (value: unknown) => T): T {
  const [state, setState] = useState<T>(() => parse(null));
  // Only the answer to the newest read counts: two reads may answer out of order.
  const reads = useRef(0);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | null = null;
    const refresh = () => {
      const ticket = ++reads.current;
      read()
        .then((value) => {
          if (!disposed && ticket === reads.current) setState(parse(value));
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
  }, [read, parse]);
  return state;
}

/** The sessions whose agent shows a permission or input dialog. */
export function usePermissionWaits(): ReadonlySet<number> {
  return useNoticeRead(api.permissionWaiting, parsePermissionWaiting);
}

/** The sessions whose agent ended its turn and waits at its prompt (`Stop`, `StopFailure`). */
export function useAgentsAtPrompt(): ReadonlySet<number> {
  return useNoticeRead(api.agentsAtPrompt, parsePermissionWaiting);
}

/** The sessions whose agent's last turn ended on an API error (`StopFailure` hook). */
export function useTurnFailures(): ReadonlyMap<number, TurnFailure> {
  return useNoticeRead(api.turnFailures, parseTurnFailures);
}
