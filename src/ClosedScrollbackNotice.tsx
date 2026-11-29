import { useT } from "./i18n";

interface Props {
  /** "Keep": the notice goes for good, the setting stays on. */
  onKeep: () => void;
  /** "Turn off and delete": the setting goes off, which deletes every kept history. */
  onTurnOff: () => void;
}

/**
 * The one notice after the first kept history of a closed session (ADR 0034): what is kept,
 * where, for how long and that it is not encrypted, with the choice to keep it or turn it off.
 * The backend reports it until one of the two is chosen (`notice_pending`, answered through
 * `set_enabled`), so a reload or quit before the click does not lose it.
 */
export function ClosedScrollbackNotice({ onKeep, onTurnOff }: Props) {
  const t = useT();
  return (
    <div className="link-notice closed-scrollback-notice" role="status">
      <span>{t("closedNotice.text")}</span>
      <div className="link-actions">
        <button type="button" className="secondary-button" onClick={onTurnOff}>
          {t("closedNotice.off")}
        </button>
        <button type="button" className="secondary-button" onClick={onKeep}>
          {t("closedNotice.keep")}
        </button>
      </div>
    </div>
  );
}
