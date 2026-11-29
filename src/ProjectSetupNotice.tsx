// The quiet offers above an agent session (ADR 0033), one line like the limit rescue's bar: "Set
// up project" for a project without an agent setup, "Read" for a project whose own HANGAR.md the
// agents do not get yet. The x hides the offer for good on this machine (the review offer only
// for the file's current text).

import { useT } from "./i18n";
import { CloseIcon } from "./icons";

interface Props {
  /** `setup`: no agent setup yet; `review`: a HANGAR.md waits to be read. */
  offer: "setup" | "review";
  onAction: () => void;
  onDismiss: () => void;
}

export function ProjectSetupNotice({ offer, onAction, onDismiss }: Props) {
  const t = useT();
  const review = offer === "review";
  const text = t(review ? "setup.review.offer" : "setup.offer");
  const dismiss = t(review ? "setup.review.offerDismiss" : "setup.offerDismiss");
  return (
    <div className="limit-notice setup-notice" role="status">
      <span className="limit-notice-text" title={text}>
        {text}
      </span>
      <button type="button" className="limit-notice-action" onClick={onAction}>
        {t(review ? "setup.review.offerAction" : "setup.offerAction")}
      </button>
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
