// The limit rescue's bar above a Claude Code session's terminal (ADR 0029): quiet like Hangar's
// own bar, one line. A high or reached limit offers the handover to another installed program
// and, once reached, a message that starts at the reset; a message set for the reset says when it
// goes out and can be cancelled. It keeps its own clock, so the app does not render for it.

import type { Profile } from "./api";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import {
  formatClock,
  limitState,
  LIMITS_POLL_MS,
  noticeKey,
  rescueOffer,
  resetStartAt,
  type SessionLimits,
} from "./limitRescue";
import { useClock } from "./useClock";

interface Props {
  /** The session's limits as its status line left them; missing: none known. */
  limits: SessionLimits | undefined;
  /** The program the handover is offered to (limitRescue.ts `rescueTarget`); `null`: none. */
  target: Profile | null;
  /** A timed message of this session goes out then (epoch milliseconds); `null`: none. */
  startAt: number | null;
  /** The notice the person closed (limitRescue.ts `noticeKey`); it stays hidden until it changes. */
  dismissed: string | null;
  language: string;
  onHandOver: (profile: Profile) => void;
  /**
   * `startAt`: when the message is to go out (limitRescue.ts `resetStartAt`); `label`: that time
   * as the notice says it, for the editor.
   */
  onStartAtReset: (startAt: number, label: string) => void;
  onCancelStart: () => void;
  onDismiss: (key: string) => void;
}

export function LimitNotice({
  limits,
  target,
  startAt,
  dismissed,
  language,
  onHandOver,
  onStartAtReset,
  onCancelStart,
  onDismiss,
}: Props) {
  const t = useT();
  const now = useClock(LIMITS_POLL_MS);
  if (startAt !== null) {
    return (
      <div className="limit-notice" role="status">
        <span className="limit-notice-text">
          {t("limit.startsAt", { time: formatClock(startAt, now, language) })}
        </span>
        <button type="button" className="limit-notice-action" onClick={onCancelStart}>
          {t("limit.cancelStart")}
        </button>
      </div>
    );
  }
  const state = limitState(limits, now);
  const offer = rescueOffer(state, target);
  const key = noticeKey(state);
  if (state.kind === "clear" || offer === null || key === dismissed) return null;
  const limit = t(state.window === "fiveHour" ? "limit.fiveHour" : "limit.sevenDay");
  const time = state.resetsAt === null ? null : formatClock(state.resetsAt, now, language);
  const text =
    state.kind === "high"
      ? time === null
        ? t("limit.highNoReset", { limit, percent: Math.floor(state.used) })
        : t("limit.high", { limit, percent: Math.floor(state.used), time })
      : time === null
        ? t("limit.reachedNoReset", { limit })
        : t("limit.reached", { limit, time });
  const start = resetStartAt(state);
  return (
    <div className={`limit-notice ${state.kind}`} role="status">
      {/* A narrow pane cuts the line; the full text stays on hover. */}
      <span className="limit-notice-text" title={text}>
        {text}
      </span>
      {offer.handover && target !== null && (
        <button
          type="button"
          className="limit-notice-action"
          onClick={() => {
            onHandOver(target);
          }}
        >
          {t("limit.handOver", { program: target.name })}
        </button>
      )}
      {offer.startAtReset && start !== null && (
        <button
          type="button"
          className="limit-notice-action"
          onClick={() => {
            onStartAtReset(start, formatClock(start, now, language));
          }}
        >
          {t("limit.startAtReset")}
        </button>
      )}
      <button
        type="button"
        className="icon-button limit-notice-close"
        aria-label={t("limit.dismiss")}
        title={t("limit.dismiss")}
        onClick={() => {
          onDismiss(key);
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
