// The crew column (docs/wiki/pages/syntheses/crew-column.md): which sub-agents of the session stand
// beside its terminal, in which state and order, when the column shows, which size, side and look
// it takes, which form it takes in a narrow pane, how often a text may change and which files a
// sub-agent touched lately. Pure, so it is tested without React.

import type { AttentionReason, AttentionState } from "./attention";
import { isFileTool } from "./crewText";
import { isCurrent, RESULT_SHOWN_MS, type SubAgent } from "./subAgents";

export type CrewState = "working" | "waiting" | "done" | "quiet";

/** A finished sub-agent shows its result this long, then leaves the column (and the tree). */
export const DONE_LINGER_MS = RESULT_SHOWN_MS;
/** A quiet sub-agent older than this is history, not crew. */
export const QUIET_SHOWN_MS = 10 * 60 * 1000;
/** A text changes at most this often per sub-agent. */
export const BUBBLE_MIN_MS = 2000;
/** Sub-agents the strip and the figures size hold; the rest is a "+N more" line. */
export const MAX_CREW = 6;

/** How big each sub-agent stands in the column (setting `crewSize`). */
export const CREW_SIZES = ["figures", "cards", "rows"] as const;
export type CrewSize = (typeof CREW_SIZES)[number];
export const DEFAULT_CREW_SIZE: CrewSize = "cards";

export function parseCrewSize(value: unknown): CrewSize {
  return CREW_SIZES.find((size) => size === value) ?? DEFAULT_CREW_SIZE;
}

/** Which side of the terminal the column stands on (setting `crewSide`). */
export const CREW_SIDES = ["right", "left"] as const;
export type CrewSide = (typeof CREW_SIDES)[number];
export const DEFAULT_CREW_SIDE: CrewSide = "right";

export function parseCrewSide(value: unknown): CrewSide {
  return CREW_SIDES.find((side) => side === value) ?? DEFAULT_CREW_SIDE;
}

/** The calm look (no stage, no light ring, a state dot): chosen, or always in calm mode. */
export function crewCalmLook(chosen: boolean, calmMode: boolean): boolean {
  return chosen || calmMode;
}

/**
 * Calm mode takes the figures away (ADR 0042): the figures size then shows as cards, which work
 * without a figure.
 */
export function crewSizeShown(size: CrewSize, calmMode: boolean): CrewSize {
  return calmMode && size === "figures" ? "cards" : size;
}

/**
 * Panes narrower than this get the strip above the terminal instead of the column, per size: the
 * terminal keeps about 400 px beside the column.
 */
export const CREW_COLUMN_MIN_PANE: Record<CrewSize, number> = {
  figures: 560,
  cards: 670,
  rows: 630,
};

export type CrewForm = "column" | "strip";

/**
 * Sub-agents each column size holds before the "+N more" line: the smaller each one stands, the
 * more fit without scrolling past the waiting one at the top. The strip keeps `MAX_CREW`, as its
 * chips wrap above the terminal and take its rows.
 */
export const CREW_LIMITS: Record<CrewSize, number> = { figures: MAX_CREW, cards: 8, rows: 10 };

export function crewLimit(form: CrewForm, size: CrewSize): number {
  return form === "strip" ? MAX_CREW : CREW_LIMITS[size];
}

/** The column in a wide pane, the strip in a narrow one; an unmeasured pane counts as wide. */
export function crewForm(paneWidth: number | null, size: CrewSize = DEFAULT_CREW_SIZE): CrewForm {
  return paneWidth !== null && paneWidth < CREW_COLUMN_MIN_PANE[size] ? "strip" : "column";
}

/** The main agent's state at the head of the team: what its session does. */
export type MainAgentState = "working" | "waiting" | "idle";

/** From the session's attention state: waiting for you, working, or ready for the next prompt. */
export function mainAgentState(attention: AttentionState | undefined): MainAgentState {
  return attention === "attention" ? "waiting" : attention === "working" ? "working" : "idle";
}

/**
 * Whether the session waits for a decision of the user: only a pending gate decision counts. A
 * bell does not: Claude Code also rings it for the main agent's idle notice.
 */
export function waitsForDecision(
  attention: string | undefined,
  reason: AttentionReason | null | undefined,
): boolean {
  return attention === "attention" && reason === "gate";
}

/**
 * The sub-agents the session's pending gate decisions name (Claude Code's `agent_id`). A decision
 * that names nobody is the main agent's: the column exists only for Claude Code, which names a
 * sub-agent on every tool call since 2.1.69, so nobody is guessed.
 */
export function waitingSubAgents(
  pending: readonly { sessionId: number; agents: readonly { id: string }[] }[],
  sessionId: number,
): ReadonlySet<string> {
  const named = new Set<string>();
  for (const decision of pending) {
    if (decision.sessionId !== sessionId) continue;
    for (const agent of decision.agents) named.add(agent.id);
  }
  return named;
}

/** Sub-agents are watched for the column while the session supports them and the switch is on. */
export function crewWatchWanted(supportsSubAgents: boolean, enabled: boolean): boolean {
  return supportsSubAgents && enabled;
}

export interface CrewEntry {
  agent: SubAgent;
  state: CrewState;
}

/**
 * The state of one sub-agent, `null` when it does not belong in the column any more (a finished
 * one after its minute, or one that finished before Hangar saw it; a quiet one that is history).
 * `awaited`: a pending gate decision of the session names this sub-agent.
 */
export function crewState(agent: SubAgent, now: number, awaited: boolean): CrewState | null {
  const age = agent.lastActivity === null ? 0 : Math.max(0, now - agent.lastActivity);
  switch (agent.status) {
    case "finished":
      return isCurrent(agent, now) ? "done" : null;
    case "stale":
      if (awaited) return "waiting";
      // Without a time it would stand there for good: it counts as history, like a finished one.
      return agent.lastActivity === null || age > QUIET_SHOWN_MS ? null : "quiet";
    case "running":
      return awaited ? "waiting" : "working";
  }
}

const RANK: Record<CrewState, number> = { waiting: 0, working: 1, quiet: 2, done: 3 };

export interface Crew {
  /** Waiting first, then working, quiet and done; in start order within each. */
  entries: CrewEntry[];
  /** Sub-agents left out for lack of room. */
  more: number;
}

/**
 * The crew of a session: every sub-agent that still belongs in the column, in the order that
 * needs you first: waiting, working, quiet, done, in start order within each (a stable order, so
 * nobody jumps while its state stays). At most `max`; the rest is counted.
 * `waiting`: the sub-agents a pending gate decision names ({@link waitingSubAgents}).
 */
export function crewOf(
  agents: readonly SubAgent[],
  now: number,
  waiting: ReadonlySet<string>,
  max: number = MAX_CREW,
): Crew {
  const all: { entry: CrewEntry; index: number }[] = [];
  agents.forEach((agent, index) => {
    const state = crewState(agent, now, waiting.has(agent.id));
    if (state !== null) all.push({ entry: { agent, state }, index });
  });
  const ranked = all.sort((a, b) => RANK[a.entry.state] - RANK[b.entry.state] || a.index - b.index);
  const kept = ranked.slice(0, max);
  return { entries: kept.map((e) => e.entry), more: all.length - kept.length };
}

/** The column shows when the watch is wanted and somebody stands in it. */
export function crewShown(watchWanted: boolean, crew: Crew): boolean {
  return watchWanted && crew.entries.length > 0;
}

/** What a figure wants to say; `urgent` texts (a change of state) skip the throttle. */
export interface WantedBubble {
  text: string;
  state: CrewState;
}

interface Slot {
  text: string;
  state: CrewState;
  since: number;
}

/**
 * Keeps bubbles calm: a text changes at most once per `minMs` per figure, the newest wanted text
 * wins once the time is over. A change of state shows at once. Holds only the shown texts.
 */
export class BubbleThrottle {
  private slots = new Map<string, Slot>();
  private readonly minMs: number;

  constructor(minMs: number = BUBBLE_MIN_MS) {
    this.minMs = minMs;
  }

  /** The texts to show for `wanted` at `now`; figures that left are forgotten. Idempotent per `now`. */
  update(wanted: ReadonlyMap<string, WantedBubble>, now: number): ReadonlyMap<string, string> {
    const next = new Map<string, Slot>();
    const shown = new Map<string, string>();
    for (const [id, want] of wanted) {
      const slot = this.slots.get(id);
      const change =
        slot !== undefined &&
        slot.text !== want.text &&
        (slot.state !== want.state || now - slot.since >= this.minMs);
      const kept: Slot =
        slot === undefined || change ? { text: want.text, state: want.state, since: now } : slot;
      // The state follows the figure even while an old text is held back.
      next.set(id, kept.state === want.state ? kept : { ...kept, state: want.state });
      shown.set(id, kept.text);
    }
    this.slots = next;
    return shown;
  }
}

/** File chips a card shows at most. */
export const MAX_FILES = 3;

/**
 * The files each sub-agent touched lately (read, wrote, edited), newest first, at most `max`, for
 * the chips on its card. The watch sends only the newest tool call, so the list grows from one
 * snapshot to the next; it lives only in memory and forgets sub-agents that left. Targets come
 * only with excerpts on, so without them there are no chips.
 */
export class RecentFiles {
  private files = new Map<string, readonly string[]>();
  private readonly max: number;

  constructor(max: number = MAX_FILES) {
    this.max = max;
  }

  /** The lists after a snapshot; the same arrays come back for sub-agents whose list stayed. */
  update(agents: readonly SubAgent[]): ReadonlyMap<string, readonly string[]> {
    const next = new Map<string, readonly string[]>();
    for (const agent of agents) {
      const before = this.files.get(agent.id) ?? [];
      const path = agent.tool !== null && isFileTool(agent.tool) ? agent.target : null;
      next.set(
        agent.id,
        path === null || before[0] === path
          ? before
          : [path, ...before.filter((file) => file !== path)].slice(0, this.max),
      );
    }
    this.files = next;
    return next;
  }
}
