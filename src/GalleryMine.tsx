import { useCallback, useEffect, useState } from "react";

import { api } from "./api";
import {
  kindLabel,
  parseMine,
  parseProblem,
  problemText,
  type GalleryMine as Mine,
  type GalleryStatus,
} from "./gallery";
import { useT, type MessageKey } from "./i18n";

interface Props {
  onShare: () => void;
  onSignIn: () => void;
}

const STATUS_KEYS: Readonly<Record<GalleryStatus, MessageKey>> = {
  pending: "gallery.statusPending",
  approved: "gallery.statusApproved",
  rejected: "gallery.statusRejected",
};

const UPDATE_KEYS: Readonly<Record<GalleryStatus, MessageKey>> = {
  pending: "gallery.updatePending",
  approved: "gallery.statusApproved",
  rejected: "gallery.updateRejected",
};

type Load =
  | { state: "loading" }
  | { state: "signedOut" }
  | { state: "failed"; text: string }
  | { state: "ready"; entries: Mine[] };

/**
 * "My entries": what the person shared, with where each one stands (waiting, approved, or
 * rejected with the operator's reason) and a waiting update beside an approved entry. Deleting
 * removes the entry on the website; copies others took stay where they are.
 */
export function GalleryMine({ onShare, onSignIn }: Props) {
  const t = useT();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);

  const read = useCallback(() => {
    api
      .galleryMine()
      .then((value) => {
        const entries = parseMine(value);
        setLoad(
          entries === null
            ? { state: "failed", text: t("gallery.err.badResponse") }
            : { state: "ready", entries },
        );
      })
      .catch((failed: unknown) => {
        const problem = parseProblem(failed);
        setLoad(
          problem.kind === "notSignedIn" || problem.kind === "sessionEnded"
            ? { state: "signedOut" }
            : { state: "failed", text: problemText(problem, t) },
        );
      });
  }, [t]);

  useEffect(() => {
    read();
  }, [read]);

  const remove = (id: string) => {
    if (deleting !== null) return;
    setError("");
    setDeleting(id);
    api
      .galleryDelete(id)
      .then(() => {
        setConfirming(null);
        read();
      })
      .catch((failed: unknown) => {
        setConfirming(null);
        setError(problemText(parseProblem(failed), t));
      })
      .finally(() => {
        setDeleting(null);
      });
  };

  return (
    <div className="gallery-body">
      {load.state === "loading" && <p className="muted gallery-status">{t("gallery.loading")}</p>}
      {load.state === "signedOut" && <p className="muted gallery-status">{t("gallery.signIn")}</p>}
      {load.state === "failed" && <p className="gallery-status gallery-problem">{load.text}</p>}
      {error !== "" && <p className="gallery-problem">{error}</p>}
      {load.state === "ready" && load.entries.length === 0 && (
        <p className="muted gallery-status">{t("gallery.mineEmpty")}</p>
      )}
      {load.state === "ready" && load.entries.length > 0 && (
        <ul className="gallery-list">
          {load.entries.map((entry) => (
            <li key={entry.id} className="gallery-mine">
              <div className="gallery-row-head">
                <span className="gallery-row-name">{entry.name}</span>
                <span className="gallery-row-kind">{kindLabel(entry.kind, t)}</span>
                <span className={`gallery-status-chip gallery-status-${entry.status}`}>
                  {t(STATUS_KEYS[entry.status])}
                </span>
              </div>
              {entry.reason !== null && (
                <p className="gallery-reason">{t("gallery.reason", { reason: entry.reason })}</p>
              )}
              {entry.update !== null && (
                <p className="gallery-reason">
                  {t(UPDATE_KEYS[entry.update.status])}
                  {entry.update.reason !== null &&
                    `. ${t("gallery.reason", { reason: entry.update.reason })}`}
                </p>
              )}
              <div className="gallery-inline-actions">
                {confirming === entry.id ? (
                  <>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setConfirming(null);
                      }}
                    >
                      {t("common.cancel")}
                    </button>
                    <button
                      type="button"
                      className="primary-button danger"
                      disabled={deleting !== null}
                      onClick={() => {
                        remove(entry.id);
                      }}
                    >
                      {deleting === entry.id ? t("gallery.deleting") : t("gallery.deleteConfirm")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setConfirming(entry.id);
                    }}
                  >
                    {t("gallery.delete")}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="gallery-actions">
        {load.state === "signedOut" && (
          <button type="button" className="primary-button" onClick={onSignIn}>
            {t("gallery.signInAction")}
          </button>
        )}
        {load.state === "ready" && (
          <button type="button" className="primary-button" onClick={onShare}>
            {t("gallery.share")}
          </button>
        )}
      </div>
    </div>
  );
}
