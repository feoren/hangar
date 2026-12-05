// The card at a neuron of the second brain (ADR 0040): opened by a click on a neuron or a
// session's core, it sits right at it (BrainView.tsx moves it each frame, brainCard.ts
// `placeCard`) and says briefly what it is: name, kind, path, last change, connections and the
// session working on it. Its actions: pass the file on as context to an agent of this project
// (or start a new session with it), open it in the read-only viewer, or go to the session. A
// non-modal dialog: the view focuses its first action, Esc, a click beside it and its X close it.

import { useId, useState, type RefObject } from "react";

import { folderOf, type BrainGraph } from "./brain";
import type { Core } from "./brainActivity";
import { workersOn, type TargetSession } from "./brainCard";
import type { Hit } from "./brainController";
import { relativeTime } from "./format";
import { useT, type MessageKey, type Translate } from "./i18n";
import { CloseIcon } from "./icons";
import type { TreePath } from "./pathQuote";

export interface BrainNeuronCardProps {
  cardRef: RefObject<HTMLDivElement | null>;
  /** The card's first action (or its X); the view focuses it once the card is placed. */
  firstRef: RefObject<HTMLButtonElement | null>;
  graph: BrainGraph;
  hit: Hit;
  /** The sessions of this folder as cores, with the neurons of the files their agents changed. */
  cores: readonly Core[];
  connections: number;
  language: string;
  /** Running agent sessions of this project, the preselected one first (brainCard.ts). */
  targets: readonly TargetSession[];
  /** A session of this folder can open files in the viewer. */
  canOpen: boolean;
  /** The program a new session with the file would start; `null` when none can. */
  starter: string | null;
  onClose: () => void;
  onOpen: (path: string) => void;
  onContext: (sessionId: number, item: TreePath) => void;
  onNewSession: (item: TreePath) => void;
  onToSession: (sessionId: number) => void;
}

const KIND_NAMES: Record<"dir" | "file" | "note", MessageKey> = {
  dir: "brain.kind.dir",
  file: "brain.kind.file",
  note: "brain.kind.note",
};

/** The card's main action: what a click on its first button does. */
type Primary =
  | { kind: "toSession"; sessionId: number }
  | { kind: "context"; item: TreePath }
  | { kind: "newSession"; item: TreePath }
  | null;

/** What the card shows, worked out before it is drawn. */
interface Content {
  title: string;
  lines: string[];
  working: string | null;
  primary: Primary;
  /** The file to open in the viewer, if it can be opened. */
  open: string | null;
}

function contentOf(
  props: Omit<BrainNeuronCardProps, "cardRef" | "firstRef">,
  t: Translate,
  now: number,
): Content {
  const { hit, graph } = props;
  if (hit.kind === "core") {
    const core = props.cores.find((entry) => entry.id === hit.sessionId);
    const details = [t("brain.kind.session")];
    if (core !== undefined && core.subAgents > 0) {
      details.push(t("brain.subAgents", { count: core.subAgents }));
    }
    if (core !== undefined && core.held.length > 0) {
      details.push(t("brain.connections", { count: core.held.length }));
    }
    return {
      title: core?.title ?? "",
      lines: [details.join(" · ")],
      working: null,
      primary: { kind: "toSession", sessionId: hit.sessionId },
      open: null,
    };
  }
  const neuron = graph.neurons[hit.index];
  if (neuron === undefined) {
    return { title: "", lines: [], working: null, primary: null, open: null };
  }
  const isRoot = hit.index === 0;
  const folder = folderOf(neuron);
  const kind = t(KIND_NAMES[neuron.kind]);
  const lines = [isRoot || folder === "" ? kind : `${kind} · ${folder}`];
  const facts: string[] = [];
  if (neuron.time !== null) {
    facts.push(t("brain.changed", { time: relativeTime(neuron.time * 1000, now, props.language) }));
  }
  if (props.connections > 0) facts.push(t("brain.connections", { count: props.connections }));
  if (facts.length > 0) lines.push(facts.join(" · "));
  const workers = workersOn(props.cores, hit.index);
  const item: TreePath = { root: graph.root, path: neuron.path, folder: neuron.kind === "dir" };
  // The project's own folder is no path to pass on: every agent here already works in it.
  const primary: Primary = isRoot
    ? null
    : props.targets.length > 0
      ? { kind: "context", item }
      : props.starter !== null
        ? { kind: "newSession", item }
        : null;
  return {
    title: neuron.name,
    lines,
    working:
      workers.length > 0
        ? t("brain.workedOn", { names: workers.map((core) => core.title).join(", ") })
        : null,
    primary,
    open: neuron.kind !== "dir" && props.canOpen ? neuron.path : null,
  };
}

export function BrainNeuronCard({ cardRef, firstRef, ...props }: BrainNeuronCardProps) {
  const t = useT();
  const id = useId();
  const [chosen, setChosen] = useState<number | null>(null);
  // "Changed 3 hours ago" is read once per card; it is not a clock.
  const [now] = useState(() => Date.now());
  const { targets, starter, onClose, onOpen, onContext, onNewSession, onToSession } = props;
  const target = targets.find((entry) => entry.id === chosen) ?? targets[0];
  const content = contentOf(props, t, now);
  const { primary } = content;
  const choosing = primary?.kind === "context";

  let primaryButton = null;
  if (primary !== null) {
    const label =
      primary.kind === "toSession"
        ? t("brain.toSession")
        : primary.kind === "context"
          ? t("brain.giveContext")
          : t(primary.item.folder ? "brain.newSessionDir" : "brain.newSessionFile");
    const hint =
      primary.kind === "context" && target !== undefined
        ? t("brain.giveTo", { name: target.title })
        : primary.kind === "newSession" && starter !== null
          ? t("brain.newSessionWith", { program: starter })
          : undefined;
    primaryButton = (
      <button
        ref={firstRef}
        type="button"
        className="primary-button"
        title={hint}
        onClick={() => {
          if (primary.kind === "toSession") onToSession(primary.sessionId);
          else if (primary.kind === "newSession") onNewSession(primary.item);
          else if (target !== undefined) onContext(target.id, primary.item);
        }}
      >
        {label}
      </button>
    );
  }
  const openPath = content.open;
  const openButton =
    openPath === null ? null : (
      <button
        ref={primary === null ? firstRef : undefined}
        type="button"
        className="secondary-button"
        onClick={() => {
          onOpen(openPath);
        }}
      >
        {t("brain.open")}
      </button>
    );
  const hasActions = primaryButton !== null || openButton !== null;

  return (
    <div
      ref={cardRef}
      className="brain-neuron-card"
      role="dialog"
      aria-modal="false"
      aria-labelledby={`${id}-title`}
      // Placed by the view once it knows where the neuron is drawn.
      style={{ visibility: "hidden" }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="brain-neuron-card-head">
        <h3 id={`${id}-title`} className="brain-neuron-card-title" title={content.title}>
          {content.title}
        </h3>
        <button
          ref={hasActions ? undefined : firstRef}
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {content.lines.map((line) => (
        <p key={line} className="brain-neuron-card-line" title={line}>
          {line}
        </p>
      ))}
      {content.working !== null && <p className="brain-neuron-card-working">{content.working}</p>}
      {choosing && targets.length > 1 && (
        <label className="brain-neuron-card-target">
          <span>{t("brain.giveToLabel")}</span>
          <select
            className="select"
            value={target?.id ?? ""}
            onChange={(event) => {
              setChosen(Number(event.currentTarget.value));
            }}
          >
            {targets.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {choosing && targets.length === 1 && target !== undefined && (
        <p className="brain-neuron-card-line">{t("brain.giveTo", { name: target.title })}</p>
      )}
      {hasActions && (
        <div className="brain-neuron-card-actions">
          {primaryButton}
          {openButton}
        </div>
      )}
    </div>
  );
}
