// Whether Hangar's website answers, for the dot on the website pill in the top bar. The backend
// sends one request to the fixed address (website_status.rs); the window asks when it mounts and
// then every five minutes, but never while it is hidden: when it shows again and the last check
// is five minutes old or older, it asks at once.

import { useEffect, useState } from "react";

import { api } from "./api";

/** `unknown` until the first answer (and outside Tauri, where there is none). */
export type WebsiteStatus = "unknown" | "up" | "down";

/** How often the website is asked while the window is visible. */
export const WEBSITE_CHECK_MS = 5 * 60_000;

/** The backend's answer, `null` for anything but "up" or "down". */
export function parseWebsiteStatus(value: unknown): "up" | "down" | null {
  return value === "up" || value === "down" ? value : null;
}

export function useWebsiteStatus(): WebsiteStatus {
  const [status, setStatus] = useState<WebsiteStatus>("unknown");
  useEffect(() => {
    let alive = true;
    /** When the last check started; `null` before the first. */
    let last: number | null = null;
    let timer: number | undefined;

    const ask = () => {
      // A hidden window waits: becoming visible again asks once the check is due.
      if (document.visibilityState !== "visible") return;
      last = Date.now();
      window.clearTimeout(timer);
      timer = window.setTimeout(ask, WEBSITE_CHECK_MS);
      api.websiteStatus().then(
        (value) => {
          const answer = parseWebsiteStatus(value);
          if (alive && answer !== null) setStatus(answer);
        },
        () => undefined,
      );
    };
    const askIfDue = () => {
      if (last === null || Date.now() - last >= WEBSITE_CHECK_MS) ask();
    };

    ask();
    document.addEventListener("visibilitychange", askIfDue);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", askIfDue);
    };
  }, []);
  return status;
}
