// The crew beside a session's terminal (docs/wiki/pages/syntheses/crew-column.md), in one of three
// sizes: cards (the default: a lit portrait of the figure, its name, task and what it does in
// words, the files it touched), rows (a face and one line each) or figures (a whole figure on a
// round stage with a speech bubble). The figure is how a sub-agent is recognized, so it carries
// the state too: the portrait's light and rim, and a mark for who waits or is done. Run time
// stays small beside the name; tokens and cost wait in the tooltip and the accessible name. The
// one who needs you stands first and alone carries a highlight and a "View" button; a finished
// one says its result for a minute, then leaves. In cards and rows the main agent heads the
// crew. The calm look (chosen, or always in calm mode) leaves out light, rim and marks and shows
// a state dot; calm mode also leaves out figures and numbers. In a narrow pane the same crew is
// a strip of faces with one line of text. Which sub-agents stand here, their order, states and
// texts are decided by crew.ts and crewText.ts.

import { useState } from "react";

import { AgentFigure, useCrewFigure } from "./AgentFigure";
import { useCalm } from "./calm";
import {
  BubbleThrottle,
  crewLimit,
  crewOf,
  RecentFiles,
  type CrewEntry,
  type CrewForm,
  type CrewSide,
  type CrewSize,
  type CrewState,
  type MainAgentState,
} from "./crew";
import { baseName, bubbleText, bubbleTyping } from "./crewText";
import { formatUsd } from "./costs";
import { getCurrentLanguage, useT, type MessageKey } from "./i18n";
import { CheckIcon, ChevronIcon, ChevronLeftIcon, FileIcon } from "./icons";
import {
  agentName,
  agentTitle,
  elapsedMs,
  formatElapsed,
  formatTokens,
  visibleAgents,
  type SubAgent,
} from "./subAgents";
import { useClock } from "./useClock";
import { useSubAgentView } from "./useSubAgents";

/** Nobody waits. */
const NOBODY: ReadonlySet<string> = new Set();
const NO_FILES: readonly string[] = [];

/** The texts, run times and the minute of finished ones move on with this clock. */
const TICK_MS = 500;

/** Height of a card's portrait: big enough to tell the figures apart at a glance. */
const PORTRAIT_PX = 72;

const STATE_LABELS: Record<CrewState, MessageKey> = {
  working: "crew.state.working",
  waiting: "crew.state.waiting",
  done: "crew.state.done",
  quiet: "crew.state.quiet",
};

const MAIN_LABELS: Record<MainAgentState, MessageKey> = {
  working: "crew.state.working",
  waiting: "crew.state.waiting",
  idle: "crew.state.idle",
};

interface Props {
  form: CrewForm;
  /** Figures, cards or rows (crew.ts `crewSizeShown`: calm mode turns figures into cards). */
  size: CrewSize;
  /** Which side of the terminal the column stands on. */
  side: CrewSide;
  /** No stage and no light ring, a state dot instead (crew.ts `crewCalmLook`). */
  calmLook: boolean;
  sessionId: number;
  sessionTitle: string;
  /** The session's folder: which definitions, and so which figures, its sub-agents have. */
  cwd: string | null;
  /** The watch to read (useSubAgentWatch). */
  watchKey: string | null;
  /** Sub-agents the user removed from the sidebar's tree. */
  hidden: ReadonlySet<string>;
  /** The session waits for a decision of the user (a pending gate decision). */
  sessionWaits: boolean;
  /** Sub-agents its pending gate decisions name (crew.ts `waitingSubAgents`); missing: none. */
  waiting?: ReadonlySet<string>;
  /** The main agent at the head of the team (cards and rows); missing: no head. */
  main?: MainAgentState | null;
  /** Sub-agent shown in the open view. */
  picked: string | null;
  onShow: (sessionId: number, agentId: string | null, byKeyboard: boolean) => void;
  /** "View" on a waiting sub-agent: to the decision it waits for; missing: no button. */
  onLook?: ((sessionId: number, agentId: string) => void) | undefined;
  /**
   * A click on a file chip: the second brain flies to the file; missing: the chips only show
   * (no second brain on this computer or in the settings).
   */
  onFile?: ((sessionId: number, path: string) => void) | undefined;
  /** The column is folded to a narrow strip (layout `crewFolded`); the crew strip never folds. */
  folded?: boolean;
  /** Folds or unfolds the column; missing: no fold button. */
  onFold?: ((folded: boolean) => void) | undefined;
  /** Switches the crew off (Settings brings it back). */
  onHide: () => void;
}

/** Nothing to show without sub-agents: then no clock runs either. */
export function CrewColumn(props: Props) {
  const agents = visibleAgents(useSubAgentView(props.watchKey).view.agents, props.hidden);
  if (agents.length === 0) return null;
  return <CrewBody {...props} agents={agents} />;
}

function CrewBody({
  form,
  size,
  side,
  calmLook,
  sessionId,
  sessionTitle,
  cwd,
  agents,
  sessionWaits,
  waiting = NOBODY,
  main = null,
  picked,
  onShow,
  onLook,
  onFile,
  folded = false,
  onFold,
  onHide,
}: Props & { agents: readonly SubAgent[] }) {
  const t = useT();
  const now = useClock(TICK_MS);
  const calmMode = useCalm();
  const [throttle] = useState(() => new BubbleThrottle());
  const [recent] = useState(() => new RecentFiles());
  const crew = crewOf(agents, now, sessionWaits ? waiting : NOBODY, crewLimit(form, size));
  const wanted = new Map(
    crew.entries.map(({ agent, state }) => [
      agent.id,
      { text: bubbleText(agent, state, t), state },
    ]),
  );
  const texts = throttle.update(wanted, now);
  const files = recent.update(agents);
  if (crew.entries.length === 0) return null;
  const foldable = form === "column" && onFold !== undefined;
  if (foldable && folded) {
    const count = crew.entries.length + crew.more;
    const waits = crew.entries.filter((entry) => entry.state === "waiting").length;
    return (
      <aside
        className={`crew crew-column crew-folded crew-side-${side}`}
        aria-label={t("crew.region", { title: sessionTitle })}
      >
        <button
          type="button"
          className="crew-fold"
          aria-expanded={false}
          aria-label={[
            t("crew.unfold"),
            t("crew.foldedCount", { count }),
            waits > 0 ? t("crew.foldedWaiting", { count: waits }) : null,
          ]
            .filter((part) => part !== null)
            .join(", ")}
          title={t("crew.unfold")}
          // The terminal keeps the keyboard on a mouse click; Enter and Space still work.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            onFold(false);
          }}
        >
          {/* Points toward the terminal, where the column opens. */}
          <span className="crew-fold-icon" aria-hidden="true">
            {side === "right" ? <ChevronLeftIcon size={14} /> : <ChevronIcon size={14} />}
          </span>
          <span className="crew-folded-count" aria-hidden="true">
            {count}
          </span>
          {waits > 0 && <span className="crew-folded-wait" aria-hidden="true" />}
        </button>
      </aside>
    );
  }
  const team = form === "column" && size !== "figures" && main !== null;
  const foldButton = foldable ? (
    <button
      type="button"
      className="crew-fold"
      aria-expanded={true}
      aria-label={t("crew.fold")}
      title={t("crew.fold")}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        onFold(true);
      }}
    >
      {/* Points away from the terminal, where the column folds to. */}
      <span className="crew-fold-icon" aria-hidden="true">
        {side === "right" ? <ChevronIcon size={14} /> : <ChevronLeftIcon size={14} />}
      </span>
    </button>
  ) : null;
  // Size and side shape only the column; the strip has one form of its own.
  const className = [
    "crew",
    `crew-${form}`,
    form === "column" ? `crew-size-${size} crew-side-${side}` : "",
    calmLook ? "crew-calm" : "",
    calmMode ? "crew-bare" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <aside className={className} aria-label={t("crew.region", { title: sessionTitle })}>
      {(team || foldButton !== null) && (
        <div className="crew-head">
          {team && (
            <div className={`crew-main main-${main}`}>
              <span className="crew-dot" aria-hidden="true" />
              <span className="crew-main-name">{t("crew.main")}</span>
              <span className="crew-main-state">{t(MAIN_LABELS[main])}</span>
            </div>
          )}
          {foldButton}
        </div>
      )}
      <ul className="crew-list">
        {crew.entries.map((entry) => (
          <CrewItem
            key={entry.agent.id}
            entry={entry}
            form={form}
            size={size}
            calmLook={calmLook}
            calmMode={calmMode}
            cwd={cwd}
            now={now}
            text={texts.get(entry.agent.id) ?? wanted.get(entry.agent.id)?.text ?? ""}
            files={files.get(entry.agent.id) ?? NO_FILES}
            picked={entry.agent.id === picked}
            onShow={(byKeyboard) => {
              onShow(sessionId, entry.agent.id, byKeyboard);
            }}
            onLook={
              onLook === undefined
                ? undefined
                : () => {
                    onLook(sessionId, entry.agent.id);
                  }
            }
            onFile={
              onFile === undefined
                ? undefined
                : (path) => {
                    onFile(sessionId, path);
                  }
            }
          />
        ))}
      </ul>
      {crew.more > 0 && (
        <button
          type="button"
          className="crew-more"
          title={t("subAgents.showAll")}
          onClick={(event) => {
            onShow(sessionId, null, event.detail === 0);
          }}
        >
          {t("crew.more", { count: crew.more })}
        </button>
      )}
      <button
        type="button"
        className="crew-hide"
        title={t("crew.hideHelp")}
        // The terminal keeps the keyboard; the button is for the mouse.
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={onHide}
      >
        {t("crew.hide")}
      </button>
    </aside>
  );
}

function CrewItem({
  entry,
  form,
  size,
  calmLook,
  calmMode,
  cwd,
  now,
  text,
  files,
  picked,
  onShow,
  onLook,
  onFile,
}: {
  entry: CrewEntry;
  form: CrewForm;
  size: CrewSize;
  calmLook: boolean;
  /** Calm mode: no figure and no numbers. */
  calmMode: boolean;
  cwd: string | null;
  now: number;
  text: string;
  /** Files it touched lately, newest first (crew.ts `RecentFiles`). */
  files: readonly string[];
  picked: boolean;
  onShow: (byKeyboard: boolean) => void;
  onLook: (() => void) | undefined;
  /** A click on a file chip; missing: the chips only show. */
  onFile: ((path: string) => void) | undefined;
}) {
  const t = useT();
  const { agent, state } = entry;
  const figure = useCrewFigure(agent.agentType, cwd);
  const name = agentName(agent, t);
  const task = agentTitle(agent, t);
  const stateLabel = t(STATE_LABELS[state]);
  // Typing dots move; only the figures in their full look keep them, every other form stays still.
  const typing =
    form === "column" && size === "figures" && !calmLook && bubbleTyping(state, text, t);
  const ms = calmMode ? null : elapsedMs(agent, now);
  const time = ms === null ? null : formatElapsed(ms);
  const tokens = calmMode || agent.tokens === null ? null : formatTokens(agent.tokens);
  // An estimate, so with "~"; missing while unknown or partly unpriced, never in calm mode.
  const cost =
    calmMode || agent.cost === null ? null : `~${formatUsd(agent.cost, getCurrentLanguage())}`;
  const showFigure = !calmMode;
  const label = [
    name,
    stateLabel,
    task === name ? null : task,
    text,
    time === null ? null : `${t("subAgents.elapsed")} ${time}`,
    tokens === null ? null : t("subAgents.tokens", { tokens }),
    cost === null ? null : t("crew.cost", { cost }),
  ]
    .filter((part) => part !== null)
    .join(", ");
  // Names and tasks are cut on screen, and tokens and cost stay off it: the tooltip has them all.
  const numbers = [time, tokens === null ? null : `↓ ${tokens}`, cost].filter(
    (part) => part !== null,
  );
  const tooltip = [
    `${name}, ${stateLabel}`,
    task === name ? null : task,
    numbers.length === 0 ? null : numbers.join(" · "),
  ]
    .filter((part) => part !== null)
    .join("\n");
  const look =
    state === "waiting" && onLook !== undefined ? (
      <button
        type="button"
        className="crew-look"
        aria-label={t("crew.lookAt", { name })}
        title={t("crew.lookHelp")}
        onClick={onLook}
      >
        {t("crew.look")}
      </button>
    ) : null;
  const say = (className: string, check = true) => (
    <CrewSay text={text} state={state} typing={typing} check={check} className={className} />
  );

  let body: React.ReactNode;
  if (form === "strip") {
    body = (
      <>
        {showFigure ? (
          <AgentFigure figure={figure} size={30} crop="head" />
        ) : (
          <span className="crew-dot" aria-hidden="true" />
        )}
        <span className="crew-chip-text" aria-hidden="true">
          <span className="crew-chip-name">{name}</span> {say("crew-chip-say")}
        </span>
      </>
    );
  } else if (size === "figures") {
    body = (
      <>
        <span className="crew-bubble" aria-hidden="true">
          {say("crew-bubble-text")}
        </span>
        <AgentFigure figure={figure} size={88} crop="full" />
        {/* The stage's light ring tells the state; in the calm look a dot beside the name does. */}
        {!calmLook && <span className="crew-stage" aria-hidden="true" />}
        <span className="crew-name" aria-hidden="true">
          {calmLook && <span className="crew-dot" />}
          {name}
        </span>
      </>
    );
  } else if (size === "rows") {
    body = (
      <span className="crew-row-line" aria-hidden="true">
        {showFigure ? (
          <span className="crew-face">
            <AgentFigure figure={figure} size={26} crop="head" />
          </span>
        ) : (
          <span className="crew-dot" />
        )}
        <span className="crew-row-text">
          <span className="crew-row-name">
            {/* The calm look keeps the face but drops its ring: a dot tells the state. */}
            {calmLook && showFigure && <span className="crew-dot" />}
            {name}
          </span>
          {say("crew-row-say")}
        </span>
        {time !== null && <span className="crew-row-time">{time}</span>}
      </span>
    );
  } else {
    // The portrait tells the state by its light, rim and mark; in the calm look or without
    // figures a dot before the name does.
    const marked = showFigure && !calmLook;
    body = (
      <>
        {showFigure && (
          <span className="crew-portrait" aria-hidden="true">
            <span className="crew-portrait-frame">
              <AgentFigure figure={figure} size={PORTRAIT_PX} crop="bust" />
            </span>
            {marked && <StateMark state={state} />}
          </span>
        )}
        <span className="crew-card-main" aria-hidden="true">
          <span className="crew-card-head">
            {!marked && <span className="crew-dot" />}
            <span className="crew-card-name">{name}</span>
            {time !== null && <span className="crew-card-time">{time}</span>}
          </span>
          {task !== name && <span className="crew-card-task">{task}</span>}
          {say("crew-card-say", !marked)}
        </span>
      </>
    );
  }

  const chips =
    form === "column" &&
    size === "cards" &&
    (state === "working" || state === "waiting") &&
    files.length > 0 ? (
      <ul className="crew-files" aria-label={t("crew.files")}>
        {files.map((path) =>
          onFile === undefined ? (
            <li key={path} className="crew-file" title={path}>
              <FileIcon size={11} />
              <span className="crew-file-name">{baseName(path)}</span>
            </li>
          ) : (
            <li key={path} className="crew-file-item">
              <button
                type="button"
                className="crew-file"
                title={`${path}\n${t("crew.fileHelp")}`}
                aria-label={t("crew.openFile", { file: baseName(path) })}
                onClick={() => {
                  onFile(path);
                }}
              >
                <FileIcon size={11} />
                <span className="crew-file-name">{baseName(path)}</span>
              </button>
            </li>
          ),
        )}
      </ul>
    ) : null;

  return (
    <li className={`crew-item state-${state}${picked ? " picked" : ""}`} data-agent={agent.id}>
      <button
        type="button"
        className="crew-button"
        aria-label={label}
        title={tooltip}
        aria-current={picked ? "true" : undefined}
        onClick={(event) => {
          onShow(event.detail === 0);
        }}
      >
        {body}
      </button>
      {chips}
      {look}
    </li>
  );
}

/**
 * The mark on a portrait's corner for the two states that ask for a glance: an exclamation mark
 * for who waits, a check for who is done. Working is the usual case and quiet steps back, so
 * neither gets a mark; a shape as well as a color, so the state never hangs on color alone.
 */
function StateMark({ state }: { state: CrewState }) {
  if (state === "waiting") return <span className="crew-mark">!</span>;
  if (state === "done")
    return (
      <span className="crew-mark">
        <CheckIcon size={10} />
      </span>
    );
  return null;
}

/**
 * What a sub-agent says: typing dots while a figure has not used a tool yet, else the text, keyed
 * by it. Only a text that replaces another fades in (opacity only); the first one simply stands
 * there. A finished one gets a small check before its result, unless its portrait carries one.
 */
function CrewSay({
  text,
  state,
  typing,
  check,
  className,
}: {
  text: string;
  state: CrewState;
  typing: boolean;
  check: boolean;
  className: string;
}) {
  const [first] = useState(text);
  if (typing) {
    return (
      <span className={`${className} crew-typing`}>
        <span />
        <span />
        <span />
      </span>
    );
  }
  return (
    <span key={text} className={`${className} crew-say${text === first ? "" : " crew-say-new"}`}>
      {check && state === "done" && <CheckIcon size={12} />}
      {text}
    </span>
  );
}
