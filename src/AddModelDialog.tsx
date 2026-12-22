// "Add model ..." in the model menu of Ollama, LM Studio and Magnitude (wiki page `model-install`): search
// GGUF models on Hugging Face, see at once which of their variants run on this computer, and
// install one with a click. The program downloads the model itself; Hangar only asks and shows how
// far it is. Without a search text the most downloaded models are listed. Every request goes
// through the backend, which alone talks to Hugging Face.
//
// Each repo is a card. Closed it already answers the question that matters: its variants counted
// per traffic light and the recommended one with its size and an install button. Its variants
// load once the card comes into view, so a page of twenty does not ask for twenty trees at once.
// Opened it lists every variant in a table: light, quantization with a quality word, size,
// action. An installation's progress stays on the card, opened or closed.

import { useEffect, useId, useRef, useState } from "react";

import { api } from "./api";
import { Dialog } from "./Dialog";
import { getCurrentLanguage, useT, type Translate } from "./i18n";
import { CheckIcon, LockIcon } from "./icons";
import { ServerMark } from "./LocalLlmBadges";
import { SERVER_NAMES, type FitLevel, type InstallServer, type ModelFit } from "./localLlm";
import { fitDots, fitLabel, fitTooltip } from "./modelFit";
import {
  formatDownloads,
  formatSize,
  hubErrorText,
  installFor,
  isActive,
  parseHfPage,
  parseHfVariants,
  parseHubError,
  parseInstallView,
  percentDone,
  progressText,
  splitVariants,
  type HfRepo,
  type HfVariant,
  type HfVariants,
  type HubError,
  type InstallView,
} from "./modelHub";
import {
  qualityLabel,
  repoInstalls,
  repoParts,
  summarizeVariants,
  SUMMARY_LEVELS,
} from "./modelVariants";
import { acceptInstall, useModelInstalls } from "./useModelInstalls";

/** What the dialog asks the backend; the tests answer it from fixtures. */
export interface HubApi {
  search: (server: InstallServer, query: string | null, cursor: string | null) => Promise<unknown>;
  variants: (server: InstallServer, repo: string) => Promise<unknown>;
  install: (server: InstallServer, repo: string, quant: string) => Promise<unknown>;
  cancel: (job: number) => Promise<unknown>;
}

const BACKEND: HubApi = {
  search: api.hfSearch,
  variants: api.hfVariants,
  install: api.modelInstallStart,
  cancel: api.modelInstallCancel,
};

/** How long the typing rests before the search runs. */
export const SEARCH_DELAY_MS = 350;

type Page =
  | { kind: "loading" }
  | { kind: "error"; error: HubError }
  | { kind: "done"; items: HfRepo[]; next?: string; loadingMore: boolean; moreError?: HubError };

type VariantLoad =
  { kind: "loading" } | { kind: "error"; error: HubError } | { kind: "done"; data: HfVariants };

export function AddModelDialog(props: {
  server: InstallServer;
  hub?: HubApi;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const hub = props.hub ?? BACKEND;
  const server = SERVER_NAMES[props.server];
  const installs = useModelInstalls();
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState<Page>({ kind: "loading" });
  const [open, setOpen] = useState<string | null>(null);
  const [variants, setVariants] = useState<Record<string, VariantLoad>>({});
  const [bigShown, setBigShown] = useState<ReadonlySet<string>>(new Set());
  const [startErrors, setStartErrors] = useState<Record<string, HubError>>({});
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);

  /** Runs the search for `text` now; the same text again changes nothing. */
  const apply = (text: string) => {
    if (text === applied) return;
    setPage({ kind: "loading" });
    setApplied(text);
  };

  // The typing rests, then the search runs.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      apply(query.trim());
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
    // `apply` only compares with the text applied last.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, applied]);

  useEffect(() => {
    const request = ++latest.current;
    hub
      .search(props.server, applied === "" ? null : applied, null)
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
    // The backend seam is fixed for the dialog's life; a retry asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied, attempt]);

  const loadMore = () => {
    if (page.kind !== "done" || page.next === undefined || page.loadingMore) return;
    const request = latest.current;
    const cursor = page.next;
    setPage({ ...page, loadingMore: true });
    hub
      .search(props.server, applied === "" ? null : applied, cursor)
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

  const loadVariants = (repo: string) => {
    setVariants((current) => ({ ...current, [repo]: { kind: "loading" } }));
    hub
      .variants(props.server, repo)
      .then((value) => {
        const data = parseHfVariants(value, props.server);
        setVariants((current) => ({
          ...current,
          [repo]:
            data === null
              ? { kind: "error", error: { code: "badAnswer" } }
              : { kind: "done", data },
        }));
      })
      .catch((error: unknown) => {
        setVariants((current) => ({
          ...current,
          [repo]: { kind: "error", error: parseHubError(error) },
        }));
      });
  };

  /** A card came into view: its variants load once, for the summary. */
  const want = (repo: HfRepo) => {
    if (repo.gated || variants[repo.id] !== undefined) return;
    loadVariants(repo.id);
  };

  const toggle = (repo: HfRepo) => {
    setOpen(open === repo.id ? null : repo.id);
    if (!repo.gated && variants[repo.id]?.kind === "error") loadVariants(repo.id);
  };

  const install = (repo: string, quant: string) => {
    const key = `${repo}:${quant}`;
    setStartErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)),
    );
    setStarting((current) => new Set(current).add(key));
    hub
      .install(props.server, repo, quant)
      .then((value) => {
        if (parseInstallView(value) !== null) acceptInstall(value);
      })
      .catch((error: unknown) => {
        setStartErrors((current) => ({ ...current, [key]: parseHubError(error) }));
      })
      .finally(() => {
        setStarting((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      });
  };

  const cancel = (job: number) => hub.cancel(job);

  const language = getCurrentLanguage();
  const heading = applied === "" ? t("hf.popular") : t("hf.resultsFor", { query: applied });

  return (
    <Dialog labelledBy={`${id}-title`} className="hf-dialog" onClose={props.onClose}>
      <h2 id={`${id}-title`} className="hf-title">
        <ServerMark id={props.server} size={16} />
        {t("hf.title", { server })}
      </h2>
      <input
        className="launcher-input"
        type="search"
        aria-label={t("hf.searchLabel")}
        placeholder={t("hf.searchPlaceholder")}
        value={query}
        spellCheck={false}
        autoComplete="off"
        data-autofocus
        onChange={(event) => {
          setQuery(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            apply(query.trim());
          }
        }}
      />
      <Legend server={props.server} t={t} />
      <div className="launcher-section hf-heading" id={`${id}-heading`}>
        {heading}
      </div>
      <div className="hf-list" aria-busy={page.kind === "loading"}>
        {page.kind === "loading" && (
          <p className="hf-state" role="status">
            {props.server === "magnitude" ? t("hf.checkingMagnitude") : t("hf.loading")}
          </p>
        )}
        {page.kind === "error" && (
          <div className="hf-state" role="alert">
            <p className="error-text">{hubErrorText(page.error, server, t)}</p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setPage({ kind: "loading" });
                setAttempt((count) => count + 1);
              }}
            >
              {t("hf.retry")}
            </button>
          </div>
        )}
        {page.kind === "done" && page.items.length === 0 && (
          <p className="hf-state" role="status">
            {t("hf.none")}
          </p>
        )}
        {page.kind === "done" && page.items.length > 0 && (
          <ul className="hf-cards" aria-labelledby={`${id}-heading`}>
            {page.items.map((repo) => (
              <RepoCard
                key={repo.id}
                repo={repo}
                server={props.server}
                open={open === repo.id}
                load={variants[repo.id]}
                installs={installs}
                starting={starting}
                startErrors={startErrors}
                showBig={bigShown.has(repo.id)}
                onSeen={() => {
                  want(repo);
                }}
                onToggle={() => {
                  toggle(repo);
                }}
                onShowBig={() => {
                  setBigShown((current) => new Set(current).add(repo.id));
                }}
                onInstall={install}
                onCancel={cancel}
                onRetryLoad={() => {
                  loadVariants(repo.id);
                }}
                t={t}
                language={language}
              />
            ))}
          </ul>
        )}
        {page.kind === "done" && page.next !== undefined && (
          <div className="hf-more">
            <button
              type="button"
              className="secondary-button"
              disabled={page.loadingMore}
              onClick={loadMore}
            >
              {page.loadingMore ? t("hf.loading") : t("hf.more")}
            </button>
            {page.moreError !== undefined && (
              <span className="error-text" role="alert">
                {" "}
                {hubErrorText(page.moreError, server, t)}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="hf-footer">
        <p className="hf-footer-hint">{t("hf.footer", { server })}</p>
        <button type="button" className="secondary-button" onClick={props.onClose}>
          {t("common.close")}
        </button>
      </div>
    </Dialog>
  );
}

/** The light as dots in its color plus its word: never color alone. */
function FitTag(props: { fit: ModelFit; t: Translate; language: string; word?: string }) {
  const { fit, t } = props;
  return (
    <span className={`hf-fit fit-${fit.level}`} title={fitTooltip(fit, t, props.language)}>
      <span className="hf-fit-dots" aria-hidden="true">
        {fitDots(fit.level)}
      </span>
      <span className="hf-fit-word">{props.word ?? fitLabel(fit.level, t)}</span>
    </span>
  );
}

/** One line above the list that says what the three lights mean. */
function Legend({ server, t }: { server: InstallServer; t: Translate }) {
  const entries: { level: FitLevel; text: string }[] = [
    { level: "green", text: t("hf.legendGreen") },
    { level: "yellow", text: t("hf.legendYellow") },
  ];
  // Magnitude offers nothing it cannot run, so there is no red to explain.
  if (server !== "magnitude") entries.push({ level: "red", text: t("hf.legendRed") });
  return (
    <p className="hf-legend">
      {entries.map((entry) => (
        <span key={entry.level} className="hf-legend-item">
          <span className={`hf-fit-dots fit-${entry.level}`} aria-hidden="true">
            {fitDots(entry.level)}
          </span>
          <strong>{fitLabel(entry.level, t)}</strong> {entry.text}
        </span>
      ))}
    </p>
  );
}

/** Whether the element has come into view once; without IntersectionObserver at once. */
function useSeen(element: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const target = element.current;
    if (seen || target === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(target);
    return () => {
      observer.disconnect();
    };
  }, [element, seen]);
  return seen;
}

/** What a card needs to start, follow and cancel installations of its repo's variants. */
interface InstallProps {
  server: InstallServer;
  installs: readonly InstallView[];
  starting: ReadonlySet<string>;
  startErrors: Readonly<Record<string, HubError>>;
  onInstall: (repo: string, quant: string) => void;
  onCancel: (job: number) => Promise<unknown>;
  t: Translate;
  language: string;
}

function RepoCard(
  props: InstallProps & {
    repo: HfRepo;
    open: boolean;
    load: VariantLoad | undefined;
    showBig: boolean;
    onSeen: () => void;
    onToggle: () => void;
    onShowBig: () => void;
    onRetryLoad: () => void;
  },
) {
  const { repo, load, t, language } = props;
  const server = SERVER_NAMES[props.server];
  const card = useRef<HTMLLIElement>(null);
  const seen = useSeen(card);
  const tableId = useId();
  const nameId = useId();
  const { onSeen } = props;
  useEffect(() => {
    if (seen) onSeen();
    // Once it is in view; the callback is new on every render of the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen]);

  const { owner, name } = repoParts(repo.id);
  const meta = [
    owner === "" ? "" : t("hf.by", { owner }),
    t("hf.downloads", { count: formatDownloads(repo.downloads, language) }),
    repo.license === undefined
      ? t("hf.licenseUnknown")
      : t("hf.license", { license: repo.license }),
  ].filter((part) => part !== "");
  const data = load?.kind === "done" ? load.data : null;
  const gated = repo.gated || data?.gated === true;
  const variants = data === null || gated ? [] : data.variants;

  return (
    <li ref={card} className={props.open ? "hf-card open" : "hf-card"} aria-labelledby={nameId}>
      <div className="hf-card-head">
        <h3 id={nameId} className="hf-card-name" title={repo.id}>
          {name}
        </h3>
        {gated && (
          <span className="hf-badge warn">
            <LockIcon size={12} />
            {t("hf.gated")}
          </span>
        )}
      </div>
      <p className="hf-card-meta">{meta.join(" · ")}</p>
      {gated ? <p className="hf-note">{t("hf.gatedHint", { server })}</p> : <Summary {...props} />}
      <RepoProgress {...props} repo={repo.id} />
      {variants.length > 0 && (
        <button
          type="button"
          className="link-button hf-toggle"
          aria-expanded={props.open}
          aria-controls={tableId}
          onClick={props.onToggle}
        >
          <span className="hf-chevron" aria-hidden="true">
            {props.open ? "▾" : "▸"}
          </span>
          {props.open ? t("hf.hideVariants") : t("hf.showVariants", { count: variants.length })}
        </button>
      )}
      {props.open && data !== null && !gated && (
        <div id={tableId}>
          <VariantTable {...props} repo={repo.id} variants={variants} multiFile={data.multiFile} />
        </div>
      )}
    </li>
  );
}

/**
 * The closed card's answer: the variants counted per light, the recommended one with its size
 * and the button that installs it. While the variants load, one calm line.
 */
function Summary(
  props: InstallProps & {
    repo: HfRepo;
    open: boolean;
    load: VariantLoad | undefined;
    onRetryLoad: () => void;
  },
) {
  const { load, t, language } = props;
  const server = SERVER_NAMES[props.server];
  if (load === undefined || load.kind === "loading") {
    return <p className="hf-note">{t("hf.variantsLoading")}</p>;
  }
  if (load.kind === "error") {
    return (
      <p className="hf-note error-text" role="alert">
        {hubErrorText(load.error, server, t)}{" "}
        <button type="button" className="link-button" onClick={props.onRetryLoad}>
          {t("hf.retry")}
        </button>
      </p>
    );
  }
  const { variants, multiFile } = load.data;
  const multiText =
    multiFile === 1
      ? t("hf.multiFileOne", { server })
      : t("hf.multiFile", { count: multiFile, server });
  if (variants.length === 0) {
    return <p className="hf-note">{multiFile > 0 ? multiText : t("hf.noVariants")}</p>;
  }
  const summary = summarizeVariants(variants);
  const pick = summary.recommended;
  return (
    <>
      <p className="hf-summary">
        <span className="sr-only">{t("hf.summaryLabel")}: </span>
        {SUMMARY_LEVELS.filter((level) => summary.counts[level] > 0).map((level) => (
          <span key={level} className={`hf-count fit-${level}`}>
            <span className="hf-fit-dots" aria-hidden="true">
              {fitDots(level)}
            </span>
            <span className="hf-count-text">
              {t("hf.summaryCount", { label: fitLabel(level, t), count: summary.counts[level] })}
            </span>
          </span>
        ))}
        {multiFile > 0 && (
          <span className="hf-count hf-count-multi" title={multiText}>
            {t("hf.multiFileShort", { count: multiFile })}
            <span className="sr-only"> ({multiText})</span>
          </span>
        )}
      </p>
      {/* Opened, the table shows the recommended variant with its strong button. */}
      {props.open ? null : pick === null ? (
        <p className="hf-note">{t("hf.noPick")}</p>
      ) : (
        <div className="hf-pick">
          <span className="hf-pick-label">{t("hf.recommended")}</span>
          <span className="hf-pick-what">
            <span className="hf-quant">{pick.quant}</span>
            <span className="hf-pick-detail">
              {[qualityLabel(pick.quant, t), formatSize(pick.size, language)]
                .filter((part) => part !== "")
                .join(" · ")}
            </span>
          </span>
          <FitTag fit={pick.fit} t={t} language={language} />
          <span className="hf-pick-action">
            <InstallAction {...props} repo={props.repo.id} quant={pick.quant} strong />
          </span>
        </div>
      )}
    </>
  );
}

/** The button of one variant, or what stands in its place while it runs or once it is in. */
function InstallAction(props: InstallProps & { repo: string; quant: string; strong: boolean }) {
  const { t } = props;
  const server = SERVER_NAMES[props.server];
  const key = `${props.repo}:${props.quant}`;
  const view = installFor(props.installs, props.server, props.repo, props.quant);
  if (view?.phase === "done") {
    return (
      <span className="hf-done">
        <CheckIcon size={13} />
        {t("hf.installed")}
      </span>
    );
  }
  const active = view !== undefined && isActive(view);
  const busy = active || props.starting.has(key);
  const failed = view?.phase === "failed" ? view.error : undefined;
  const full = t("hf.install", { server });
  // The strong button names the program; the quiet ones in the table say only "Install", the
  // column and the row say the rest (and the accessible name says all of it).
  const label = busy
    ? t("hf.running")
    : failed === undefined
      ? props.strong
        ? full
        : t("hf.installShort")
      : failed.code === "cancelled"
        ? t("hf.installAgain", { server })
        : t("hf.retry");
  return (
    <button
      type="button"
      // One strong button per card: the recommended variant; the others stay quiet.
      className={props.strong ? "primary-button" : "secondary-button"}
      disabled={busy}
      aria-label={busy ? undefined : `${failed === undefined ? full : label}: ${props.quant}`}
      onClick={() => {
        props.onInstall(props.repo, props.quant);
      }}
    >
      {label}
    </button>
  );
}

/**
 * The installations of this repo, on the card itself, so they stay in sight whether the card is
 * open or not: a bar with its line while one runs, then what came of it.
 */
function RepoProgress(props: InstallProps & { repo: string }) {
  const { t, language } = props;
  const server = SERVER_NAMES[props.server];
  const views = repoInstalls(props.installs, props.server, props.repo);
  const startErrors = Object.entries(props.startErrors).filter(([key]) =>
    key.startsWith(`${props.repo}:`),
  );
  // Magnitude confirms a cancel a moment later; until then the button rests. Per job: how many
  // refusals were known at the click, or that the request itself failed.
  const [asked, setAsked] = useState<ReadonlyMap<number, number | "failed">>(new Map());
  if (views.length === 0 && startErrors.length === 0) return null;
  return (
    <div className="hf-installs">
      {views.map((view) => {
        const percent = percentDone(view);
        const failed = view.phase === "failed" ? view.error : undefined;
        const cancelled = failed?.code === "cancelled";
        const request = asked.get(view.job);
        const refusals = view.cancelRefused ?? 0;
        const waiting = request === refusals;
        const refused = request === "failed" || (typeof request === "number" && refusals > request);
        return (
          <div key={view.job} className="hf-install">
            {isActive(view) && (
              <>
                <div className="hf-progress-line">
                  <span className="hf-quant">{view.quant}</span>
                  {/* No live region: the line changes four times a second; the bar has the value. */}
                  <span className="hf-progress-text">{progressText(view, t, language)}</span>
                  {(props.server === "ollama" ||
                    (props.server === "magnitude" && view.phase !== "finishing")) && (
                    <button
                      type="button"
                      className="link-button"
                      disabled={waiting}
                      onClick={() => {
                        if (props.server === "magnitude") {
                          setAsked((current) => new Map(current).set(view.job, refusals));
                        }
                        props.onCancel(view.job).catch(() => {
                          setAsked((current) => new Map(current).set(view.job, "failed"));
                        });
                      }}
                    >
                      {t("hf.cancel")}
                    </button>
                  )}
                </div>
                <div
                  className={percent === null ? "hf-bar indeterminate" : "hf-bar"}
                  role="progressbar"
                  aria-label={t("hf.progressLabel", { model: `${props.repo} ${view.quant}` })}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  {...(percent === null ? {} : { "aria-valuenow": percent })}
                >
                  <span style={{ width: `${String(percent ?? 100)}%` }} />
                </div>
                {refused && (
                  <p className="hf-note error-text" role="alert">
                    {t("hf.cancelFailed", { server })}
                  </p>
                )}
                <p className="hf-note">
                  {props.server === "ollama"
                    ? t("hf.continuesOllama")
                    : t("hf.continues", { server })}
                </p>
              </>
            )}
            {view.phase === "done" && (
              <p className="hf-note ok" role="status">
                {view.already ? t("hf.alreadyInstalled", { server }) : t("hf.done", { server })}
              </p>
            )}
            {failed !== undefined && (
              <p
                className={cancelled ? "hf-note" : "hf-note error-text"}
                role={cancelled ? "status" : "alert"}
              >
                {cancelled
                  ? props.server === "magnitude"
                    ? t("hf.cancelledMagnitude")
                    : t("hf.cancelled")
                  : hubErrorText(failed, server, t)}
              </p>
            )}
          </div>
        );
      })}
      {startErrors.map(([key, error]) => (
        <p key={key} className="hf-note error-text" role="alert">
          {hubErrorText(error, server, t)}
        </p>
      ))}
    </div>
  );
}

/**
 * The opened card: every variant in a table, light, quantization with its quality word, size and
 * action. Those too big for this computer wait behind one line, unless nothing else is left.
 */
function VariantTable(
  props: InstallProps & {
    repo: string;
    variants: readonly HfVariant[];
    multiFile: number;
    showBig: boolean;
    onShowBig: () => void;
  },
) {
  const { t, language } = props;
  const server = SERVER_NAMES[props.server];
  const { shown, tooBig, allTooBig } = splitVariants(props.variants);
  const rows = props.showBig ? [...shown, ...tooBig] : shown;
  return (
    <div className="hf-variants">
      {allTooBig && <p className="hf-note">{t("hf.allTooBig")}</p>}
      <table className="hf-table">
        <thead>
          <tr>
            <th scope="col">{t("hf.col.fit")}</th>
            <th scope="col">{t("hf.col.variant")}</th>
            <th scope="col" className="hf-num">
              {t("hf.col.size")}
            </th>
            <th scope="col">
              <span className="sr-only">{t("hf.col.action")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((variant) => (
            <tr key={variant.quant} className="hf-variant">
              <td>
                <FitTag
                  fit={variant.fit}
                  t={t}
                  language={language}
                  {...(variant.fit.level === "red" ? { word: t("hf.tooBigForPc") } : {})}
                />
              </td>
              <td>
                <span className="hf-quant">{variant.quant}</span>
                <span className="hf-quality">{qualityLabel(variant.quant, t)}</span>
                {variant.recommended && <span className="hf-badge ok">{t("hf.recommended")}</span>}
              </td>
              <td className="hf-num hf-size">{formatSize(variant.size, language)}</td>
              <td className="hf-action">
                <InstallAction {...props} quant={variant.quant} strong={variant.recommended} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!props.showBig && tooBig.length > 0 && (
        <p className="hf-note">
          {tooBig.length === 1
            ? t("hf.tooBigHiddenOne")
            : t("hf.tooBigHidden", { count: tooBig.length })}{" "}
          <button type="button" className="link-button" onClick={props.onShowBig}>
            {t("hf.showTooBig")}
          </button>
        </p>
      )}
      {props.multiFile > 0 && (
        <p className="hf-note">
          {props.multiFile === 1
            ? t("hf.multiFileOne", { server })
            : t("hf.multiFile", { count: props.multiFile, server })}
        </p>
      )}
    </div>
  );
}
