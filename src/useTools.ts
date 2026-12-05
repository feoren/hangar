// The window's one view of which tools are installed (tools.ts, backend tools.rs). The backend
// remembers its answer; a missing tool is looked up again each time the window regains focus.
// That finds a program installed into a folder the PATH already names. A new PATH entry stays
// unseen until Hangar restarts (a running Windows process keeps the PATH it started with, and so
// do its children), which is why the texts ask for a restart.

import { useEffect, useState } from "react";

import { api } from "./api";
import { parseToolAvailability, somethingMissing, type ToolAvailability } from "./tools";

/** `null` until the backend has answered, and when it cannot (then nothing is hidden). */
export function useToolAvailability(): ToolAvailability | null {
  const [tools, setTools] = useState<ToolAvailability | null>(null);
  const missing = somethingMissing(tools);
  useEffect(() => {
    let alive = true;
    const ask = (refresh: boolean) => {
      api.toolAvailability(refresh).then(
        (value) => {
          const next = parseToolAvailability(value);
          if (!alive || next === null) return;
          setTools((current) =>
            current !== null && current.git === next.git && current.node === next.node
              ? current
              : next,
          );
        },
        () => undefined,
      );
    };
    ask(false);
    if (!missing) {
      return () => {
        alive = false;
      };
    }
    const onFocus = () => {
      ask(true);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [missing]);
  return tools;
}
