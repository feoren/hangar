import { describe, expect, it } from "vitest";

import type { Profile } from "./api";
import {
  CLEAR,
  formatClock,
  LIMIT_HIGH_PERCENT,
  limitState,
  noticeKey,
  parseSessionLimits,
  rescueOffer,
  rescueTarget,
  resetStartAt,
  sameLimits,
  START_BUFFER_MS,
  type SessionLimits,
} from "./limitRescue";

/** 2026-11-29 14:00 local time, "now" of the tests. */
const NOW = new Date(2026, 10, 29, 14, 0).getTime();
const HOUR = 3_600_000;

function limits(
  fiveHour: [number, number | null] | null,
  sevenDay: [number, number | null] | null = null,
): SessionLimits {
  const window = (entry: [number, number | null] | null) =>
    entry === null ? null : { used: entry[0], resetsAt: entry[1] };
  return { fiveHour: window(fiveHour), sevenDay: window(sevenDay) };
}

function profile(id: string, command: string): Profile {
  return {
    id,
    name: id,
    command,
    args: [],
    cwd: null,
    icon: null,
    source: "catalog",
    installed: true,
    homepage: null,
    installHint: null,
  };
}

describe("parseSessionLimits", () => {
  it("reads the backend's answer, seconds as milliseconds", () => {
    const parsed = parseSessionLimits([
      { sessionId: 3, fiveHour: { used: 92.5, resetsAt: 1_800_000_000 }, sevenDay: null },
      { sessionId: 4, fiveHour: null, sevenDay: { used: 10 } },
    ]);
    expect(parsed.get(3)).toEqual(limits([92.5, 1_800_000_000_000]));
    expect(parsed.get(4)).toEqual(limits(null, [10, null]));
  });

  it("drops what is malformed and keeps the rest", () => {
    const parsed = parseSessionLimits([
      null,
      { sessionId: "1", fiveHour: { used: 5 } },
      { sessionId: 2.5, fiveHour: { used: 5 } },
      { sessionId: 6, fiveHour: { used: -1 }, sevenDay: { used: "x" } },
      { sessionId: 7, fiveHour: { used: 50, resetsAt: -3 } },
    ]);
    expect([...parsed.keys()]).toEqual([7]);
    expect(parsed.get(7)?.fiveHour?.resetsAt).toBeNull();
    expect(parseSessionLimits({ sessions: [] }).size).toBe(0);
  });

  it("compares two readings by their numbers", () => {
    const a = new Map([[1, limits([50, NOW])]]);
    expect(sameLimits(a, new Map([[1, limits([50, NOW])]]))).toBe(true);
    expect(sameLimits(a, new Map([[1, limits([51, NOW])]]))).toBe(false);
    expect(sameLimits(a, new Map([[2, limits([50, NOW])]]))).toBe(false);
    expect(sameLimits(a, new Map())).toBe(false);
  });
});

describe("limitState", () => {
  it("is clear below the threshold and without limits", () => {
    expect(limitState(undefined, NOW)).toEqual(CLEAR);
    expect(limitState(limits([LIMIT_HIGH_PERCENT - 0.1, NOW + HOUR]), NOW)).toEqual(CLEAR);
  });

  it("is high from the threshold on, naming the fuller window", () => {
    expect(limitState(limits([90, NOW + HOUR]), NOW)).toEqual({
      kind: "high",
      window: "fiveHour",
      used: 90,
      resetsAt: NOW + HOUR,
    });
    expect(limitState(limits([91, NOW + HOUR], [96, NOW + 50 * HOUR]), NOW)).toMatchObject({
      kind: "high",
      window: "sevenDay",
      used: 96,
    });
  });

  it("is reached at 100 %, before any high window", () => {
    expect(limitState(limits([100, NOW + HOUR], [95, NOW + 50 * HOUR]), NOW)).toEqual({
      kind: "reached",
      window: "fiveHour",
      resetsAt: NOW + HOUR,
    });
  });

  it("takes the later reset of two reached windows", () => {
    expect(limitState(limits([100, NOW + HOUR], [100, NOW + 50 * HOUR]), NOW)).toEqual({
      kind: "reached",
      window: "sevenDay",
      resetsAt: NOW + 50 * HOUR,
    });
  });

  it("treats a window whose reset has passed as reset", () => {
    expect(limitState(limits([100, NOW - 1]), NOW)).toEqual(CLEAR);
    expect(limitState(limits([100, NOW]), NOW)).toEqual(CLEAR);
    // Without a reset time the share stands.
    expect(limitState(limits([100, null]), NOW)).toMatchObject({ kind: "reached", resetsAt: null });
  });
});

describe("resetStartAt", () => {
  it("starts the buffer after a reached limit's reset", () => {
    expect(resetStartAt(limitState(limits([100, NOW + HOUR]), NOW))).toBe(
      NOW + HOUR + START_BUFFER_MS,
    );
    expect(START_BUFFER_MS).toBe(120_000);
  });

  it("has no start without a reached limit or a reset time", () => {
    expect(resetStartAt(limitState(limits([95, NOW + HOUR]), NOW))).toBeNull();
    expect(resetStartAt(limitState(limits([100, null]), NOW))).toBeNull();
    expect(resetStartAt(CLEAR)).toBeNull();
  });
});

describe("rescueTarget", () => {
  const codex = profile("codex", "C:\\npm\\codex.cmd");
  const opus = profile("claude-opus", "C:\\npm\\claude.cmd");

  it("skips another profile of the same program: it shares the limit", () => {
    expect(rescueTarget([opus, codex], "claude")).toBe(codex);
    expect(rescueTarget([opus], "/usr/local/bin/claude")).toBeNull();
    expect(rescueTarget([], "claude")).toBeNull();
  });
});

describe("rescueOffer", () => {
  const codex = profile("codex", "codex");
  const reached = limitState(limits([100, NOW + HOUR]), NOW);
  const high = limitState(limits([95, NOW + HOUR]), NOW);

  it("offers the handover only with a target", () => {
    expect(rescueOffer(high, codex)).toEqual({ handover: true, startAtReset: false });
    expect(rescueOffer(high, null)).toBeNull();
  });

  it("offers the start once reached with a known reset", () => {
    expect(rescueOffer(reached, null)).toEqual({ handover: false, startAtReset: true });
    expect(rescueOffer(reached, codex)).toEqual({ handover: true, startAtReset: true });
    expect(rescueOffer(limitState(limits([100, null]), NOW), null)).toBeNull();
    expect(rescueOffer(CLEAR, codex)).toBeNull();
  });

  it("keys a notice by state, window and reset", () => {
    expect(noticeKey(high)).not.toBe(noticeKey(reached));
    expect(noticeKey(reached)).toBe(noticeKey(limitState(limits([100, NOW + HOUR]), NOW + 5)));
    expect(noticeKey(reached)).not.toBe(noticeKey(limitState(limits([100, NOW + 2 * HOUR]), NOW)));
  });
});

describe("formatClock", () => {
  it("says the time today and adds the weekday on another day", () => {
    expect(formatClock(new Date(2026, 10, 29, 18, 2).getTime(), NOW, "de")).toBe("18:02");
    const tomorrow = formatClock(new Date(2026, 10, 30, 9, 5).getTime(), NOW, "de");
    expect(tomorrow).toContain("09:05");
    expect(tomorrow).toMatch(/^Mo/);
  });
});
