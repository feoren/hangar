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
  /** `denied`: the last attempt ended without a confirmed password; it can be repeated. */
  | { kind: "available"; update: Update; denied?: true }
  /** `waiting`: a package is downloaded, but its installation takes unusually long. */
  | { kind: "installing"; update: Update; percent: number | null; waiting?: true }
  /**
   * A newer version Hangar does not install itself: the package manager brings it ("managed"), or
   * the person installs the package from the download page ("manual").
   */
  | { kind: "external"; version: string; how: "managed" | "manual" }
  | { kind: "error"; message: string };

/** Where the packages are; the notice for an update by hand links to it. */
export const DOWNLOAD_PAGE = "https://github.com/feoren/hangar/releases/latest";

const FIRST_CHECK_DELAY_MS = 5_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** The password and the package manager rarely take longer; then another one may be at work. */
export const WAITING_AFTER_MS = 60_000;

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
        // A package asks for its own entry: the plugin would look for others (package_update.rs).
        const { channel, target } = await api.updateSource();
        const update = await check(target === null ? undefined : { target });
        const managed = channel === "managed";
        setCheckedAt(Date.now());
        setState((current) => {
          if (current.kind === "installing") return current;
          if (managed && update) {
            // The package manager announces it; Hangar only answers a question.
            return manual
              ? { kind: "external", version: update.version, how: "managed" }
              : { kind: "idle" };
          }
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
    let waiting: number | undefined;
    try {
      const { channel } = await api.updateSource();
      if (channel === "package") {
        // A .deb or .rpm: the backend downloads, asks for the password and installs.
        const outcome = await api.installPackageUpdate(update.rid, (percent) => {
          setState({ kind: "installing", update, percent });
          window.clearTimeout(waiting);
          // Nothing is cancelled: ending a package manager halfway would break the installation.
          if (percent === null || percent === 100) {
            waiting = window.setTimeout(() => {
              setState({ kind: "installing", update, percent, waiting: true });
            }, WAITING_AFTER_MS);
          }
        });
        window.clearTimeout(waiting);
        if (outcome === "installed") {
          await countFeatureNow("updateInstalled");
          await relaunch();
        } else if (outcome === "manual") {
          setState({ kind: "external", version: update.version, how: "manual" });
        } else {
          setState({ kind: "available", update, ...(outcome === "denied" && { denied: true }) });
        }
        return;
      }
      if (channel !== "plugin") {
        // Also a package whose program was replaced meanwhile: never the plugin's own install.
        setState({ kind: "external", version: update.version, how: "managed" });
        return;
      }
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
      window.clearTimeout(waiting);
      setState({ kind: "error", message: t("update.failed", { error: errorText(error) }) });
    }
  }, []);

  /** Closes the notice; an update that can be installed stays on offer. */
  const dismiss = useCallback(() => {
    setState((current) =>
      current.kind === "available"
        ? { kind: "available", update: current.update }
        : { kind: "idle" },
    );
  }, []);

  return { state, checkedAt, check: runCheck, install, dismiss };
}
