import { useEffect, useState } from "react";

import { api, errorText } from "./api";
import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import { parseReview, type InstructionsReview } from "./projectSetup";

interface Props {
  /** A folder the backend knows: a session's working folder or its repository. */
  folder: string;
  onClose: () => void;
  /** The text was passed on: the caller asks for the folder's status again. */
  onAllowed: () => void;
}

/**
 * Review of a project's own HANGAR.md (ADR 0033, "Trust"): the text exactly as the agents would
 * get it, and one button that lets this text, by its fingerprint, reach them. The focus starts on
 * Cancel, so Enter never passes a text on unread.
 */
export function ProjectInstructionsDialog({ folder, onClose, onAllowed }: Props) {
  const t = useT();
  const [review, setReview] = useState<InstructionsReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .projectInstructionsReview(folder)
      .then((value) => {
        if (!live) return;
        const parsed = parseReview(value);
        if (parsed === null) setError(t("setup.loadFailed", { error: t("error.unknown") }));
        else setReview(parsed);
      })
      .catch((e: unknown) => {
        if (live) setError(t("setup.loadFailed", { error: errorText(e) }));
      });
    return () => {
      live = false;
    };
  }, [folder, t]);

  const allow = async () => {
    if (review === null) return;
    setBusy(true);
    setError(null);
    try {
      await api.projectInstructionsAllow(folder, review.fingerprint);
      setReview({ ...review, allowed: true });
      onAllowed();
    } catch (e: unknown) {
      setError(t("setup.review.failed", { error: errorText(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog labelledBy="review-title" className="project-setup" onClose={onClose}>
      <div className="dialog-header">
        <h2 id="review-title">{t("setup.review.title")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {review === null && error === null && (
        <p className="muted" role="status">
          {t("setup.loading")}
        </p>
      )}
      {review !== null && (
        <>
          <p>{t("setup.review.intro")}</p>
          <p className="setup-file-path selectable" title={review.path}>
            {review.path}
          </p>
          <pre className="setup-preview setup-review-text selectable">{review.text}</pre>
          {review.allowed && <p role="status">{t("setup.review.allowed")}</p>}
          {review.hidden !== null && (
            <p className="error-text" role="alert">
              {t("setup.review.hidden", { character: review.hidden })}
            </p>
          )}
          {review.nestedComments && (
            <p className="error-text" role="alert">
              {t("setup.review.nested")}
            </p>
          )}
        </>
      )}
      {error !== null && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="secondary-button" data-autofocus onClick={onClose}>
          {review?.allowed === true ? t("common.close") : t("common.cancel")}
        </button>
        {review !== null && !review.allowed && review.hidden === null && !review.nestedComments && (
          <button
            type="button"
            className="primary-button"
            disabled={busy}
            aria-busy={busy}
            onClick={() => void allow()}
          >
            {t("setup.review.allow")}
          </button>
        )}
      </div>
    </Dialog>
  );
}
