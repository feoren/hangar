// "While you were away" (ADR 0042): when the window was out of the person's sight for a while, a
// row whose session changed in the meantime says so in one quiet sentence ("Done · Files changed:
// 3 · Waiting for you", "Working for 12 min"), until the session is looked at. Built from what
// the app already knows: the row's state (attention and chip), the files the session's claims
// list (claims.ts) and the start of its working phase (statusLine.ts Activity). The daily work
// log (work_log.rs) is not read: it records whole phases per day for the review, while this is
// about the minutes since the window left. Pure, with the time passed in.
//
// "Away" is the window not watched (hidden or without the keyboard focus, as attention.ts counts
// it). A locked screen takes the focus from the window, so a locked machine counts without an
// event of its own. A short look at another program stays below `AWAY_AFTER_MS` and says nothing.

import type { MessageKey, Translate } from "./i18n";
import { formatDuration } from "./statusLine";
import type { ChipKind } from "./sessionChip";

/**
 * How long the window has to be out of sight first. Ten minutes: long enough that switching to a
 * browser or a chat never counts, short enough that a coffee break does; the same default as the
 * wait hint (waitHint.ts), which already treats ten minutes as "long".
 */
export const AWAY_AFTER_MS = 10 * 60_000;

/** What a session was doing, coarsely: only a change between two of these is news. */
export type AwayPhase = "working" | "waiting" | "asks" | "resting" | "ended" | "other";

export function awayPhase(chip: ChipKind | null): AwayPhase {
  switch (chip) {
    case "working":
      return "working";
    case "done":
      return "waiting";
    case "asks":
      return "asks";
    case "paused":
      return "resting";
    case "failed":
    case "ended":
      return "ended";
    case null:
      return "other";
  }
}

/** One session as the summary needs it, taken when the window leaves and when it returns. */
export interface AwayFacts {
  phase: AwayPhase;
  /** Paths its claims list (claims.ts) as changed. */
  files: ReadonlySet<string>;
  /** Start of the current working phase (epoch ms); `null` while not working. */
  workingSince: number | null;
}

/** What happened to one session while the window was away. */
export interface AwayNote {
  phase: AwayPhase;
  /** Files that came into its changes since the window left. */
  files: number;
  /** How long it has worked, while it works. */
  workingMs: number | null;
}

/**
 * The news of one session; `null` when nothing happened that a person would want to hear: the
 * same state and no new files, a session that was not there when the window left, a resting shell.
 */
export function awayNote(
  before: AwayFacts | undefined,
  after: AwayFacts,
  now: number,
): AwayNote | null {
  if (before === undefined) return null;
  let files = 0;
  for (const path of after.files) if (!before.files.has(path)) files += 1;
  const moved = after.phase !== before.phase;
  if (!moved && files === 0) return null;
  if (after.phase === "other" && files === 0) return null;
  return {
    phase: after.phase,
    files,
    workingMs:
      after.phase === "working" && after.workingSince !== null ? now - after.workingSince : null,
  };
}

/** The window has been out of sight since `leftAt`, with these sessions at that moment. */
export interface AwayState {
  leftAt: number;
  before: ReadonlyMap<number, AwayFacts>;
}

/**
 * The window left. A second call while it is away keeps the first moment: the window may lose the
 * focus to one program after another.
 */
export function leave(
  state: AwayState | null,
  now: number,
  facts: ReadonlyMap<number, AwayFacts>,
): AwayState {
  return state ?? { leftAt: now, before: facts };
}

/**
 * The window is back: the news of every session whose id is not in `seen`, or none when it was
 * away less than `AWAY_AFTER_MS`. A session the person already looks at needs no sentence.
 */
export function returned(
  state: AwayState | null,
  now: number,
  facts: ReadonlyMap<number, AwayFacts>,
  seen: ReadonlySet<number>,
): Map<number, AwayNote> {
  const notes = new Map<number, AwayNote>();
  if (state === null || now - state.leftAt < AWAY_AFTER_MS) return notes;
  for (const [id, after] of facts) {
    if (seen.has(id)) continue;
    const note = awayNote(state.before.get(id), after, now);
    if (note !== null) notes.set(id, note);
  }
  return notes;
}

const PHASE_TEXT: Partial<Record<AwayPhase, MessageKey>> = {
  asks: "away.needsAnswer",
  ended: "away.ended",
};

/**
 * The sentence, its parts joined by " · ": what became of the session, the files, and whether it
 * waits for the person. A session that went quiet is "Done" and "Waiting for you"; one that asks
 * only needs the answer.
 */
export function awayText(note: AwayNote, language: string, t: Translate): string {
  const parts: string[] = [];
  const phaseKey = PHASE_TEXT[note.phase];
  if (note.phase === "working") {
    const duration = note.workingMs === null ? null : formatDuration(note.workingMs, language);
    parts.push(duration === null ? t("away.working") : t("away.workingFor", { duration }));
  } else if (note.phase === "waiting" || note.phase === "resting") {
    parts.push(t("away.done"));
  } else if (phaseKey !== undefined) {
    parts.push(t(phaseKey));
  }
  if (note.files > 0) parts.push(t("away.files", { count: note.files }));
  if (note.phase === "waiting") parts.push(t("away.waits"));
  return parts.join(" · ");
}
