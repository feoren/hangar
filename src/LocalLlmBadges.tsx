// One small pill per local model server in the top bar (ADR 0022): a dot, green while the server
// runs and grey while it does not (amber while its program runs without it or it wants a key), the
// server's mark and, while it runs, how many models it offers. The tooltip and the accessible name
// say it in words, so the color is never the only sign. A pill is a button: its menu starts the
// server, lists its models, opens "Add model …" or the server's app and leads to Settings, each
// only where it works. Nothing shows until the backend first answered.

import { useRef, useState } from "react";

import llamaappSvg from "./assets/local-llm/llamaapp.svg?raw";
import lmstudioSvg from "./assets/local-llm/lmstudio.svg?raw";
import magnitudeSvg from "./assets/local-llm/magnitude.svg?raw";
import ollamaSvg from "./assets/local-llm/ollama.svg?raw";
import strataSvg from "./assets/local-llm/strata.svg?raw";
import unslothSvg from "./assets/local-llm/unsloth.svg?raw";
import type { LocalServerId } from "./api";
import { getCurrentLanguage, useT, type Translate } from "./i18n";
import {
  hintText,
  installTarget,
  LOCAL_SERVERS,
  localModelLabel,
  SERVER_NAMES,
  serverText,
  startFailedText,
  type InstallServer,
  type LocalLlmState,
  type LocalServer,
} from "./localLlm";
import { memoryNote, memoryView, modelTooltip, runsInCloud, tooBigHere } from "./memorySplit";
import { MemorySplitBar, MemorySplitRoom } from "./MemorySplitBar";
import { fitLabel } from "./modelFit";
import { PopupMenu, type PopupItem } from "./PopupMenu";
import { openLocalApp, startLocalServer, useStartStatus, type StartStatus } from "./useLocalLlm";

interface Mark {
  viewBox: string;
  paths: readonly string[];
}

/** The marks' viewBox and path data, taken unchanged from the bundled files (NOTICE.md there). */
function markOf(svg: string): Mark {
  return {
    viewBox: /\sviewBox="([^"]+)"/.exec(svg)?.[1] ?? "0 0 24 24",
    paths: Array.from(svg.matchAll(/\sd="([^"]+)"/g), (match) => match[1] ?? ""),
  };
}

const MARKS: Readonly<Record<LocalServerId, Mark>> = {
  ollama: markOf(ollamaSvg),
  lmstudio: markOf(lmstudioSvg),
  llamaapp: markOf(llamaappSvg),
  strata: markOf(strataSvg),
  unsloth: markOf(unslothSvg),
  magnitude: markOf(magnitudeSvg),
};

/** A server's mark alone, in the text color: beside its name in the model menu and dialogs. */
export function ServerMark({ id, size = 13 }: { id: LocalServerId; size?: number }) {
  return (
    <svg
      className="server-mark"
      viewBox={MARKS[id].viewBox}
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
    >
      {MARKS[id].paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** The most models the menu lists; the rest is counted. */
const SHOWN_MODELS = 5;

export interface ServerMenuActions {
  /** "Find and install models": the dialog of a server that can take one. */
  onAddModel?: ((server: InstallServer) => void) | undefined;
  /** "Settings": the local servers among the providers. */
  onSettings?: (() => void) | undefined;
}

/** The rows of a server's menu: its state in a sentence, then only what works right now. */
export function serverMenuItems(
  id: LocalServerId,
  server: LocalServer,
  start: StartStatus | undefined,
  actions: ServerMenuActions,
  t: Translate,
): PopupItem[] {
  const name = SERVER_NAMES[id];
  const starting = !server.running && start === "starting";
  const rows: PopupItem[] = [];
  const target = installTarget(id, server);
  const custom = server.custom === true;
  const add = actions.onAddModel;
  if (!server.running && server.startable === true) {
    rows.push({
      type: "action",
      key: "start",
      label: starting ? t("localLlm.starting") : t("localLlm.startServer"),
      accent: !starting,
      disabled: starting,
      run: () => {
        void startLocalServer(id);
      },
    });
  }
  if (server.running && server.models.length > 0) {
    rows.push({ type: "heading", key: "models", label: t("localLlm.modelsHeading") });
    for (const model of server.models.slice(0, SHOWN_MODELS)) {
      const label = localModelLabel(id, model, server.models);
      const memory = memoryView(model);
      rows.push({
        type: "note",
        key: `model:${model.id}`,
        label,
        named: true,
        ...(model.loaded ? { tag: <span className="model-loaded">{t("model.loaded")}</span> } : {}),
        title: modelTooltip(model, id, model.id, t, getCurrentLanguage()),
        ...(memory !== null
          ? { meta: <MemorySplitBar view={memory} /> }
          : id === "magnitude"
            ? // Its figures come a moment after its list: their room is there from the start.
              { meta: <MemorySplitRoom text={fitLabel(model.fit?.level ?? "unknown", t)} /> }
            : // The same silence under every model would only be noise; the tooltip has the reason.
              tooBigHere(model, custom) || runsInCloud(id, model.id)
              ? { meta: <span>{memoryNote(model, id, model.id, custom, t)}</span> }
              : {}),
      });
    }
    const more = server.models.length - SHOWN_MODELS;
    if (more > 0) {
      rows.push({ type: "note", key: "more", label: t("localLlm.moreModels", { count: more }) });
    }
  }
  if (add && target !== undefined) {
    rows.push({
      type: "action",
      key: "add",
      label: t("localLlm.addModels"),
      run: () => {
        add(target);
      },
    });
  }
  // A server that takes models from Hangar right now needs no way into its app.
  if (server.app === true && target === undefined) {
    rows.push({
      type: "action",
      key: "app",
      label: t("localLlm.openApp"),
      run: () => {
        void openLocalApp(id);
      },
    });
  }
  const settings = actions.onSettings;
  if (settings !== undefined) {
    if (rows.length > 0) rows.push({ type: "separator", key: "rule" });
    rows.push({ type: "action", key: "settings", label: t("localLlm.settings"), run: settings });
  }

  const problem =
    start === "openFailed"
      ? t("localLlm.openFailed", { name })
      : server.running
        ? null
        : start === "failed"
          ? startFailedText(id, t)
          : start === "slow"
            ? t("localLlm.startSlow", { name })
            : null;
  const first = rows.find((row) => row.type === "action")?.key;
  const describes = first === undefined ? {} : { describes: first };
  const sentence = server.running
    ? serverText(id, server, t)
    : starting
      ? `${name}: ${t("localLlm.starting")}`
      : (hintText(id, server, t, true) ?? t("localLlm.off", { name }));
  return [
    { type: "note", key: "state", label: sentence, ...describes },
    ...(problem === null
      ? []
      : [{ type: "note", key: "problem", label: problem, ...describes } satisfies PopupItem]),
    ...rows,
  ];
}

/** The accessible name and tooltip of a pill, a start the person asked for included. */
function badgeText(
  id: LocalServerId,
  server: LocalServer,
  start: StartStatus | undefined,
  t: Translate,
): string {
  const name = SERVER_NAMES[id];
  if (!server.running) {
    if (start === "starting") return `${name}: ${t("localLlm.starting")}`;
    if (start === "failed") return startFailedText(id, t);
    if (start === "slow") return t("localLlm.startSlow", { name });
  }
  return serverText(id, server, t);
}

export function LocalLlmBadges({
  state,
  onAddModel,
  onSettings,
}: { state: LocalLlmState | null } & ServerMenuActions) {
  const t = useT();
  const starts = useStartStatus();
  const [open, setOpen] = useState<{ id: LocalServerId; x: number; y: number } | null>(null);
  /** The pill whose menu is open or was open last: it gets the focus back. */
  const anchor = useRef<HTMLButtonElement | null>(null);
  if (state === null) return null;

  const show = (id: LocalServerId, button: HTMLButtonElement) => {
    anchor.current = button;
    const rect = button.getBoundingClientRect();
    setOpen({ id, x: rect.left, y: rect.bottom + 4 });
  };

  return (
    <span className="local-llm">
      {LOCAL_SERVERS.map((id) => {
        const server = state[id];
        // A start the person asked for says so here, where the closed menu leaves no answer.
        const start = server.running ? undefined : starts[id];
        const text = badgeText(id, server, start, t);
        return (
          <button
            type="button"
            key={id}
            className={
              server.running
                ? "local-llm-badge running"
                : start === "starting"
                  ? "local-llm-badge hinted starting"
                  : server.hint === undefined
                    ? "local-llm-badge"
                    : "local-llm-badge hinted"
            }
            aria-label={text}
            title={text}
            aria-haspopup="menu"
            aria-expanded={open?.id === id}
            data-server={id}
            onClick={(event) => {
              if (open?.id === id) setOpen(null);
              else show(id, event.currentTarget);
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown") return;
              event.preventDefault();
              show(id, event.currentTarget);
            }}
          >
            <span className="local-llm-dot" aria-hidden="true" />
            <ServerMark id={id} />
            {server.running && (
              <span className="local-llm-count" aria-hidden="true">
                {server.models.length}
              </span>
            )}
          </button>
        );
      })}
      {open !== null && (
        <PopupMenu
          // Another pill opens a menu of its own, placed and focused anew.
          key={open.id}
          className="local-llm-menu"
          label={SERVER_NAMES[open.id]}
          items={serverMenuItems(
            open.id,
            state[open.id],
            starts[open.id],
            { onAddModel, onSettings },
            t,
          )}
          position={{ x: open.x, y: open.y }}
          anchor={anchor}
          onClose={() => {
            setOpen(null);
            // Before the row's action runs; the model search returns the focus here itself when
            // it closes (ModelSearch.tsx).
            anchor.current?.focus();
          }}
        />
      )}
    </span>
  );
}
