import { useEffect, useId, useState } from "react";

import {
  dayInputValue,
  dayWindow,
  formatDayLong,
  parseDailyReview,
  type DailyReview,
} from "./dailyReview";
import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import { todayIsEmpty, todayNumbers } from "./todayNumbers";
import { useCostReport } from "./useCosts";

type Load = { kind: "loading" } | { kind: "ready"; review: DailyReview } | { kind: "failed" };

interface Props {
  language: string;
  /** The answer of `daily_review` for `[start, end)`. */
  load: (start: number, end: number) => Promise<unknown>;
  /** "All details": the full daily review of today. */
  onDetails: () => void;
  onClose: () => void;
  /** The clock, for tests. */
  now?: () => Date;
}

const systemNow = () => new Date();

/**
 * One calm card for the day: sessions, finished turns, changed files and cost. The whole review
 * with its projects, times and commits is one step further ("All details").
 */
export function TodayCard({ language, load, onDetails, onClose, now = systemNow }: Props) {
  const t = useT();
  const titleId = useId();
  const report = useCostReport();
  const [state, setState] = useState<Load>({ kind: "loading" });
  const [day] = useState(() => now());

  useEffect(() => {
    let live = true;
    const { start, end } = dayWindow(day);
    load(start, end)
      .then((value) => {
        if (!live) return;
        const review = parseDailyReview(value);
        setState(review === null ? { kind: "failed" } : { kind: "ready", review });
      })
      .catch(() => {
        if (live) setState({ kind: "failed" });
      });
    return () => {
      live = false;
    };
  }, [day, load]);

  // The cost of the card's day: the report moves on to the next one at midnight.
  const cost = report?.days.find((entry) => entry.day === dayInputValue(day));
  const numbers = state.kind === "ready" ? todayNumbers(state.review, cost, language) : null;
  const tiles =
    numbers === null
      ? []
      : [
          { label: t("today.sessions"), value: String(numbers.sessions) },
          { label: t("today.turns"), value: String(numbers.turns) },
          { label: t("today.files"), value: String(numbers.files) },
          { label: t("today.cost"), value: numbers.cost ?? t("today.costNone") },
        ];
  return (
    <Dialog labelledBy={titleId} className="today-card" onClose={onClose}>
      <div className="dialog-header">
        <h2 id={titleId}>{t("today.title")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
          data-autofocus
        >
          <CloseIcon />
        </button>
      </div>
      <p className="muted today-date">{formatDayLong(day, language)}</p>
      {state.kind === "loading" && (
        <p className="muted" role="status">
          {t("review.loading")}
        </p>
      )}
      {state.kind === "failed" && (
        <p className="error-text" role="alert">
          {t("today.failed")}
        </p>
      )}
      {numbers !== null && todayIsEmpty(numbers) && <p className="muted">{t("today.empty")}</p>}
      {numbers !== null && !todayIsEmpty(numbers) && (
        <>
          <dl className="today-tiles">
            {tiles.map((tile) => (
              <div key={tile.label} className="today-tile">
                <dt>{tile.label}</dt>
                <dd>{tile.value}</dd>
              </div>
            ))}
          </dl>
          <p className="muted today-note">{t("today.costNote")}</p>
        </>
      )}
      <div className="dialog-actions">
        <button type="button" className="link-button" onClick={onDetails}>
          {t("today.details")}
        </button>
      </div>
    </Dialog>
  );
}
