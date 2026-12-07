// "Add model ..." in the model menu of Ollama and LM Studio (wiki page `model-install`): search
// GGUF models on Hugging Face, open one to see its variants with the traffic light of this
// computer and install one with a click. The program downloads the model itself; Hangar only asks
// and shows how far it is. Without a search text the most downloaded models are listed. Every
// request goes through the backend, which alone talks to Hugging Face.

import { useEffect, useId, useRef, useState } from "react";

import { api } from "./api";
import { Dialog } from "./Dialog";
import { getCurrentLanguage, useT, type Translate } from "./i18n";
import { SERVER_NAMES, type InstallServer } from "./localLlm";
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
import { acceptInstall, useModelInstalls } from "./useModelInstalls";

/** What the dialog asks the backend; the tests answer it from fixtures. */
export interface HubApi {
  search: (query: string | null, cursor: string | null) => Promise<unknown>;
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
      .search(applied === "" ? null : applied, null)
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
      .search(applied === "" ? null : applied, cursor)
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
        const data = parseHfVariants(value);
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

  const toggle = (repo: HfRepo) => {
    if (open === repo.id) {
      setOpen(null);
      return;
    }
    setOpen(repo.id);
    if (!repo.gated && variants[repo.id]?.kind !== "done") loadVariants(repo.id);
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

  const cancel = (job: number) => {
    hub.cancel(job).catch(() => undefined);
  };

  const language = getCurrentLanguage();
  const heading = applied === "" ? t("hf.popular") : t("hf.resultsFor", { query: applied });

  return (
    <Dialog labelledBy={`${id}-title`} className="launcher hf-dialog" onClose={props.onClose}>
      <h2 id={`${id}-title`} className="hf-title">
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
      <div className="launcher-section hf-heading">{heading}</div>
      <div className="launcher-list hf-list" aria-busy={page.kind === "loading"}>
        {page.kind === "loading" && (
          <p className="launcher-none" role="status">
            {t("hf.loading")}
          </p>
        )}
        {page.kind === "error" && (
          <p className="launcher-none error-text" role="alert">
            {hubErrorText(page.error, server, t)}{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setPage({ kind: "loading" });
                setAttempt((count) => count + 1);
              }}
            >
              {t("hf.retry")}
            </button>
          </p>
        )}
        {page.kind === "done" && page.items.length === 0 && (
          <p className="launcher-none" role="status">
            {t("hf.none")}
          </p>
        )}
        {page.kind === "done" &&
          page.items.map((repo) => (
            <div key={repo.id} className="hf-repo">
              <button
                type="button"
                className="hf-repo-head"
                aria-expanded={open === repo.id}
                onClick={() => {
                  toggle(repo);
                }}
              >
                <span className="hf-chevron" aria-hidden="true">
                  {open === repo.id ? "▾" : "▸"}
                </span>
                <span className="hf-name">{repo.id}</span>
                <span className="hf-meta">
                  {[
                    t("hf.downloads", { count: formatDownloads(repo.downloads, language) }),
                    repo.license === undefined
                      ? t("hf.licenseUnknown")
                      : t("hf.license", { license: repo.license }),
                  ].join(" · ")}
                </span>
                {repo.gated && <span className="hf-badge warn">{t("hf.gated")}</span>}
              </button>
              {open === repo.id && (
                <div className="hf-body">
                  {repo.gated ? (
                    <p className="hf-note">{t("hf.gatedHint", { server })}</p>
                  ) : (
                    <VariantList
                      repo={repo.id}
                      server={props.server}
                      load={variants[repo.id]}
                      installs={installs}
                      starting={starting}
                      startErrors={startErrors}
                      showBig={bigShown.has(repo.id)}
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
                  )}
                </div>
              )}
            </div>
          ))}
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
      <p className="launcher-hint">{t("hf.footer", { server })}</p>
      <div className="dialog-actions">
        <button type="button" className="secondary-button" onClick={props.onClose}>
          {t("common.close")}
        </button>
      </div>
    </Dialog>
  );
}

function VariantList(props: {
  repo: string;
  server: InstallServer;
  load: VariantLoad | undefined;
  installs: readonly InstallView[];
  starting: ReadonlySet<string>;
  startErrors: Readonly<Record<string, HubError>>;
  showBig: boolean;
  onShowBig: () => void;
  onInstall: (repo: string, quant: string) => void;
  onCancel: (job: number) => void;
  onRetryLoad: () => void;
  t: Translate;
  language: string;
}) {
  const { t, load } = props;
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
  if (load.data.gated) return <p className="hf-note">{t("hf.gatedHint", { server })}</p>;
  const multiFile = load.data.multiFile;
  const multiNote =
    multiFile === 0 ? null : (
      <p className="hf-note">
        {multiFile === 1
          ? t("hf.multiFileOne", { server })
          : t("hf.multiFile", { count: multiFile, server })}
      </p>
    );
  if (load.data.variants.length === 0) {
    return multiNote ?? <p className="hf-note">{t("hf.noVariants")}</p>;
  }
  const { shown, tooBig, allTooBig } = splitVariants(load.data.variants);
  const rows = props.showBig ? [...shown, ...tooBig] : shown;
  return (
    <>
      {allTooBig && <p className="hf-note">{t("hf.allTooBig")}</p>}
      {rows.map((variant) => (
        <VariantRow key={variant.quant} variant={variant} {...props} />
      ))}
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
      {multiNote}
    </>
  );
}

function VariantRow(props: {
  variant: HfVariant;
  repo: string;
  server: InstallServer;
  installs: readonly InstallView[];
  starting: ReadonlySet<string>;
  startErrors: Readonly<Record<string, HubError>>;
  onInstall: (repo: string, quant: string) => void;
  onCancel: (job: number) => void;
  t: Translate;
  language: string;
}) {
  const { variant, t, language } = props;
  const server = SERVER_NAMES[props.server];
  const key = `${props.repo}:${variant.quant}`;
  const view = installFor(props.installs, props.server, props.repo, variant.quant);
  const active = view !== undefined && isActive(view);
  const busy = active || props.starting.has(key);
  const startError = props.startErrors[key];
  const percent = view === undefined ? null : percentDone(view);
  const failed = view?.phase === "failed" ? view.error : undefined;
  const cancelled = failed?.code === "cancelled";
  return (
    <div className="hf-variant-block">
      <div className="hf-variant">
        <span
          className={`fit-lamp fit-${variant.fit.level}`}
          title={fitTooltip(variant.fit, t, language)}
        >
          <span aria-hidden="true">{fitDots(variant.fit.level)}</span>
          <span className="sr-only">{fitLabel(variant.fit.level, t)}</span>
        </span>
        <span className="hf-quant">{variant.quant}</span>
        <span className="hf-size">{formatSize(variant.size, language)}</span>
        <span className="hf-fit-word" title={fitTooltip(variant.fit, t, language)}>
          {variant.fit.level === "red" ? t("hf.tooBigForPc") : fitLabel(variant.fit.level, t)}
        </span>
        {variant.recommended && <span className="hf-badge ok">{t("hf.recommended")}</span>}
        <span className="hf-action">
          {view?.phase === "done" ? (
            <span className="hf-done">{t("hf.installed")}</span>
          ) : (
            <button
              type="button"
              // One strong button per list: the recommended variant; the others stay quiet.
              className={variant.recommended ? "primary-button" : "secondary-button"}
              disabled={busy}
              onClick={() => {
                props.onInstall(props.repo, variant.quant);
              }}
            >
              {failed === undefined
                ? t("hf.install", { server })
                : cancelled
                  ? t("hf.installAgain", { server })
                  : t("hf.retry")}
            </button>
          )}
        </span>
      </div>
      {view !== undefined && active && (
        <div className="hf-progress">
          <div
            className={percent === null ? "hf-bar indeterminate" : "hf-bar"}
            role="progressbar"
            aria-label={t("hf.progressLabel", { model: `${props.repo} ${variant.quant}` })}
            aria-valuemin={0}
            aria-valuemax={100}
            {...(percent === null ? {} : { "aria-valuenow": percent })}
          >
            <span style={{ width: `${String(percent ?? 100)}%` }} />
          </div>
          <div className="hf-progress-line">
            {/* No live region: the line changes four times a second; the bar carries the value. */}
            <span>{progressText(view, t, language)}</span>
            {props.server === "ollama" && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  props.onCancel(view.job);
                }}
              >
                {t("hf.cancel")}
              </button>
            )}
          </div>
          <p className="hf-note">
            {props.server === "ollama" ? t("hf.continuesOllama") : t("hf.continues", { server })}
          </p>
        </div>
      )}
      {view?.phase === "done" && (
        <p className="hf-note ok" role="status">
          {view.already ? t("hf.alreadyInstalled", { server }) : t("hf.done", { server })}
        </p>
      )}
      {failed !== undefined && (
        <p
          className={cancelled ? "hf-note" : "hf-note error-text"}
          role={cancelled ? "status" : "alert"}
        >
          {cancelled ? t("hf.cancelled") : hubErrorText(failed, server, t)}
        </p>
      )}
      {startError !== undefined && (
        <p className="hf-note error-text" role="alert">
          {hubErrorText(startError, server, t)}
        </p>
      )}
    </div>
  );
}
