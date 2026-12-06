// The calm "Today" card: what the day held in four numbers. Built only from what Hangar already
// records: the daily review (work log and git, ADR 0011) and today's entry of the cost report
// (costs-and-handover.md). Pure, so the sums are tested without React or the backend.

import { costText, type CostAmount } from "./costs";
import type { DailyReview, ReviewProject } from "./dailyReview";

export interface TodayNumbers {
  /** Sessions that ran today. */
  sessions: number;
  /** Turns the agents finished: working phases that ended today (ADR 0011). */
  turns: number;
  /** Files changed today: those of the day's commits plus what is uncommitted right now, once each. */
  files: number;
  /** Estimated cost as "~$0.42" (a "+" when part has no price); `null` without a price. */
  cost: string | null;
}

/**
 * Files one project changed today: the day's commits plus what is uncommitted now. A file that
 * was committed and changed again counts once, joined by its path within the project's own tree;
 * a work tree's files are its own. Only when a list was cut at its limit (`MAX_PROJECT_FILES`)
 * are the counts summed, since the names past the cut are unknown.
 */
function changedFiles(project: ReviewProject): number {
  const complete =
    project.files.length >= project.fileCount &&
    project.uncommitted.every((tree) => tree.files.length >= tree.count);
  if (!complete) {
    return project.uncommitted.reduce((sum, tree) => sum + tree.count, project.fileCount);
  }
  const names = new Set(project.files);
  for (const tree of project.uncommitted) {
    for (const file of tree.files) names.add(tree.worktree ? `${tree.path}\n${file}` : file);
  }
  return names.size;
}

/** The card's numbers. */
export function todayNumbers(
  review: DailyReview,
  cost: CostAmount | undefined,
  language: string,
): TodayNumbers {
  let files = 0;
  for (const project of review.projects) files += changedFiles(project);
  return {
    sessions: review.sessionCount,
    turns: review.turnCount,
    files,
    cost: cost === undefined ? null : costText(cost, language),
  };
}

/** Nothing happened today that the card could count: the card says so instead of four zeros. */
export function todayIsEmpty(numbers: TodayNumbers): boolean {
  return numbers.sessions === 0 && numbers.turns === 0 && numbers.files === 0;
}
