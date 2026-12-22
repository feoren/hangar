// One model in the search (ModelResults.tsx): its name in plain words, who made it, how big it is,
// where it would lie on this computer, and one button that installs the size to take. Everything
// for people who know more (other sizes, the variant's technical name, license, downloads) waits
// behind "Other sizes". It is a group of rows in the table of ModelResults.tsx: the other sizes use
// the same columns, so each figure stands below the one it is compared with.

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useT, type Translate } from "./i18n";
import { CheckIcon, ChevronIcon, LockIcon } from "./icons";
import { SERVER_NAMES, type InstallServer, type LocalModel } from "./localLlm";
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
import { memoryNote, memoryView, modelTooltip, type PlacedModel } from "./memorySplit";
import { MemorySplitBar } from "./MemorySplitBar";
import { installedModel, modelTags, modelTitle, type VariantLoad } from "./modelSearchList";
import { qualityLabel, repoParts } from "./modelVariants";

/** Model, speed, memory, download, action: the columns of ModelResults.tsx. */
export const COLUMNS = 5;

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
  const element = useRef<HTMLDivElement>(null);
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
    <div
      ref={element}
      role="rowgroup"
      className={gated ? "hf-card gated" : "hf-card"}
      aria-labelledby={nameId}
      tabIndex={-1}
    >
      <div role="row" className="hf-row">
        <div role="cell" className="hf-what">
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
            {pick !== undefined && placed({ ...props, repo: repo.id }, pick).loaded === true && (
              <LoadedTag t={t} />
            )}
            {gated && (
              <span className="hf-badge warn">
                <LockIcon size={12} />
                {t("hf.gated")}
              </span>
            )}
          </p>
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
        </div>
        {gated ? (
          <Message>{t("hf.gatedHint", { server })}</Message>
        ) : load?.kind === "error" ? (
          <Message error>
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
          </Message>
        ) : pick !== undefined ? (
          <VariantCells {...props} repo={repo.id} variant={pick} strong t={t} />
        ) : data === null ? (
          <>
            <span className="sr-only" role="status">
              {t("hf.loading")}
            </span>
            <PlaceholderCells />
          </>
        ) : (
          <Message>
            {variants.length > 0
              ? t("hf.noPick")
              : data.multiFile > 0
                ? multiFileText(data.multiFile, server, t)
                : t("hf.noVariants")}
          </Message>
        )}
      </div>
      {startErrors.map(([key, error]) => (
        <Line key={key} error>
          {hubErrorText(error, server, t)}
        </Line>
      ))}
      {open && data !== null && variants.length > 0 && (
        <div id={sizesId} className="hf-sizes" role="presentation">
          {others.length > 0 && <Sizes {...props} repo={repo.id} variants={others} t={t} />}
          {data.multiFile > 0 && <Line>{multiFileText(data.multiFile, server, t)}</Line>}
          <Line className="hf-details">
            {[
              ...(pick === undefined ? [] : [t("hf.version", { version: pick.quant })]),
              t("hf.downloads", { count: formatDownloads(repo.downloads, language) }),
              repo.license === undefined
                ? t("hf.licenseUnknown")
                : t("hf.license", { license: repo.license }),
            ].map((part) => (
              <span key={part}>{part}</span>
            ))}
          </Line>
        </div>
      )}
    </div>
  );
}

/** A sentence in place of a row's figures: it takes their columns. */
function Message({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return (
    <div role="cell" aria-colspan={COLUMNS - 1} className="hf-message">
      <p className={error ? "hf-note error-text" : "hf-note"} role={error ? "alert" : undefined}>
        {children}
      </p>
    </div>
  );
}

/** A sentence below a row, across all columns. */
function Line(props: { children: ReactNode; error?: boolean; className?: string }) {
  const kind = props.error === true ? " error-text" : "";
  return (
    <div role="row" className="hf-line">
      <div role="cell" aria-colspan={COLUMNS}>
        <p
          className={`hf-note${kind}${props.className === undefined ? "" : ` ${props.className}`}`}
          role={props.error === true ? "alert" : undefined}
        >
          {props.children}
        </p>
      </div>
    </div>
  );
}

/** The figures' columns before the figures are there: the same places, the same height. */
export function PlaceholderCells() {
  return (
    <>
      <span className="hf-speed hf-blank" aria-hidden="true">
        <span />
        <span />
      </span>
      <span className="hf-memory hf-blank" aria-hidden="true">
        <span />
        <span />
      </span>
      <span className="hf-size hf-blank" aria-hidden="true">
        <span />
        <span />
      </span>
      <span className="hf-action hf-blank" aria-hidden="true">
        <span />
      </span>
    </>
  );
}

function multiFileText(count: number, server: string, t: Translate): string {
  return count === 1 ? t("hf.multiFileOne", { server }) : t("hf.multiFile", { count, server });
}

/**
 * One variant's figures and its button, each in its column: does it run, where it lies, how big
 * and how good it is. Every cell has the sign or figure on top and its words below.
 */
function VariantCells(
  props: CardInstalls & {
    repo: string;
    variant: HfVariant;
    strong?: boolean;
    sizeId?: string;
    t: Translate;
  },
) {
  const { variant, t, language } = props;
  const { fit } = variant;
  const shown = placed(props, variant);
  const view = memoryView(shown);
  const title = modelTooltip(shown, props.server, "", t, language);
  return (
    <>
      <div role="cell" className="hf-speed" title={title}>
        <span className={`hf-fit-dots fit-${fit.level}`} aria-hidden="true">
          {fitDots(fit.level)}
        </span>
        <span className="hf-fit-word">{fitLabel(fit.level, t)}</span>
      </div>
      <div role="cell" className="hf-memory" title={title}>
        {view === null ? (
          <span className="hf-no-split">{memoryNote(shown, props.server, "", false, t)}</span>
        ) : (
          <MemorySplitBar view={view} />
        )}
      </div>
      <div role="cell" className="hf-size" id={props.sizeId}>
        <strong>{formatSize(variant.size, language)}</strong>
        <span className="hf-quality">{qualityLabel(variant.quant, t)}</span>
      </div>
      <div role="cell" className="hf-action">
        <InstallAction {...props} />
      </div>
    </>
  );
}

/** A variant as the memory bar sees it: the server's own figures while it is loaded. */
function placed(props: CardInstalls & { repo: string }, variant: HfVariant): PlacedModel {
  const model = installedModel(props.server, props.models, props.repo, variant.quant);
  return {
    fit: variant.fit,
    ...(model?.memory === undefined ? {} : { memory: model.memory }),
    loaded: model?.loaded === true,
  };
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
  const { t } = props;
  const [big, setBig] = useState(false);
  const { shown, tooBig, allTooBig } = splitVariants(props.variants);
  const sizeId = useId();
  const firstBig = useRef<HTMLDivElement>(null);
  // The button is gone: the focus goes on to the first size it brought.
  useLayoutEffect(() => {
    if (big) firstBig.current?.focus();
  }, [big]);
  return (
    <>
      {(big ? [...shown, ...tooBig] : shown).map((variant) => {
        const id = `${sizeId}-${variant.quant}`;
        return (
          <div
            key={variant.quant}
            ref={variant === tooBig[0] ? firstBig : undefined}
            role="row"
            className="hf-row hf-variant"
            aria-labelledby={`${id} ${id}-size`}
            tabIndex={-1}
          >
            <div role="cell" className="hf-what">
              <span id={id} className="hf-quant">
                {t("hf.version", { version: variant.quant })}
              </span>
              {placed(props, variant).loaded === true && <LoadedTag t={t} />}
            </div>
            <VariantCells {...props} variant={variant} sizeId={`${id}-size`} />
          </div>
        );
      })}
      {allTooBig && <Line>{t("hf.allTooBig")}</Line>}
      {!big && tooBig.length > 0 && (
        <Line>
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
        </Line>
      )}
    </>
  );
}

function LoadedTag({ t }: { t: Translate }) {
  return <span className="model-loaded">{t("model.loaded")}</span>;
}
