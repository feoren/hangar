// One model in the search (ModelResults.tsx): its name in plain words, who made it, how big it is,
// where it would lie on this computer, and one button that installs the size to take. Everything
// for people who know more (other sizes, the variant's technical name, license, downloads) waits
// behind "Other sizes".

import { useId, useLayoutEffect, useRef, useState } from "react";

import { useT, type Translate } from "./i18n";
import { CheckIcon, ChevronIcon, LockIcon } from "./icons";
import { SERVER_NAMES, type InstallServer, type LocalModel, type ModelFit } from "./localLlm";
import { fitDots, fitLabel } from "./modelFit";
import {
  formatDownloads,
  formatSize,
  hubErrorText,
  installFor,
  isActive,
  splitVariants,
  type HfRepo,
  type HfVariant,
  type HubError,
  type InstallView,
} from "./modelHub";
import { memoryView, modelTooltip } from "./memorySplit";
import { MemorySplitBar } from "./MemorySplitBar";
import { installedModel, modelTags, modelTitle, type VariantLoad } from "./modelSearchList";
import { qualityLabel, repoParts } from "./modelVariants";

/** What a card needs to start installations and to know what is already there. */
export interface CardInstalls {
  server: InstallServer;
  /** The server's models right now: a variant already among them says so. */
  models: readonly LocalModel[];
  installs: readonly InstallView[];
  /** Finished installations that count although the server's list does not say so, by job. */
  settled: ReadonlySet<number>;
  /** Starts under way and refused ones, by [`installKey`]. */
  starting: ReadonlySet<string>;
  startErrors: Readonly<Record<string, HubError>>;
  onInstall: (server: InstallServer, repo: string, quant: string) => void;
  language: string;
}

export function installKey(server: InstallServer, repo: string, quant: string): string {
  return `${server}:${repo}:${quant}`;
}

export function ModelCard(
  props: CardInstalls & {
    repo: HfRepo;
    load: VariantLoad | undefined;
    onRetryLoad: () => void;
  },
) {
  const { repo, load, language } = props;
  const t = useT();
  const [open, setOpen] = useState(false);
  const element = useRef<HTMLLIElement>(null);
  const nameId = useId();
  const sizesId = useId();
  const server = SERVER_NAMES[props.server];
  const { owner, name } = repoParts(repo.id);
  const data = load?.kind === "done" ? load.data : null;
  const gated = repo.gated || data?.gated === true;
  const variants = data === null || gated ? [] : data.variants;
  const pick = variants.find((variant) => variant.recommended);
  const others = variants.filter((variant) => variant !== pick);
  const startErrors = Object.entries(props.startErrors).filter(([key]) =>
    key.startsWith(installKey(props.server, repo.id, "")),
  );

  return (
    <li
      ref={element}
      className={gated ? "hf-card gated" : "hf-card"}
      aria-labelledby={nameId}
      tabIndex={-1}
    >
      <div className="hf-card-main">
        <div className="hf-card-what">
          <h3 id={nameId} className="hf-card-name" title={repo.id}>
            {modelTitle(name)}
          </h3>
          <p className="hf-card-meta">
            {owner !== "" && <span>{t("hf.by", { owner })}</span>}
            {modelTags(name).map((tag) => (
              <span key={tag} className="hf-badge">
                {t(tag)}
              </span>
            ))}
            {gated && (
              <span className="hf-badge warn">
                <LockIcon size={12} />
                {t("hf.gated")}
              </span>
            )}
          </p>
        </div>
        {pick !== undefined && (
          <InstallAction {...props} repo={repo.id} variant={pick} strong t={t} />
        )}
      </div>
      {gated ? (
        <p className="hf-note">{t("hf.gatedHint", { server })}</p>
      ) : load?.kind === "error" ? (
        <p className="hf-note error-text" role="alert">
          {hubErrorText(load.error, server, t)}{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              // The button goes while the card loads; the focus stays with the card.
              element.current?.focus({ preventScroll: true });
              props.onRetryLoad();
            }}
          >
            {t("hf.retry")}
          </button>
        </p>
      ) : pick !== undefined ? (
        <VariantFacts {...props} repo={repo.id} variant={pick} t={t} />
      ) : data === null ? (
        <p className="hf-note" role="status">
          {t("hf.loading")}
        </p>
      ) : (
        <p className="hf-note">
          {variants.length > 0
            ? t("hf.noPick")
            : data.multiFile > 0
              ? multiFileText(data.multiFile, server, t)
              : t("hf.noVariants")}
        </p>
      )}
      {startErrors.map(([key, error]) => (
        <p key={key} className="hf-note error-text" role="alert">
          {hubErrorText(error, server, t)}
        </p>
      ))}
      {variants.length > 0 && (
        <button
          type="button"
          className="link-button hf-toggle"
          aria-expanded={open}
          aria-controls={sizesId}
          onClick={() => {
            setOpen(!open);
          }}
        >
          <span className={open ? "hf-chevron open" : "hf-chevron"} aria-hidden="true">
            <ChevronIcon size={12} />
          </span>
          {others.length === 0
            ? t("hf.details")
            : pick === undefined
              ? t("hf.sizes", { count: others.length })
              : t("hf.otherSizes", { count: others.length })}
        </button>
      )}
      {open && data !== null && variants.length > 0 && (
        <div id={sizesId} className="hf-sizes">
          {others.length > 0 && <Sizes {...props} repo={repo.id} variants={others} t={t} />}
          {data.multiFile > 0 && (
            <p className="hf-note">{multiFileText(data.multiFile, server, t)}</p>
          )}
          <p className="hf-note hf-details">
            {[
              ...(pick === undefined ? [] : [t("hf.version", { version: pick.quant })]),
              t("hf.downloads", { count: formatDownloads(repo.downloads, language) }),
              repo.license === undefined
                ? t("hf.licenseUnknown")
                : t("hf.license", { license: repo.license }),
            ].map((part) => (
              <span key={part}>{part}</span>
            ))}
          </p>
        </div>
      )}
    </li>
  );
}

function multiFileText(count: number, server: string, t: Translate): string {
  return count === 1 ? t("hf.multiFileOne", { server }) : t("hf.multiFile", { count, server });
}

/** The light as dots in its color plus its word: never color alone. */
function FitTag({ fit, t, title }: { fit: ModelFit; t: Translate; title: string }) {
  return (
    <span className={`hf-fit fit-${fit.level}`} title={title}>
      <span className="hf-fit-dots" aria-hidden="true">
        {fitDots(fit.level)}
      </span>
      <span className="hf-fit-word">
        {fit.level === "red" ? t("hf.tooBigForPc") : fitLabel(fit.level, t)}
      </span>
    </span>
  );
}

/** One variant in a line: does it run, where it lies, how big and how good it is. */
function VariantFacts(
  props: CardInstalls & { repo: string; variant: HfVariant; quality?: boolean; t: Translate },
) {
  const { variant, t, language } = props;
  const model = installedModel(props.server, props.models, props.repo, variant.quant);
  const shown = {
    fit: variant.fit,
    ...(model?.memory === undefined ? {} : { memory: model.memory }),
    loaded: model?.loaded === true,
  };
  const view = memoryView(shown);
  const title = modelTooltip(shown, props.server, t, language);
  const quality = qualityLabel(variant.quant, t);
  return (
    <div className="hf-facts">
      <FitTag fit={variant.fit} t={t} title={title} />
      {view !== null && (
        <span className="hf-memory">
          {view.measured && <span className="model-loaded">{t("model.loaded")}</span>}
          <MemorySplitBar view={view} title={title} />
        </span>
      )}
      {props.quality !== false && (
        <span className="hf-size">
          {t("hf.downloadSize", { size: formatSize(variant.size, language) })}
          {quality === "" ? "" : `, ${quality}`}
        </span>
      )}
    </div>
  );
}

/** The button of one variant, or what stands in its place while it runs or once it is in. */
function InstallAction(
  props: CardInstalls & { repo: string; variant: HfVariant; strong?: boolean; t: Translate },
) {
  const { t, repo } = props;
  const { quant } = props.variant;
  const view = installFor(props.installs, props.server, repo, quant);
  if (
    (view !== undefined && props.settled.has(view.job)) ||
    installedModel(props.server, props.models, repo, quant) !== undefined
  ) {
    return (
      <span className="hf-done">
        <CheckIcon size={13} />
        {t("hf.installed")}
      </span>
    );
  }
  const busy =
    (view !== undefined && isActive(view)) ||
    props.starting.has(installKey(props.server, repo, quant));
  return (
    <button
      type="button"
      className={`${props.strong === true ? "primary-button" : "secondary-button"} hf-install`}
      // Not `disabled`: the button keeps the focus while its download runs.
      aria-disabled={busy}
      aria-label={
        busy
          ? undefined
          : `${t("hf.install", { server: SERVER_NAMES[props.server] })}: ${modelTitle(repoParts(repo).name)}, ${quant}`
      }
      onClick={() => {
        if (!busy) props.onInstall(props.server, repo, quant);
      }}
    >
      {busy ? t("hf.running") : t("hf.installShort")}
    </button>
  );
}

/** The other sizes; those too big for this computer wait behind one line, unless all are. */
function Sizes(
  props: CardInstalls & { repo: string; variants: readonly HfVariant[]; t: Translate },
) {
  const { t, language } = props;
  const [big, setBig] = useState(false);
  const { shown, tooBig, allTooBig } = splitVariants(props.variants);
  const sizeId = useId();
  const firstBig = useRef<HTMLLIElement>(null);
  // The button is gone: the focus goes on to the first size it brought.
  useLayoutEffect(() => {
    if (big) firstBig.current?.focus();
  }, [big]);
  return (
    <>
      <ul className="hf-size-list">
        {(big ? [...shown, ...tooBig] : shown).map((variant) => (
          <li
            key={variant.quant}
            ref={variant === tooBig[0] ? firstBig : undefined}
            className="hf-variant"
            aria-labelledby={`${sizeId}-${variant.quant}`}
            tabIndex={-1}
          >
            <span className="hf-variant-size" id={`${sizeId}-${variant.quant}`}>
              <strong>{formatSize(variant.size, language)}</strong>
              <span className="hf-quality">
                {qualityLabel(variant.quant, t)} <span className="hf-quant">{variant.quant}</span>
              </span>
            </span>
            <VariantFacts {...props} variant={variant} quality={false} />
            <InstallAction {...props} variant={variant} />
          </li>
        ))}
      </ul>
      {allTooBig && <p className="hf-note">{t("hf.allTooBig")}</p>}
      {!big && tooBig.length > 0 && (
        <p className="hf-note">
          {tooBig.length === 1
            ? t("hf.tooBigHiddenOne")
            : t("hf.tooBigHidden", { count: tooBig.length })}{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setBig(true);
            }}
          >
            {t("hf.showTooBig")}
          </button>
        </p>
      )}
    </>
  );
}
