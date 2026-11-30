// The search over a cloud provider's models (ADR 0038), opened from "Search model …" in a
// program's flyout. OpenRouter lists hundreds of models, too many for a menu: a field filters
// them as you type (every word must appear in the name or the id), Up and Down move through the
// hits, Enter or a click starts the program with the model, Escape closes. Where the program
// takes a reasoning effort, a row of levels below the field (Default first, reached with Tab,
// arrows switch) applies to the models marked as reasoning; the others start without one. The
// models of the provider's top list come first, in rank order and with their rank, also among the
// hits of a search. The list comes from the backend, which keeps it for an hour; it looks like the
// command launcher.

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { api, type CloudProviderId } from "./api";
import {
  filterModels,
  parseCloudModels,
  PROVIDER_NAMES,
  topFirst,
  topRanks,
  type CloudModel,
} from "./cloudModels";
import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { effortLabel } from "./localLlm";

type Load = { kind: "loading" } | { kind: "failed" } | { kind: "done"; models: CloudModel[] };

/** Rows shown at most; the count says how many more match, the search narrows them. */
const SHOWN = 300;

export function CloudModelPicker(props: {
  provider: CloudProviderId;
  program: string;
  /** Answers like `api.providerModels`; a seam for the tests. */
  load?: (provider: CloudProviderId) => Promise<unknown>;
  /** The levels the program takes for a reasoning model; empty: no choice shown. */
  efforts?: readonly string[];
  /** The provider's top models in rank order: listed first, with their rank. */
  top?: readonly CloudModel[];
  /** `effort` only for a model that takes reasoning and when a level was chosen. */
  onPick: (model: CloudModel, effort?: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const provider = PROVIDER_NAMES[props.provider];
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(0);
  /** The chosen level; `null`: the program's default. */
  const [effort, setEffort] = useState<string | null>(null);
  const efforts = props.efforts ?? [];
  const list = useRef<HTMLDivElement>(null);
  const fetchList = props.load ?? api.providerModels;

  useEffect(() => {
    let live = true;
    fetchList(props.provider)
      .then((value) => {
        const models = parseCloudModels(value);
        if (live) setLoad(models === null ? { kind: "failed" } : { kind: "done", models });
      })
      .catch(() => {
        if (live) setLoad({ kind: "failed" });
      });
    return () => {
      live = false;
    };
    // A retry asks again; the loader is fixed for the dialog's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.provider, attempt]);

  const ranks = useMemo(() => topRanks(props.top), [props.top]);
  const hits = useMemo(
    () => (load.kind === "done" ? topFirst(filterModels(load.models, query), ranks) : []),
    [load, query, ranks],
  );
  const shown = hits.slice(0, SHOWN);
  const selected = Math.min(current, shown.length - 1);
  const optionId = (index: number) => `${id}-model-${String(index)}`;

  useEffect(() => {
    if (selected < 0) return;
    list.current
      ?.querySelector(`#${CSS.escape(optionId(selected))}`)
      ?.scrollIntoView({ block: "nearest" });
    // optionId only depends on the stable id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const pick = (index: number) => {
    const model = shown[index];
    if (model === undefined) return;
    if (model.reasoning && effort !== null) props.onPick(model, effort);
    else props.onPick(model);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const count = shown.length;
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
    const step = steps[event.key];
    if (step !== undefined && count > 0) {
      event.preventDefault();
      const wraps = Math.abs(step) === 1;
      const next = wraps
        ? (((selected + step) % count) + count) % count
        : Math.max(0, Math.min(count - 1, selected + step));
      setCurrent(next);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      pick(selected);
    }
  };

  let status: string;
  if (load.kind === "loading") status = t("picker.loading", { provider });
  else if (load.kind === "failed") status = t("picker.failed", { provider });
  else if (load.models.length === 0) status = t("picker.empty", { provider });
  else if (hits.length === 0) status = t("picker.none");
  else if (hits.length > shown.length)
    status = t("picker.more", { count: hits.length, shown: shown.length });
  else status = t("picker.count", { count: hits.length });

  return (
    <Dialog labelledBy={`${id}-title`} className="launcher cloud-picker" onClose={props.onClose}>
      <h2 id={`${id}-title`} className="sr-only">
        {t("picker.title", { provider, program: props.program })}
      </h2>
      <input
        className="launcher-input"
        type="text"
        role="combobox"
        aria-expanded={shown.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={selected >= 0 ? optionId(selected) : undefined}
        aria-label={t("picker.title", { provider, program: props.program })}
        placeholder={t("picker.placeholder", { provider })}
        value={query}
        spellCheck={false}
        autoComplete="off"
        data-autofocus
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setCurrent(0);
        }}
        onKeyDown={onKeyDown}
      />
      {efforts.length > 0 && (
        <div className="cloud-picker-effort">
          <span id={`${id}-effort`}>{t("picker.effort")}</span>
          <span className="segmented" role="radiogroup" aria-labelledby={`${id}-effort`}>
            {[null, ...efforts].map((level) => (
              <label key={level ?? "default"} className="segment">
                <input
                  type="radio"
                  name={`${id}-effort`}
                  checked={effort === level}
                  onChange={() => {
                    setEffort(level);
                  }}
                />
                <span>{level === null ? t("model.effortDefault") : effortLabel(level, t)}</span>
              </label>
            ))}
          </span>
        </div>
      )}
      <div ref={list} id={`${id}-list`} className="launcher-list" role="listbox">
        {shown.map((model, index) => {
          const isSelected = index === selected;
          const rank = ranks.get(model.id);
          return (
            <div
              key={model.id}
              id={optionId(index)}
              role="option"
              aria-selected={isSelected}
              className={isSelected ? "launcher-option selected" : "launcher-option"}
              title={t("model.startWith", { program: props.program, model: model.label })}
              onPointerMove={() => {
                if (!isSelected) setCurrent(index);
              }}
              onMouseDown={(event) => {
                // Keep the focus in the field.
                event.preventDefault();
              }}
              onClick={() => {
                pick(index);
              }}
            >
              <span className="launcher-label">{model.label}</span>
              <span className="launcher-detail">
                {[
                  rank === undefined ? null : t("picker.rank", { rank }),
                  model.label === model.id ? null : model.id,
                  efforts.length > 0 && model.reasoning ? t("picker.reasoning") : null,
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}
              </span>
            </div>
          );
        })}
      </div>
      <p className="launcher-hint" role="status">
        {status}
        {load.kind === "failed" && (
          <>
            {" "}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setLoad({ kind: "loading" });
                setAttempt((count) => count + 1);
              }}
            >
              {t("picker.retry")}
            </button>
          </>
        )}
      </p>
    </Dialog>
  );
}
