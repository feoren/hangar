// The installations of the model search, gathered above the list: those that run, in whichever
// program, with their progress and a way to cancel, and what came of those that ended while the
// dialog is open. They stay in sight however far the list is scrolled.

import { useState } from "react";

import { useT, type Translate } from "./i18n";
import { CheckIcon, CloseIcon } from "./icons";
import { ServerMark } from "./LocalLlmBadges";
import { SERVER_NAMES } from "./localLlm";
import {
  hubErrorText,
  isActive,
  percentDone,
  progressText,
  type HubError,
  type InstallView,
} from "./modelHub";
import { installKey } from "./ModelCard";
import { modelTitle } from "./modelSearchList";
import { repoParts } from "./modelVariants";

interface Props {
  views: readonly InstallView[];
  /** Starts under way and refused ones, by [`installKey`]: a retry from here may be refused. */
  starting: ReadonlySet<string>;
  startErrors: Readonly<Record<string, HubError>>;
  language: string;
  onCancel: (job: number) => Promise<unknown>;
  onRetry: (view: InstallView) => void;
  onDismiss: (job: number) => void;
}

export function ModelDownloads(props: Props) {
  const { views, language, onCancel, onRetry, onDismiss } = props;
  const t = useT();
  // Magnitude confirms a cancel a moment later; until then the button rests. Per job: how many
  // refusals were known at the click, or that the request itself failed.
  const [asked, setAsked] = useState<ReadonlyMap<number, number | "failed">>(new Map());
  if (views.length === 0) return null;

  const cancel = (view: InstallView) => {
    if (view.server === "magnitude") {
      setAsked((current) => new Map(current).set(view.job, view.cancelRefused ?? 0));
    }
    onCancel(view.job).catch(() => {
      setAsked((current) => new Map(current).set(view.job, "failed"));
    });
  };

  return (
    <section className="hf-downloads" aria-label={t("hf.downloadsLabel")}>
      <ul>
        {views.map((view) => (
          <li key={view.job} className="hf-download">
            <div className="hf-download-head">
              <ServerMark id={view.server} size={13} />
              <strong className="hf-download-name" title={`${view.repo} ${view.quant}`}>
                {modelTitle(repoParts(view.repo).name)}
              </strong>
              <span className="hf-download-where">{SERVER_NAMES[view.server]}</span>
              {isActive(view) ? (
                (view.server === "ollama" ||
                  (view.server === "magnitude" && view.phase !== "finishing")) && (
                  <button
                    type="button"
                    className="link-button"
                    // Not `disabled`, here and below: a disabled button would drop the focus.
                    aria-disabled={asked.get(view.job) === (view.cancelRefused ?? 0)}
                    onClick={() => {
                      if (asked.get(view.job) !== (view.cancelRefused ?? 0)) cancel(view);
                    }}
                  >
                    {t("hf.cancel")}
                  </button>
                )
              ) : (
                <button
                  type="button"
                  className="icon-button hf-dismiss"
                  aria-label={t("hf.dismiss")}
                  title={t("hf.dismiss")}
                  onClick={() => {
                    onDismiss(view.job);
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
            {isActive(view) ? (
              <Progress view={view} request={asked.get(view.job)} t={t} language={language} />
            ) : (
              <Outcome
                view={view}
                refusal={props.startErrors[installKey(view.server, view.repo, view.quant)]}
                starting={props.starting.has(installKey(view.server, view.repo, view.quant))}
                t={t}
                onRetry={() => {
                  onRetry(view);
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {views.some(isActive) && <p className="hf-note">{t("hf.continuesAll")}</p>}
    </section>
  );
}

function Progress(props: {
  view: InstallView;
  request: number | "failed" | undefined;
  t: Translate;
  language: string;
}) {
  const { view, request, t } = props;
  const percent = percentDone(view);
  const refused =
    request === "failed" || (typeof request === "number" && (view.cancelRefused ?? 0) > request);
  return (
    <>
      <div
        className={percent === null ? "hf-bar indeterminate" : "hf-bar"}
        role="progressbar"
        aria-label={t("hf.progressLabel", { model: `${view.repo} ${view.quant}` })}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent === null ? {} : { "aria-valuenow": percent })}
      >
        <span style={{ width: `${String(percent ?? 100)}%` }} />
      </div>
      {/* No live region: the line changes four times a second; the bar has the value. */}
      <p className="hf-progress-text">{progressText(view, t, props.language)}</p>
      {refused && (
        <p className="hf-note error-text" role="alert">
          {t("hf.cancelFailed", { server: SERVER_NAMES[view.server] })}
        </p>
      )}
    </>
  );
}

function outcomeText(view: InstallView, error: HubError | undefined, t: Translate): string {
  const server = SERVER_NAMES[view.server];
  if (error === undefined) {
    return view.already ? t("hf.alreadyInstalled", { server }) : t("hf.done", { server });
  }
  if (error.code !== "cancelled") return hubErrorText(error, server, t);
  return view.server === "magnitude" ? t("hf.cancelledMagnitude") : t("hf.cancelled");
}

function Outcome(props: {
  view: InstallView;
  refusal: HubError | undefined;
  starting: boolean;
  t: Translate;
  onRetry: () => void;
}) {
  const { view, t } = props;
  const error = view.phase === "failed" ? (props.refusal ?? view.error) : undefined;
  const calm = error === undefined || error.code === "cancelled";
  return (
    <div className="hf-outcome">
      <p
        className={error === undefined ? "hf-note ok" : calm ? "hf-note" : "hf-note error-text"}
        role={calm ? "status" : "alert"}
      >
        {error === undefined && <CheckIcon size={13} />}
        {outcomeText(view, error, t)}
      </p>
      {error !== undefined && (
        <button
          type="button"
          className="secondary-button"
          aria-disabled={props.starting}
          onClick={() => {
            if (!props.starting) props.onRetry();
          }}
        >
          {t("hf.retry")}
        </button>
      )}
    </div>
  );
}
