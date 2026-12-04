// The notice above a Claude Code session whose last turn ended on an API error (`StopFailure`,
// ADR 0016), quiet like the limit rescue's bar: what went wrong in plain words, the server's own
// words below it, and an x to close it. It goes by itself with the session's next prompt.

import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import { failureText, type TurnFailure } from "./turnFailures";

interface Props {
  failure: TurnFailure;
  onDismiss: () => void;
}

export function TurnFailureNotice({ failure, onDismiss }: Props) {
  const t = useT();
  const text = failureText(failure, t);
  const detail =
    failure.detail === null ? null : t("turnFailure.server", { detail: failure.detail });
  const dismiss = t("turnFailure.dismiss");
  return (
    <div className="limit-notice turn-failure-notice" role="status">
      <span className="turn-failure-texts">
        <span className="limit-notice-text">{text}</span>
        {detail !== null && (
          <span className="turn-failure-detail" title={detail}>
            {detail}
          </span>
        )}
      </span>
      <button
        type="button"
        className="icon-button limit-notice-close"
        aria-label={dismiss}
        title={dismiss}
        onClick={onDismiss}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
