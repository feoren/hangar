// The notice above "New session" in the sidebar about Hangar's own update.

import { api } from "./api";
import { useT } from "./i18n";
import { externalUpdateText } from "./updateStatus";
import { DOWNLOAD_PAGE, type UpdateState } from "./useUpdater";
import { displayVersion } from "./version";

/**
 * The answers to a manual check (checking, up to date, failed), an update Hangar does not install
 * itself, one whose installation takes long, and an attempt without a confirmed password. Otherwise
 * an available update shows only as the button in the header.
 */
export function UpdateNotice({ state, onDismiss }: { state: UpdateState; onDismiss: () => void }) {
  const t = useT();

  switch (state.kind) {
    case "checking":
      return state.manual ? (
        <div className="notice">
          <span className="notice-text">{t("update.checking")}</span>
        </div>
      ) : null;
    case "current": {
      const text = t("update.current", {
        version: displayVersion(state.version, t("version.beta")),
      });
      return (
        <div className="notice">
          <span className="notice-text" title={text}>
            {text}
          </span>
          <button type="button" className="link-button" onClick={onDismiss}>
            {t("common.ok")}
          </button>
        </div>
      );
    }
    case "available":
      return state.denied ? (
        <div className="notice wrap-notice" role="status">
          <span className="notice-text">{t("update.denied")}</span>
          <DownloadButton onDismiss={onDismiss} />
          <button type="button" className="link-button" onClick={onDismiss}>
            {t("common.ok")}
          </button>
        </div>
      ) : null;
    case "installing":
      return state.waiting ? (
        <div className="notice wrap-notice" role="status">
          <span className="notice-text">{t("update.waiting")}</span>
        </div>
      ) : null;
    case "external":
      return (
        <div className="notice wrap-notice" role="status">
          <span className="notice-text">{externalUpdateText(state, t)}</span>
          {state.how === "manual" && <DownloadButton onDismiss={onDismiss} />}
          <button type="button" className="link-button" onClick={onDismiss}>
            {t("common.ok")}
          </button>
        </div>
      );
    case "error":
      return (
        <div className="notice wrap-notice error-notice" role="alert">
          <span className="notice-text">{state.message}</span>
          <button type="button" className="link-button" onClick={onDismiss}>
            {t("common.ok")}
          </button>
        </div>
      );
    default:
      return null;
  }
}

function DownloadButton({ onDismiss }: { onDismiss: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      className="link-button"
      onClick={() => {
        void api.openWebUrl(DOWNLOAD_PAGE).catch(() => undefined);
        onDismiss();
      }}
    >
      {t("update.openDownloads")}
    </button>
  );
}
