// The active session's sub-agents as a small tree below its row in the sidebar: two lines each
// (name, run time and tokens; what it does right now), a click shows that sub-agent's activity
// beside the terminal. A finished row carries a quiet "close" text button at the end of its second
// line, and with several finished ones a last row closes them all. A head line above the rows
// folds the tree, per session; folded, it still tells how many there are and how many have gone
// quiet. A finished one leaves by itself after a minute (subAgents.ts `isCurrent`). Which rows
// show is decided by subAgentTree in subAgents.ts; this component renders them.

import { useEffect, useId, useRef } from "react";

import { AgentFigure, useCrewFigure } from "./AgentFigure";
import { useCalm } from "./calm";
import { useT } from "./i18n";
import { ChevronIcon } from "./icons";
import {
  activityText,
  countsText,
  agentName,
  currentAgents,
  agentTitle,
  elapsedMs,
  finishedIds,
  formatElapsed,
  formatTokens,
  STATUS_LABELS,
  statusCounts,
  subAgentTree,
  visibleAgents,
  type SubAgent,
} from "./subAgents";
import { litRows, TreeFlowBranch, TreeFlowElbow } from "./TreeFlowView";
import { useClock } from "./useClock";
import { useSubAgentView } from "./useSubAgents";

/** Running times count in seconds, like in the view. */
const TICK_MS = 1000;

interface Props {
  sessionId: number;
  sessionTitle: string;
  /** The session's folder: which definitions, and so which figures, its sub-agents have. */
  cwd: string | null;
  /** The watch to read (useSubAgentWatch); its snapshots re-render this tree only. */
  watchKey: string;
  /** Sub-agent shown in the open view, `null` when the view is closed or shows the list. */
  picked: string | null;
  /** Sub-agents removed from the tree (finished ones only). */
  hidden: ReadonlySet<string>;
  /** The rows show; folded, only the head line does (layout.ts `closedSubAgentTrees`). */
  open: boolean;
  onToggle: (sessionId: number) => void;
  /** `null` agent: the "+N more" row (opens the list of all of them). */
  onShow: (sessionId: number, agentId: string | null, byKeyboard: boolean) => void;
  /**
   * Removes finished sub-agents from the tree and the list; their transcripts stay. By mouse the
   * terminal gets the keyboard back, by keyboard it stays in the tree.
   */
  onDismiss: (ids: readonly string[], byKeyboard: boolean) => void;
}

export function SubAgentTree({
  sessionId,
  sessionTitle,
  cwd,
  watchKey,
  picked,
  hidden,
  open,
  onToggle,
  onShow,
  onDismiss,
}: Props) {
  const t = useT();
  const listId = useId();
  const now = useClock(TICK_MS);
  // A finished one shows for a minute, then leaves by itself (the one open in the view stays);
  // ones that finished before Hangar saw them never show. The list of all keeps the history.
  const agents = currentAgents(
    visibleAgents(useSubAgentView(watchKey).view.agents, hidden),
    now,
    picked,
  );
  const tree = subAgentTree(agents, undefined, picked);
  const finished = finishedIds(agents);
  // Tree flow: the branch to every running sub-agent lights up (TreeFlowView.tsx).
  const flow = litRows(
    `branch:${String(sessionId)}`,
    tree.agents,
    (agent) => agent.id,
    (agent) => agent.status === "running",
  );
  const list = useRef<HTMLUListElement>(null);
  /** Row that gets the keyboard focus once a removal has re-rendered the tree. */
  const focusAfter = useRef<string | null>(null);
  useEffect(() => {
    const id = focusAfter.current;
    if (id === null) return;
    focusAfter.current = null;
    for (const row of list.current?.querySelectorAll<HTMLElement>("[data-agent]") ?? []) {
      if (row.dataset.agent === id) row.querySelector<HTMLElement>(".subagent-node")?.focus();
    }
  });

  const dismissOne = (id: string, focused: boolean) => {
    if (focused) {
      // The keyboard stays in the tree: on the next row, else the one before.
      const index = tree.agents.findIndex((agent) => agent.id === id);
      const neighbour = tree.agents[index + 1] ?? tree.agents[index - 1];
      focusAfter.current = neighbour?.id ?? null;
    }
    onDismiss([id], focused);
  };

  // The app's count runs on its own timer and may still count one that just left.
  if (agents.length === 0) return null;

  const head = (
    <SubAgentTreeToggle
      agents={agents}
      open={open}
      listId={listId}
      onToggle={() => {
        onToggle(sessionId);
      }}
    />
  );
  // Folded: the list stays as an empty, hidden element, so aria-controls always points at one,
  // and none of its rows render (or tick with the clock) out of sight.
  if (!open) {
    return (
      <>
        {head}
        <ul id={listId} className="subagent-tree" hidden />
      </>
    );
  }

  return (
    <>
      {head}
      <ul
        id={listId}
        className="subagent-tree"
        aria-label={t("subAgents.region", { title: sessionTitle })}
        ref={list}
      >
        {flow.end !== null && <TreeFlowBranch sessionId={sessionId} live={flow.live.length > 0} />}
        {tree.agents.map((agent) => (
          <SubAgentItem
            key={agent.id}
            agent={agent}
            flow={{
              sessionId,
              live: agent.status === "running",
              end: agent.id === flow.end,
            }}
            cwd={cwd}
            now={now}
            picked={agent.id === picked}
            onShow={(byKeyboard) => {
              onShow(sessionId, agent.id, byKeyboard);
            }}
            onClose={(byKeyboard) => {
              dismissOne(agent.id, byKeyboard);
            }}
          />
        ))}
        {tree.more > 0 && (
          <li className="subagent-tree-item">
            <button
              type="button"
              className="subagent-node more"
              title={t("subAgents.showAll")}
              onClick={(event) => {
                onShow(sessionId, null, event.detail === 0);
              }}
            >
              <span className="subagent-node-name">
                {t("subAgents.more", { count: tree.more })}
              </span>
            </button>
          </li>
        )}
        {finished.length >= 2 && (
          <li className="subagent-tree-item">
            <button
              type="button"
              className="subagent-node clear"
              title={t("subAgents.dismissHelp")}
              onClick={(event) => {
                if (event.detail === 0) {
                  focusAfter.current =
                    tree.agents.find((agent) => agent.status !== "finished")?.id ?? null;
                }
                onDismiss(finished, event.detail === 0);
              }}
            >
              <span className="subagent-node-name">{t("subAgents.dismissFinished")}</span>
              <span className="subagent-node-time" aria-hidden="true">
                {finished.length}
              </span>
            </button>
          </li>
        )}
      </ul>
    </>
  );
}

/**
 * The tree's head line: a chevron like the sidebar groups' headers, "Sub-agents" and their number.
 * Folded, it adds how many have gone quiet (no activity for a minute, often a question waiting for
 * an answer) with the rows' own ring, so nothing that needs a look hides; how many run, the row's
 * count above already says.
 */
export function SubAgentTreeToggle({
  agents,
  open,
  listId,
  onToggle,
}: {
  agents: readonly SubAgent[];
  open: boolean;
  /** The list it folds, for aria-controls. */
  listId: string;
  onToggle: () => void;
}) {
  const t = useT();
  const counts = statusCounts(agents);
  const summary = countsText(agents, t);
  return (
    <button
      type="button"
      className="subagent-tree-toggle"
      aria-expanded={open}
      aria-controls={listId}
      title={summary}
      onClick={onToggle}
    >
      <ChevronIcon size={12} />
      <span className="subagent-tree-title" aria-hidden="true">
        {t("subAgents.treeTitle")}
      </span>
      <span className="agent-group-count subagent-tree-count" aria-hidden="true">
        {agents.length}
      </span>
      <span className="sr-only">{t("subAgents.treeCount", { count: agents.length })}</span>
      {!open && (
        <>
          {/* Only the quiet ones get a mark: the row's count already says how many run. */}
          {counts.stale > 0 && (
            <span className="subagent-tree-state stale" aria-hidden="true">
              <span className="subagent-dot stale" />
              {counts.stale}
            </span>
          )}
          <span className="sr-only">{summary}</span>
        </>
      )}
    </button>
  );
}

/**
 * One sub-agent: like Claude Code's list of background agents, the type as the name, what it does
 * now below it, run time and tokens on the right; the task's description is the title. A finished
 * one closes with the text button at the end of its second line, always visible but quiet.
 */
export function SubAgentItem({
  agent,
  cwd,
  now,
  picked,
  onShow,
  onClose,
  flow,
}: {
  agent: SubAgent;
  /** Tree flow: the session the branch belongs to, whether this row is lit and ends the branch. */
  flow?: { sessionId: number; live: boolean; end: boolean };
  /** The session's folder (`runningFigure`). */
  cwd: string | null;
  now: number;
  /** Shown in the open view. */
  picked: boolean;
  onShow: (byKeyboard: boolean) => void;
  onClose: (byKeyboard: boolean) => void;
}) {
  const t = useT();
  const name = agentName(agent, t);
  const title = agentTitle(agent, t);
  const activity = activityText(agent, t);
  const status = t(STATUS_LABELS[agent.status]);
  const ms = elapsedMs(agent, now);
  const time = ms === null ? null : formatElapsed(ms);
  const tokens = agent.tokens === null ? null : formatTokens(agent.tokens);
  const tokensLabel = tokens === null ? null : t("subAgents.tokens", { tokens });
  const closable = agent.status === "finished";
  const closeLabel = t("subAgents.close");
  // The same figure as on the stage: a known definition's, else the drawn visitor of a type that is
  // not Hangar's (such as `Explore`), so every sub-agent under the session has a face.
  const figure = useCrewFigure(agent.agentType, cwd);
  // Calm mode (calm.ts): no figure and no numbers beside the name.
  const calm = useCalm();
  const details = [
    name === title ? null : title,
    // A finished one's activity line repeats its status.
    closable ? null : activity,
    [status, time, tokensLabel].filter((part) => part !== null).join(" · "),
  ].filter((part) => part !== null);
  return (
    <li
      className={closable ? "subagent-tree-item closable" : "subagent-tree-item"}
      data-agent={agent.id}
    >
      {flow !== undefined && (
        <TreeFlowElbow sessionId={flow.sessionId} live={flow.live} end={flow.end} />
      )}
      <button
        type="button"
        className={`subagent-node agent ${agent.status}${picked ? " picked" : ""}`}
        aria-label={[
          name,
          ...details.slice(0, -1),
          status,
          time === null ? null : `${t("subAgents.elapsed")} ${time}`,
          tokensLabel,
        ]
          .filter((part) => part !== null)
          .join(", ")}
        aria-current={picked ? "true" : undefined}
        onClick={(event) => {
          onShow(event.detail === 0);
        }}
      >
        <span className={`subagent-dot ${agent.status}`} aria-hidden="true" />
        {!calm && <AgentFigure figure={figure} size={36} crop="full" />}
        <span className="subagent-node-main" aria-hidden="true">
          <span className="subagent-node-head">
            <span className="subagent-node-name">{name}</span>
            {!calm && (time !== null || tokens !== null) && (
              <span className="subagent-node-time">
                {time}
                {tokens !== null && (
                  <span className="subagent-node-tokens">
                    {time === null ? "" : " · "}
                    {`↓ ${tokens}`}
                  </span>
                )}
              </span>
            )}
          </span>
          <span className="subagent-node-activity">
            <span className="subagent-activity-text">{activity}</span>
            {/* Keeps the room the close button covers, in its own font and width. */}
            {closable && <span className="subagent-close-room">{closeLabel}</span>}
          </span>
        </span>
      </button>
      {closable && (
        <button
          type="button"
          className="subagent-close-text"
          aria-label={t("subAgents.dismiss", { name })}
          title={`${t("subAgents.dismiss", { name })}\n${t("subAgents.dismissHelp")}`}
          onClick={(event) => {
            onClose(event.detail === 0);
          }}
        >
          {closeLabel}
        </button>
      )}
    </li>
  );
}
