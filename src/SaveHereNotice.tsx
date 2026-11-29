import { useState } from "react";

import { useT } from "./i18n";
import { CloseIcon } from "./icons";

interface Props {
  /** Writes the text in Hangar's notes; runs once however often it is called (`once`). */
  saveHere: () => Promise<void>;
  /** The notice is done: saved here, or dismissed. */
  onDone: () => void;
  onError: (error: unknown) => void;
}

/** One capture Hangar Note did not confirm; `key` tells the notices apart. */
export interface PendingSave {
  key: number;
  saveHere: () => Promise<void>;
}

/**
 * One notice per unconfirmed capture, each with its own "Save in Hangar instead" and closed on
 * its own: a second capture never takes the first one's button away.
 */
export function SaveHereNotices({
  notices,
  onDone,
  onError,
}: {
  notices: readonly PendingSave[];
  onDone: (key: number) => void;
  onError: (error: unknown) => void;
}) {
  return (
    <>
      {notices.map((notice) => (
        <SaveHereNotice
          key={notice.key}
          saveHere={notice.saveHere}
          onDone={() => {
            onDone(notice.key);
          }}
          onError={onError}
        />
      ))}
    </>
  );
}

/**
 * Hangar Note did not confirm a capture (ADR 0027): it may have arrived. The person checks in
 * Hangar Note, or saves it in Hangar instead, with one click.
 */
export function SaveHereNotice({ saveHere, onDone, onError }: Props) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <div className="link-notice" role="alert">
      <span>{t("hangarNote.unconfirmed")}</span>
      <div className="link-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            saveHere().then(onDone, (error: unknown) => {
              onDone();
              onError(error);
            });
          }}
        >
          {t("hangarNote.saveHereInstead")}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t("error.dismiss")}
          title={t("error.dismiss")}
          onClick={onDone}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
