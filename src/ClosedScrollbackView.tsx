import { useEffect, useId, useRef, useState } from "react";

import { hitParts, type ClosedEntry, type ClosedHit, type ClosedMeta } from "./closedScrollback";
import { Dialog } from "./Dialog";
import { formatShortTime } from "./format";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import type { RecentSession } from "./recentlyOpened";

interface Props {
  /** The entry as the search listed it; its text is read when the view opens. */
  meta: ClosedMeta;
  hit: ClosedHit;
  language: string;
  /** Reads the whole entry; `null` when it is gone. */
  load: (key: string) => Promise<ClosedEntry | null>;
  /** "Reopen session": the same program in the same folder. Absent: not offered. */
  onReopen?: ((entry: RecentSession) => void) | undefined;
  onClose: () => void;
}

type Loaded =
  | { kind: "loading" }
  | { kind: "gone" }
  | { kind: "shown"; entry: ClosedEntry; parts: ReturnType<typeof hitParts> };

/**
 * The kept text of a closed session, read only (ADR 0034): its name, folder and date, the whole
 * text with the hit marked and scrolled into view, and "Reopen session" where it can be reopened.
 */
export function ClosedScrollbackView({ meta, hit, language, load, onReopen, onClose }: Props) {
  const t = useT();
  const id = useId();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const mark = useRef<HTMLElement>(null);

  useEffect(() => {
    let cancelled = false;
    load(meta.key)
      .then((entry) => {
        if (cancelled) return;
        setLoaded(
          entry === null
            ? { kind: "gone" }
            : { kind: "shown", entry, parts: hitParts(entry.text, hit) },
        );
      })
      .catch(() => {
        if (!cancelled) setLoaded({ kind: "gone" });
      });
    return () => {
      cancelled = true;
    };
  }, [load, meta.key, hit]);

  useEffect(() => {
    if (loaded.kind === "shown") mark.current?.scrollIntoView({ block: "center" });
  }, [loaded]);

  const reopen = meta.reopen;
  return (
    <Dialog labelledBy={`${id}-title`} className="closed-scrollback" onClose={onClose}>
      <header className="closed-scrollback-head">
        <div className="closed-scrollback-names">
          <h2 id={`${id}-title`}>{meta.title}</h2>
          <p className="closed-scrollback-meta">
            <span title={meta.cwd}>{meta.cwd}</span> ·{" "}
            <time dateTime={new Date(meta.closedAt).toISOString()}>
              {t("closedView.closedAt", {
                date: formatShortTime(new Date(meta.closedAt), language),
              })}
            </time>
          </p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={t("closedView.close")}
          title={t("closedView.close")}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      {loaded.kind === "loading" && (
        <p className="closed-scrollback-note">{t("closedView.loading")}</p>
      )}
      {loaded.kind === "gone" && <p className="closed-scrollback-note">{t("closedView.gone")}</p>}
      {loaded.kind === "shown" && (
        <pre className="closed-scrollback-text" tabIndex={0} aria-label={t("closedView.text")}>
          {loaded.parts === null ? (
            loaded.entry.text
          ) : (
            <>
              {loaded.parts.before}
              <mark ref={mark}>{loaded.parts.match}</mark>
              {loaded.parts.after}
            </>
          )}
        </pre>
      )}
      <footer className="closed-scrollback-foot">
        <span className="closed-scrollback-hint">{t("closedView.readOnly")}</span>
        {reopen !== null && onReopen !== undefined && (
          <button
            type="button"
            className="primary-button"
            data-autofocus
            onClick={() => {
              onReopen(reopen);
            }}
          >
            {t("closedView.reopen")}
          </button>
        )}
      </footer>
    </Dialog>
  );
}
