import { describe, expect, it } from "vitest";

import type { Neuron } from "./brain";
import {
  changedToday,
  msUntilNextDay,
  sameLocalDay,
  TODAY_GLOW,
  todayGlow,
  todayNeurons,
} from "./brainToday";

/** Seconds since the epoch of a local time, as the backend sends a file's time. */
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

const neuron = (path: string, kind: Neuron["kind"], time: number | null): Neuron => ({
  path,
  kind,
  name: path,
  depth: 1,
  parent: 0,
  time,
});

describe("changedToday", () => {
  const now = new Date(2026, 11, 5, 14, 30);

  it("counts a time on the same local day, from midnight on", () => {
    expect(changedToday(seconds(new Date(2026, 11, 5, 0, 0, 1)), now)).toBe(true);
    expect(changedToday(seconds(new Date(2026, 11, 5, 14, 0)), now)).toBe(true);
  });

  it("leaves out yesterday, even a minute before midnight, and unknown times", () => {
    expect(changedToday(seconds(new Date(2026, 11, 4, 23, 59)), now)).toBe(false);
    expect(changedToday(seconds(new Date(2025, 11, 5, 14, 0)), now)).toBe(false);
    expect(changedToday(null, now)).toBe(false);
    expect(changedToday(Number.NaN, now)).toBe(false);
  });

  it("follows the local day, not the UTC day", () => {
    const lateEvening = new Date(2026, 11, 5, 23, 50);
    const earlyMorning = new Date(2026, 11, 6, 0, 10);
    expect(sameLocalDay(lateEvening, earlyMorning)).toBe(false);
    expect(changedToday(seconds(lateEvening), earlyMorning)).toBe(false);
    expect(changedToday(seconds(earlyMorning), new Date(2026, 11, 6, 23, 59))).toBe(true);
  });
});

describe("todayNeurons", () => {
  it("picks files and notes of today, never folders", () => {
    const now = new Date(2026, 11, 5, 12, 0);
    const today = seconds(new Date(2026, 11, 5, 9, 0));
    const old = seconds(new Date(2026, 10, 1, 9, 0));
    const neurons = [
      neuron("", "dir", null),
      neuron("src", "dir", today),
      neuron("src/a.ts", "file", today),
      neuron("src/b.ts", "file", old),
      neuron("notes/plan.md", "note", today),
      neuron("src/c.ts", "file", null),
    ];
    expect(todayNeurons(neurons, now)).toEqual([2, 4]);
  });
});

describe("msUntilNextDay", () => {
  it("lands on the next local midnight", () => {
    const now = new Date(2026, 11, 5, 23, 0);
    const wait = msUntilNextDay(now);
    const then = new Date(now.getTime() + wait);
    expect(then.getDate()).toBe(6);
    expect(then.getHours()).toBe(0);
    expect(then.getMinutes()).toBe(0);
    expect(sameLocalDay(then, now)).toBe(false);
  });

  it("is never zero, so a timer at midnight does not spin", () => {
    expect(msUntilNextDay(new Date(2026, 11, 6, 0, 0, 0, 0))).toBeGreaterThan(0);
  });
});

describe("todayGlow", () => {
  it("stays a soft ember, steady while the brain stands still", () => {
    expect(todayGlow(3, 10, 0)).toBe(TODAY_GLOW);
    for (let t = 0; t < 20; t += 0.7) {
      const glow = todayGlow(7, t, 1);
      // Below a search match (0.45) and well above nothing.
      expect(glow).toBeGreaterThan(0.15);
      expect(glow).toBeLessThan(0.35);
    }
  });
});
