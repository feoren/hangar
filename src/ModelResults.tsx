// The models a search finds for one server (AddModelDialog.tsx): asks page by page, loads the
// variants of a few models at a time and lets the list grow from the top (modelSearchList.ts), so
// nothing jumps and Hugging Face is asked only for what is looked at. With "Only what runs well"
// the rest is held back and counted. The list is one table: every figure has its column.

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import type { HubApi } from "./AddModelDialog";
import { useT, type MessageKey } from "./i18n";
import { SERVER_NAMES, type InstallServer } from "./localLlm";
import { memoryName, type MemoryKind } from "./memorySplit";
import { MemoryKey } from "./MemorySplitBar";
import { ColumnHead } from "./ModelColumns";
import { ModelCard, PlaceholderCells, type CardInstalls } from "./ModelCard";
import {
  hubErrorText,
  parseHfPage,
  parseHfVariants,
  parseHubError,
  type HfRepo,
  type HubError,
} from "./modelHub";
import { CARD_STEP, shownModels, SMALL_QUERY, stopsAll, type VariantLoad } from "./modelSearchList";

type Page =
  | { kind: "loading" }
  | { kind: "error"; error: HubError }
  | { kind: "done"; items: HfRepo[]; next?: string; loadingMore: boolean; moreError?: HubError };

interface Props extends CardInstalls {
  hub: HubApi;
  /** The search text in force; empty: the most downloaded models. */
  query: string;
  onlyGood: boolean;
  onOnlyGood: (value: boolean) => void;
}

/** Without an observer (tests, very old web views) everything counts as in view. */
const OBSERVES = () => typeof IntersectionObserver !== "undefined";

export function ModelResults(props: Props) {
  const { hub, query, onlyGood } = props;
  const t = useT();
  const id = useId();
  const server = SERVER_NAMES[props.server];
  const [page, setPage] = useState<Page>({ kind: "loading" });
  const [loads, setLoads] = useState<Record<string, VariantLoad>>({});
  const [target, setTarget] = useState(CARD_STEP);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** How many cards there were when a button that goes away handed its focus to the list. */
  const parked = useRef<number | null>(null);

  /**
   * A button that asks for more goes away while the answer is on its way, and a lost focus would
   * leave the dialog deaf to Escape and Tab: the list holds it until the first new card is there.
   */
  const park = (from: number) => {
    parked.current = from;
    list.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    const request = ++latest.current;
    hub
      .search(props.server, query === "" ? null : query, null)
      .then((value) => {
        if (request !== latest.current) return;
        const parsed = parseHfPage(value);
        setPage(
          parsed === null
            ? { kind: "error", error: { code: "badAnswer" } }
            : {
                kind: "done",
                items: parsed.items,
                loadingMore: false,
                ...(parsed.next === undefined ? {} : { next: parsed.next }),
              },
        );
      })
      .catch((error: unknown) => {
        if (request === latest.current) setPage({ kind: "error", error: parseHubError(error) });
      });
    return () => {
      latest.current += 1;
    };
    // Server, search and backend are fixed for this list's life (its key); a retry asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const loadMore = () => {
    if (page.kind !== "done" || page.next === undefined || page.loadingMore) return;
    const request = latest.current;
    const cursor = page.next;
    setPage({ ...page, loadingMore: true });
    setTarget(shown.cards.length + CARD_STEP);
    park(shown.cards.length);
    hub
      .search(props.server, query === "" ? null : query, cursor)
      .then((value) => {
        if (request !== latest.current) return;
        const parsed = parseHfPage(value);
        setPage((current) => {
          if (current.kind !== "done") return current;
          if (parsed === null) {
            return { ...current, loadingMore: false, moreError: { code: "badAnswer" } };
          }
          const known = new Set(current.items.map((item) => item.id));
          return {
            kind: "done",
            items: [...current.items, ...parsed.items.filter((item) => !known.has(item.id))],
            loadingMore: false,
            ...(parsed.next === undefined ? {} : { next: parsed.next }),
          };
        });
      })
      .catch((error: unknown) => {
        if (request !== latest.current) return;
        setPage((current) =>
          current.kind === "done"
            ? { ...current, loadingMore: false, moreError: parseHubError(error) }
            : current,
        );
      });
  };

  const loadVariants = (repo: string, kept = false) => {
    const settle = (load: VariantLoad) => {
      setLoads((current) => ({ ...current, [repo]: kept ? { ...load, kept: true } : load }));
    };
    settle({ kind: "loading" });
    hub
      .variants(props.server, repo)
      .then((value) => {
        const data = parseHfVariants(value, props.server);
        settle(
          data === null ? { kind: "error", error: { code: "badAnswer" } } : { kind: "done", data },
        );
      })
      .catch((error: unknown) => {
        settle({ kind: "error", error: parseHubError(error) });
      });
  };

  const items = page.kind === "done" ? page.items : [];
  const shown = shownModels(items, loads, onlyGood, OBSERVES() ? target : Infinity);
  const wanted = shown.wanted.join("\n");
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (wanted === "") return;
    for (const repo of wanted.split("\n")) {
      if (asked.current.has(repo)) continue;
      asked.current.add(repo);
      loadVariants(repo);
    }
    // `loadVariants` is new on every render; what is wanted decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  /** Asks again after an outage: only for what it cut off; the cards already there stay. */
  const resume = () => {
    const cutOff = (load: VariantLoad) =>
      load.kind === "error" && load.kept !== true && stopsAll(load.error);
    for (const [repo, load] of Object.entries(loads)) {
      if (cutOff(load)) asked.current.delete(repo);
    }
    setLoads(Object.fromEntries(Object.entries(loads).filter(([, load]) => !cutOff(load))));
    park(shown.cards.length);
  };

  const count = shown.cards.length;
  const growing = page.kind === "done" && !shown.complete && shown.stopped === undefined;
  /** Enough are shown: more come only once the person gets to the end. */
  const resting = growing && count >= target;
  // The placeholders at the list's end come into view: a few more models.
  useEffect(() => {
    const element = end.current;
    if (!resting || element === null || !OBSERVES()) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setTarget(count + CARD_STEP);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [resting, count]);

  const loading = page.kind === "loading";
  const busy = loading || (growing && !resting) || (page.kind === "done" && page.loadingMore);
  const waiting = busy || resting;
  const noneGood = !waiting && count === 0 && shown.hidden > 0 && shown.stopped === undefined;
  const status = busy
    ? ""
    : page.kind === "done" && items.length > 0 && !noneGood
      ? t("hf.shownStatus", { shown: count, hidden: shown.hidden })
      : "";

  // The focus the list holds goes on to the first new card, or back to the button that brings none.
  useLayoutEffect(() => {
    const from = parked.current;
    const element = list.current;
    if (from === null || element === null) return;
    if (document.activeElement !== element) {
      parked.current = null;
      return;
    }
    const card = element.querySelectorAll<HTMLElement>(".hf-card:not(.hf-skeleton)")[from];
    if (card === undefined && busy) return;
    parked.current = null;
    (card ?? element.querySelector<HTMLElement>(".hf-state button, .hf-more button"))?.focus();
  });

  return (
    <>
      <div className="hf-toolbar">
        <h3 className="hf-heading" id={`${id}-heading`}>
          {query === "" ? t("hf.popular") : t("hf.resultsFor", { query })}
        </h3>
        <span className="hf-filter">
          {shown.hidden > 0 && (
            <span className="hf-hidden">{t("hf.hiddenCount", { count: shown.hidden })}</span>
          )}
          <label>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={onlyGood}
              onChange={(event) => {
                props.onOnlyGood(event.currentTarget.checked);
              }}
            />
            {t("hf.onlyGood")}
          </label>
        </span>
      </div>
      <p className="sr-only" role="status">
        {status}
      </p>
      <div
        ref={list}
        className="hf-list"
        role="group"
        aria-labelledby={`${id}-heading`}
        aria-busy={busy}
        tabIndex={-1}
      >
        {loading && props.server !== "magnitude" && (
          <p className="sr-only" role="status">
            {t("hf.loading")}
          </p>
        )}
        {page.kind === "error" && (
          <div className="hf-state" role="alert">
            <p className="error-text">{hubErrorText(page.error, server, t)}</p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                park(0);
                setPage({ kind: "loading" });
                setAttempt((current) => current + 1);
              }}
            >
              {t("hf.retry")}
            </button>
          </div>
        )}
        {page.kind === "done" && items.length === 0 && (
          <p className="hf-state" role="status">
            {t("hf.none")}
          </p>
        )}
        {(loading || items.length > 0) && (
          <div
            className="hf-table"
            role="table"
            aria-labelledby={`${id}-heading`}
            onFocus={(event) => {
              // With the keyboard, the last card is the end of the list.
              const last = event.currentTarget.querySelectorAll(".hf-card:not(.hf-skeleton)");
              if (resting && last[last.length - 1]?.contains(event.target) === true) {
                setTarget(count + CARD_STEP);
              }
            }}
          >
            <ColumnHead server={props.server} language={props.language} />
            {shown.cards.map((repo) => (
              <ModelCard
                {...props}
                key={repo.id}
                repo={repo}
                load={loads[repo.id]}
                onRetryLoad={() => {
                  loadVariants(repo.id, true);
                }}
              />
            ))}
            {waiting &&
              // The first screen is filled; later one placeholder says that more is coming.
              Array.from({ length: count === 0 ? 4 : 1 }, (_, index) => (
                <div
                  key={`waiting-${String(index)}`}
                  ref={index === 0 ? end : undefined}
                  className="hf-card hf-skeleton"
                  aria-hidden="true"
                >
                  <div className="hf-row">
                    <span className="hf-what hf-blank">
                      <span />
                      <span />
                    </span>
                    <PlaceholderCells />
                  </div>
                </div>
              ))}
          </div>
        )}
        {shown.stopped !== undefined && (
          <div className={count === 0 ? "hf-state" : "hf-more"} role="alert">
            <p className="error-text">{hubErrorText(shown.stopped, server, t)}</p>
            <button type="button" className="secondary-button" onClick={resume}>
              {t("hf.retry")}
            </button>
          </div>
        )}
        {noneGood && (
          <div className="hf-state" role="status">
            <p>
              {/* The search for small models does not suggest itself. */}
              {query.toLowerCase() === SMALL_QUERY.toLowerCase()
                ? t("hf.noneGoodSmall")
                : t("hf.noneGood")}
            </p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                park(0);
                props.onOnlyGood(false);
              }}
            >
              {t("hf.showAll")}
            </button>
          </div>
        )}
        {page.kind === "done" && page.next !== undefined && !waiting && !shown.stopped && (
          <div className="hf-more">
            <button type="button" className="secondary-button" onClick={loadMore}>
              {t("hf.more")}
            </button>
            {page.moreError !== undefined && (
              <p className="error-text" role="alert">
                {hubErrorText(page.moreError, server, t)}
              </p>
            )}
          </div>
        )}
      </div>
      {loading && props.server === "magnitude" ? (
        // In the legend's place: the list stays where it is once the answer is there.
        <p className="hf-legend hf-checking" role="status">
          {t("hf.checkingMagnitude")}
        </p>
      ) : (
        <Legend loads={Object.values(loads)} server={props.server} />
      )}
    </>
  );
}

const LEGEND_TEXTS: Readonly<Record<MemoryKind, MessageKey>> = {
  vram: "split.legendVram",
  ram: "split.legendRam",
  disk: "split.legendDisk",
  unified: "split.legendUnified",
};

/**
 * What the bars' colors mean, for this server: the drive only where it is used, Magnitude's own
 * way or what the figures show. Its line keeps its place while there are no figures yet, so the
 * list above does not jump.
 */
function Legend({ loads, server }: { loads: readonly VariantLoad[]; server: InstallServer }) {
  const t = useT();
  const fits = loads.flatMap((load) =>
    load.kind === "done" ? load.data.variants.map((variant) => variant.fit) : [],
  );
  const splits = fits.flatMap((fit) => (fit.split === undefined ? [] : [fit.split]));
  const disk = server === "magnitude" || splits.some((split) => split.disk > 0);
  const kinds: MemoryKind[] = [
    ...(fits.some((fit) => fit.unified === true)
      ? (["unified"] as const)
      : (["vram", "ram"] as const)),
    ...(disk ? (["disk"] as const) : []),
  ];
  return (
    <p className="hf-legend">
      {splits.length > 0 &&
        kinds.map((kind) => (
          <span key={kind} className="hf-legend-item">
            <MemoryKey kind={kind} />
            <strong>{memoryName(kind, t)}</strong> {t(LEGEND_TEXTS[kind])}
          </span>
        ))}
    </p>
  );
}
