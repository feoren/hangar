// "What moved today?" in the second brain (ADR 0040): neurons whose file changed on the local
// calendar day glow softly after, in every shape, big and in the minimap. The time of a file is
// the backend's `time` (the newest commit among the last 400 in a repository, else the entry's
// modification time). Pure, tested in brainToday.test.ts.

import type { Neuron } from "./brain";

/** Whether two moments fall on the same local calendar day (the person's own midnight). */
export function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Whether a file's time (seconds since the epoch, `null` for none) lies on `now`'s local day. */
export function changedToday(time: number | null, now: Date): boolean {
  if (time === null || !Number.isFinite(time)) return false;
  return sameLocalDay(new Date(time * 1000), now);
}

/** The neurons (files and notes, never folders) that changed today, by index. */
export function todayNeurons(neurons: readonly Neuron[], now: Date): number[] {
  const found: number[] = [];
  for (const [index, neuron] of neurons.entries()) {
    if (neuron.kind !== "dir" && changedToday(neuron.time, now)) found.push(index);
  }
  return found;
}

/**
 * Milliseconds until the next local midnight, so the glow of yesterday's files goes out when the
 * day turns. Built from the calendar, not by adding 24 hours: a day with a clock change is 23 or
 * 25 hours long.
 */
export function msUntilNextDay(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(1, next.getTime() - now.getTime());
}

/**
 * The glow of a neuron that changed today: an ember, dimmer than a search match (0.45) and far
 * below an impulse (up to 1), so it reads as an afterglow and never as an alarm. While the brain
 * breathes it swells slowly, each neuron on its own phase; standing still it is steady.
 */
export const TODAY_GLOW = 0.24;
const TODAY_SWELL = 0.07;

export function todayGlow(index: number, time: number, breath: number): number {
  const swell = Math.sin(time * 0.7 + index * 1.37);
  return TODAY_GLOW + breath * TODAY_SWELL * swell;
}
