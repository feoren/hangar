// "Find and install models" for Ollama, LM Studio and Magnitude (wiki page `model-install`), from
// a server's badge and from the model menu: search GGUF models on Hugging Face, see which run well
// on this computer and where they would lie, and install one with a click. The program downloads
// the model itself; Hangar only asks and shows how far it is. Every request goes through the
// backend, which alone talks to Hugging Face.
//
// This is the frame: which server, the search field with its quick ways in, and at the bottom the
// downloads of every server (ModelDownloads.tsx), in a place kept free for them. ModelResults.tsx
// lists what a search finds.

import { useEffect, useId, useState } from "react";

import { api } from "./api";
import { Dialog } from "./Dialog";
import { getCurrentLanguage, useT } from "./i18n";
import { ServerMark } from "./LocalLlmBadges";
import { installTarget, LOCAL_SERVERS, SERVER_NAMES, type InstallServer } from "./localLlm";
import { installKey } from "./ModelCard";
import { ColumnWidths } from "./ModelColumns";
import { ModelDownloads } from "./ModelDownloads";
import {
  installFor,
  isActive,
  parseHubError,
  parseInstallView,
  type HubError,
  type InstallView,
} from "./modelHub";
import { ModelResults } from "./ModelResults";
import { installedModel, SEARCH_CHIPS } from "./modelSearchList";
import { useLocalLlm } from "./useLocalLlm";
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

export function AddModelDialog(props: {
  /** The server to start with; the dialog can switch to every other one that takes models. */
  server: InstallServer;
  hub?: HubApi;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const hub = props.hub ?? BACKEND;
  const state = useLocalLlm();
  const installs = useModelInstalls();
  const [target, setTarget] = useState(props.server);
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [onlyGood, setOnlyGood] = useState(true);
  const [startErrors, setStartErrors] = useState<Record<string, HubError>>({});
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  // The installations to show below the list: every one seen running or started here. One that
  // ended earlier is history.
  const [followed, setFollowed] = useState<ReadonlySet<number>>(new Set());
  const [dismissed, setDismissed] = useState<ReadonlySet<number>>(new Set());
  const fresh = installs.filter((view) => isActive(view) && !followed.has(view.job));
  if (fresh.length > 0) setFollowed(new Set([...followed, ...fresh.map((view) => view.job)]));

  // Ollama and Magnitude list what they have, so their list says what is installed: a model
  // removed later can be installed again. Right after a download it lags behind; until it has
  // named the model once, the installation itself counts, so the card never jumps back. LM
  // Studio's list does not tell the variant, and a server that does not answer says nothing.
  const [listed, setListed] = useState<ReadonlySet<number>>(new Set());
  const done = installs.filter((view) => view.phase === "done");
  const inList = (view: InstallView) =>
    installedModel(view.server, state?.[view.server].models ?? [], view.repo, view.quant) !==
    undefined;
  const named = done.filter((view) => !listed.has(view.job) && inList(view));
  if (named.length > 0) setListed(new Set([...listed, ...named.map((view) => view.job)]));
  const settled = new Set(
    done
      .filter(
        (view) =>
          view.server === "lmstudio" ||
          state?.[view.server].running !== true ||
          (followed.has(view.job) && !listed.has(view.job)),
      )
      .map((view) => view.job),
  );

  const servers = LOCAL_SERVERS.flatMap((server): InstallServer[] => {
    if (server === target) return [target];
    const other = state === null ? undefined : installTarget(server, state[server]);
    return other === undefined ? [] : [other];
  });
  const server = SERVER_NAMES[target];
  const language = getCurrentLanguage();

  // The typing rests, then the search runs; Enter and the quick ways in do not wait.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setApplied(query.trim());
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [query]);

  const search = (text: string) => {
    setQuery(text);
    setApplied(text.trim());
  };

  const install = (to: InstallServer, repo: string, quant: string) => {
    const key = installKey(to, repo, quant);
    setStartErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)),
    );
    setStarting((current) => new Set(current).add(key));
    hub
      .install(to, repo, quant)
      .then((value) => {
        const view = parseInstallView(value);
        if (view === null) return;
        setFollowed((current) => new Set(current).add(view.job));
        acceptInstall(value);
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

  const dismiss = (job: number) => {
    setDismissed(new Set([...dismissed, job]));
  };

  const downloads = installs.filter(
    (view) =>
      followed.has(view.job) &&
      !dismissed.has(view.job) &&
      // A new try takes the place of the one that failed.
      installFor(installs, view.server, view.repo, view.quant) === view,
  );
  // A refused new try is said once: in the download row that offers it, else on the card.
  const toldThere = new Set(
    downloads
      .filter((view) => view.phase === "failed")
      .map((view) => installKey(view.server, view.repo, view.quant)),
  );

  return (
    <Dialog labelledBy={`${id}-title`} className="hf-dialog" onClose={props.onClose}>
      <div className="hf-head">
        <h2 id={`${id}-title`} className="hf-title">
          {servers.length === 1 && <ServerMark id={target} size={16} />}
          {t("hf.title", { server })}
        </h2>
        {servers.length > 1 && (
          <div className="segmented" role="radiogroup" aria-label={t("hf.targetLabel")}>
            {servers.map((option) => (
              <label key={option} className="segment">
                <input
                  type="radio"
                  name={`${id}-server`}
                  checked={option === target}
                  onChange={() => {
                    setTarget(option);
                  }}
                />
                <ServerMark id={option} size={13} />
                {SERVER_NAMES[option]}
              </label>
            ))}
          </div>
        )}
      </div>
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
            search(query);
          }
        }}
      />
      <div className="hf-chips" role="group" aria-label={t("hf.chipsLabel")}>
        {SEARCH_CHIPS.map((chip) => (
          <button
            key={chip.label}
            type="button"
            className="hf-chip"
            aria-pressed={applied.toLowerCase() === chip.query.toLowerCase()}
            onClick={() => {
              search(chip.query);
            }}
          >
            {t(chip.label)}
          </button>
        ))}
      </div>
      <ModelResults
        // Another server or search is another list: nothing of the old one may slip in.
        key={`${target}\n${applied}`}
        hub={hub}
        server={target}
        query={applied}
        onlyGood={onlyGood}
        onOnlyGood={setOnlyGood}
        models={state?.[target].models ?? []}
        installs={installs}
        settled={settled}
        starting={starting}
        startErrors={Object.fromEntries(
          Object.entries(startErrors).filter(([key]) => !toldThere.has(key)),
        )}
        onInstall={install}
        language={language}
      />
      <div className="hf-activity">
        <div className="hf-activity-room">
          {downloads.length > 0 && (
            <ModelDownloads
              server={target}
              views={downloads}
              starting={starting}
              startErrors={startErrors}
              language={language}
              onCancel={(job) => hub.cancel(job)}
              onRetry={(view) => {
                install(view.server, view.repo, view.quant);
              }}
              onDismiss={dismiss}
            />
          )}
        </div>
      </div>
      <div className="hf-footer">
        <div className="hf-table">
          <ColumnWidths server={target} language={language} />
          <div className="hf-foot">
            <p className="hf-footer-hint">
              {downloads.some(isActive) ? t("hf.continuesAll") : t("hf.footer", { server })}
            </p>
            <button type="button" className="secondary-button hf-close" onClick={props.onClose}>
              {t("common.close")}
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
