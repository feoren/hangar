// The card at a neuron of the second brain (ADR 0040): a click on a neuron or a session's core
// opens a small card right at it, with what it is and what to do with it. Here the rules: where
// the card sits so it stays in the stage with its arrow on the neuron, which sessions can take a
// file as context, which program a new session with the file starts, and which sessions work on
// a file now. Pure, tested in brainCard.test.ts; the card itself lives in BrainView.tsx.

import type { Core } from "./brainActivity";
import { sameFolder } from "./brainActivity";
import { shellKind } from "./pathQuote";

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface CardPlacement {
  left: number;
  top: number;
  /** Where the card sits relative to its neuron; the arrow points the other way. */
  side: "above" | "below";
  /** The arrow's middle from the card's left edge; `null` when the neuron is out of view. */
  arrow: number | null;
}

/** Space kept between the card and the stage's edges. */
export const CARD_MARGIN = 8;
/** Space between the neuron and the card, the arrow's length. */
export const CARD_GAP = 18;
/** The arrow stays this far from the card's corners, clear of the rounded edge. */
const ARROW_INSET = 16;

function clamp(value: number, low: number, high: number): number {
  return high < low ? low : Math.min(high, Math.max(low, value));
}

/**
 * Where the card goes for a neuron drawn at `anchor` in a stage of `bounds` (CSS pixels): above
 * the neuron, centered, its arrow on the neuron; below when there is no room above; on the side
 * with more room when neither fits, then pushed into the stage. Always inside the stage with
 * CARD_MARGIN to spare (a card larger than the stage starts at the margin). A neuron outside the
 * stage (zoomed past it) keeps the card at the nearest edge without an arrow.
 */
export function placeCard(anchor: Point, card: Size, bounds: Size): CardPlacement {
  const inside =
    anchor.x >= 0 && anchor.x <= bounds.width && anchor.y >= 0 && anchor.y <= bounds.height;
  const x = clamp(anchor.x, 0, bounds.width);
  const y = clamp(anchor.y, 0, bounds.height);
  const roomAbove = y - CARD_GAP - CARD_MARGIN;
  const roomBelow = bounds.height - y - CARD_GAP - CARD_MARGIN;
  const side: CardPlacement["side"] =
    roomAbove >= card.height || roomAbove >= roomBelow ? "above" : "below";
  const wanted = side === "above" ? y - CARD_GAP - card.height : y + CARD_GAP;
  const top = clamp(wanted, CARD_MARGIN, bounds.height - CARD_MARGIN - card.height);
  const left = clamp(x - card.width / 2, CARD_MARGIN, bounds.width - CARD_MARGIN - card.width);
  const arrow = inside ? clamp(x - left, ARROW_INSET, card.width - ARROW_INSET) : null;
  return { left, top, side, arrow };
}

// ---------------------------------------------------------------------------------------------
// Context for an agent

/** A session as the card weighs it as a target for a file. */
export interface TargetSession {
  id: number;
  title: string;
  cwd: string;
  /** Its program is an agent CLI (sessionChip.ts `runsAgent`), not a plain shell. */
  agent: boolean;
  /** Its process still runs (not exited). */
  running: boolean;
}

/**
 * The sessions that can take a file of `folder` as context: running agent sessions in that very
 * folder, the active one first, then in the sidebar's order. A shell is left out: it would run
 * the path as a command. The first is the card's preselected target.
 */
export function contextTargets<T extends TargetSession>(
  sessions: readonly T[],
  folder: string,
  activeId: number | null,
): T[] {
  const fit = sessions.filter(
    (session) => session.agent && session.running && sameFolder(session.cwd, folder),
  );
  return [...fit].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
}

/** A program as the card needs it to start a session. */
export interface StartProgram {
  id: string;
  command: string;
}

/**
 * The program a new session with a file starts: the program started last when it is an agent,
 * else the first agent the person can start; `undefined` when no agent can start (then the card
 * offers no new session, since a shell would run the path as a command).
 */
export function newSessionProgram<T extends StartProgram>(
  startable: readonly T[],
  lastId: string | null,
): T | undefined {
  const agents = startable.filter((program) => shellKind(program.command) === "agent");
  return agents.find((program) => program.id === lastId) ?? agents[0];
}

/** The cores whose agent changed the file of `neuron` (its local claims), in their order. */
export function workersOn(cores: readonly Core[], neuron: number): Core[] {
  return cores.filter((core) => core.held.includes(neuron));
}
