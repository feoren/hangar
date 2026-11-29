// The setup status of the sessions' project folders and the offers the person closed (ADR 0033).
// Each folder is asked once per run (and again after the dialog wrote files); a folder the
// backend refuses stays without a status, so no offer shows for it.

import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "./api";
import { folderKey } from "./folders";
import {
  loadDismissed,
  offerReview,
  offerSetup,
  parseStatus,
  saveDismissed,
  withDismissed,
  withDismissedReview,
  type SetupStatus,
} from "./projectSetup";
import { browserStorage } from "./recentlyOpened";

export interface ProjectSetupState {
  /** Whether the quiet offer shows for `folder`. */
  offered: (folder: string) => boolean;
  /** Hides the offer for `folder` for good on this machine. */
  dismiss: (folder: string) => void;
  /**
   * Whether the offer to read the project's HANGAR.md shows for `folder`: it has one whose text
   * the agents do not get yet (ADR 0033, "Trust").
   */
  reviewOffered: (folder: string) => boolean;
  /** Hides the review offer for the file's current text; a changed file is offered again. */
  dismissReview: (folder: string) => void;
  /** Asks for `folder`'s status again, after the dialog wrote files. */
  refresh: (folder: string) => void;
}

/** `folders`: the setup folders of the running agent sessions (projectSetup.ts `setupFolder`). */
export function useProjectSetup(folders: readonly string[]): ProjectSetupState {
  const [statuses, setStatuses] = useState<ReadonlyMap<string, SetupStatus>>(() => new Map());
  const [dismissed, setDismissed] = useState<readonly string[]>(() =>
    loadDismissed(browserStorage()),
  );
  const asked = useRef(new Set<string>());
  const [round, setRound] = useState(0);

  const list = [...new Set(folders)].sort().join("\n");
  // No cancel on a changed list: a folder is asked once, so its answer must not be dropped.
  useEffect(() => {
    for (const folder of list === "" ? [] : list.split("\n")) {
      const key = folderKey(folder);
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      api
        .projectSetupStatus(folder)
        .then((value) => {
          const status = parseStatus(value);
          if (status !== null) {
            setStatuses((current) => new Map(current).set(key, status));
          }
        })
        .catch(() => {
          // An unknown or remote folder: no offer, nothing to report.
        });
    }
  }, [list, round]);

  const offered = useCallback(
    (folder: string) => offerSetup(folder, statuses.get(folderKey(folder)), dismissed),
    [statuses, dismissed],
  );
  const dismiss = useCallback((folder: string) => {
    setDismissed((current) => {
      const next = withDismissed(current, folder);
      saveDismissed(browserStorage(), next);
      return next;
    });
  }, []);
  const reviewOffered = useCallback(
    (folder: string) => offerReview(statuses.get(folderKey(folder)), dismissed),
    [statuses, dismissed],
  );
  const dismissReview = useCallback(
    (folder: string) => {
      const status = statuses.get(folderKey(folder));
      if (status === undefined) return;
      setDismissed((current) => {
        const next = withDismissedReview(current, status);
        saveDismissed(browserStorage(), next);
        return next;
      });
    },
    [statuses],
  );
  const refresh = useCallback((folder: string) => {
    asked.current.delete(folderKey(folder));
    setRound((current) => current + 1);
  }, []);
  return { offered, dismiss, reviewOffered, dismissReview, refresh };
}
