import { describe, expect, it } from "vitest";

import type { CostAmount } from "./costs";
import type { DailyReview, ReviewProject } from "./dailyReview";
import { todayIsEmpty, todayNumbers } from "./todayNumbers";

function project(overrides: Partial<ReviewProject> = {}): ReviewProject {
  return {
    path: "/work/alpha",
    isRepo: true,
    activeMs: 0,
    runMs: 0,
    sessions: [],
    commits: [],
    files: [],
    fileCount: 0,
    uncommitted: [],
    ...overrides,
  };
}

function review(projects: ReviewProject[], overrides: Partial<DailyReview> = {}): DailyReview {
  return {
    start: 0,
    end: 1,
    activeMs: 0,
    runMs: 0,
    sessionCount: 0,
    turnCount: 0,
    commitCount: 0,
    projects,
    truncated: false,
    ...overrides,
  };
}

const tokens = { input: 1, output: 1, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };
const cost = (costUsd: number | null, partial = false): CostAmount => ({
  tokens,
  total: 2,
  costUsd,
  partial,
});

describe("todayNumbers", () => {
  it("takes sessions and turns from the review and sums the changed files over all projects", () => {
    const numbers = todayNumbers(
      review(
        [
          project({
            fileCount: 4,
            uncommitted: [
              { path: "/work/alpha", worktree: false, files: [], count: 2 },
              { path: "/work/alpha-wt", worktree: true, files: [], count: 1 },
            ],
          }),
          project({ path: "/work/beta", fileCount: 3 }),
        ],
        { sessionCount: 5, turnCount: 17 },
      ),
      cost(0.42),
      "en",
    );
    expect(numbers).toEqual({ sessions: 5, turns: 17, files: 10, cost: "~$0.42" });
  });

  it("counts a file that was committed and changed again once, a work tree's files apart", () => {
    const numbers = todayNumbers(
      review([
        project({
          files: ["a.ts", "b.ts"],
          fileCount: 2,
          uncommitted: [
            { path: "/work/alpha", worktree: false, files: ["b.ts", "c.ts"], count: 2 },
            { path: "/work/alpha-wt", worktree: true, files: ["a.ts"], count: 1 },
          ],
        }),
      ]),
      undefined,
      "en",
    );
    expect(numbers.files).toBe(4);
  });

  it("sums the counts when a list was cut, since the names past the cut are unknown", () => {
    const numbers = todayNumbers(
      review([
        project({
          files: ["a.ts"],
          fileCount: 301,
          uncommitted: [{ path: "/work/alpha", worktree: false, files: ["a.ts"], count: 1 }],
        }),
      ]),
      undefined,
      "en",
    );
    expect(numbers.files).toBe(302);
  });

  it("marks a partly priced cost and shows none without a price or a report", () => {
    expect(todayNumbers(review([]), cost(1.5, true), "en").cost).toBe("~$1.50+");
    expect(todayNumbers(review([]), cost(null), "en").cost).toBeNull();
    expect(todayNumbers(review([]), undefined, "en").cost).toBeNull();
  });
});

describe("todayIsEmpty", () => {
  it("is empty only without sessions, turns and files; a cost alone does not count", () => {
    expect(todayIsEmpty({ sessions: 0, turns: 0, files: 0, cost: "~$0.10" })).toBe(true);
    expect(todayIsEmpty({ sessions: 1, turns: 0, files: 0, cost: null })).toBe(false);
    expect(todayIsEmpty({ sessions: 0, turns: 2, files: 0, cost: null })).toBe(false);
    expect(todayIsEmpty({ sessions: 0, turns: 0, files: 3, cost: null })).toBe(false);
  });
});
