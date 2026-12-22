// Checks for signed updates (latest.json, see tools/release.py) and installs them on click.

import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useCallback, useEffect, useState } from "react";

import { api, errorText } from "./api";
import { t } from "./i18n";
import { countFeatureNow } from "./usageStats";

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking"; manual: boolean }
  | { kind: "current"; version: string }
  | { kind: "available"; update: Update }
  | { kind: "installing"; update: Update; percent: number | null }
  | { kind: "error"; message: string };

const FIRST_CHECK_DELAY_MS = 5_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** `autoCheck`: check regularly in the background (a setting). Manual checks always work. */
export function useUpdater(currentVersion: string | null, autoCheck: boolean) {
  const [state, setState] = useState<UpdateState>({ kind: "idle" });
  /** Time of the last successful check (ms), automatic or manual; `null` before that. */
  const [checkedAt, setCheckedAt] = useState<number | null>(null);

  const runCheck = useCallback(
    async (manual: boolean) => {
      setState((current) =>
        // An automatic check runs silently: a found update stays offered meanwhile.
        current.kind === "installing" || (!manual && current.kind === "available")
          ? current
          : { kind: "checking", manual },
      );
      try {
        const update = await check();
        setCheckedAt(Date.now());
        setState((current) => {
          if (current.kind === "installing") return current;
          if (update) return { kind: "available", update };
          // Automatic checks that find nothing stay silent.
          return manual ? { kind: "current", version: currentVersion ?? "" } : { kind: "idle" };
        });
      } catch (error) {
        // Offline or server unreachable: only report it if the user asked.
        setState((current) => {
          if (current.kind !== "checking") return current;
          return manual ? { kind: "error", message: errorText(error) } : { kind: "idle" };
        });
      }
    },
    [currentVersion],
  );

  useEffect(() => {
    // In development mode there is no update server; checking manually still works.
    if (import.meta.env.DEV || !autoCheck) return;
    const first = window.setTimeout(() => void runCheck(false), FIRST_CHECK_DELAY_MS);
    const interval = window.setInterval(() => void runCheck(false), CHECK_INTERVAL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [runCheck, autoCheck]);

  const install = useCallback(async (update: Update) => {
    setState({ kind: "installing", update, percent: null });
    let total = 0;
    let done = 0;
    try {
      // Before the download: it would run to the end and then fail on the file system.
      if (await api.appUpdateBlocked().catch(() => false)) {
        setState({ kind: "error", message: t("update.readOnlyApp") });
        return;
      }
      await update.download((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          done += event.data.chunkLength;
        } else {
          done = total;
        }
        const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null;
        setState({ kind: "installing", update, percent });
      });
      // Counted once the download succeeded and stored before the install starts: on Windows
      // the installer ends the app (installMode "passive").
      await countFeatureNow("updateInstalled");
      await update.install();
      await relaunch();
    } catch (error) {
      setState({ kind: "error", message: t("update.failed", { error: errorText(error) }) });
    }
  }, []);

  const dismiss = useCallback(() => {
    setState({ kind: "idle" });
  }, []);

  return { state, checkedAt, check: runCheck, install, dismiss };
}
