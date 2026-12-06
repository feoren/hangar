import { describe, expect, it } from "vitest";

import { nextWaitingSession } from "./waitingTour";

describe("nextWaitingSession", () => {
  const since = new Map([
    [7, 3000],
    [2, 1000],
    [5, 2000],
  ]);

  it("starts with the session that has waited longest", () => {
    expect(nextWaitingSession(since, null)).toBe(2);
    expect(nextWaitingSession(since, 99)).toBe(2);
  });

  it("goes on to the next younger one and wraps around", () => {
    expect(nextWaitingSession(since, 2)).toBe(5);
    expect(nextWaitingSession(since, 5)).toBe(7);
    expect(nextWaitingSession(since, 7)).toBe(2);
  });

  it("stays on the only waiting session", () => {
    expect(nextWaitingSession(new Map([[4, 10]]), 4)).toBe(4);
  });

  it("returns null when nothing waits", () => {
    expect(nextWaitingSession(new Map(), 1)).toBeNull();
  });

  it("orders equal times by id", () => {
    const tie = new Map([
      [9, 100],
      [3, 100],
    ]);
    expect(nextWaitingSession(tie, null)).toBe(3);
    expect(nextWaitingSession(tie, 3)).toBe(9);
  });
});
