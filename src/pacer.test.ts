import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Pacer } from "./pacer";

describe("Pacer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the first call at once", () => {
    const task = vi.fn();
    new Pacer(task, 100).call();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("runs a burst once more at the end of the interval", () => {
    const task = vi.fn();
    const pacer = new Pacer(task, 100);
    pacer.call();
    for (let frame = 0; frame < 5; frame += 1) {
      vi.advanceTimersByTime(16);
      pacer.call();
    }
    expect(task).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(task).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1000);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("keeps a drag of one call per frame to 10 runs a second", () => {
    const task = vi.fn();
    const pacer = new Pacer(task, 100);
    for (let frame = 0; frame < 60; frame += 1) {
      pacer.call();
      vi.advanceTimersByTime(1000 / 60);
    }
    expect(task.mock.calls.length).toBeLessThanOrEqual(11);
    expect(task.mock.calls.length).toBeGreaterThanOrEqual(9);
  });

  it("runs at once again after a quiet interval", () => {
    const task = vi.fn();
    const pacer = new Pacer(task, 100);
    pacer.call();
    vi.advanceTimersByTime(150);
    pacer.call();
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("drops a waiting run on cancel", () => {
    const task = vi.fn();
    const pacer = new Pacer(task, 100);
    pacer.call();
    pacer.call();
    pacer.cancel();
    vi.advanceTimersByTime(500);
    expect(task).toHaveBeenCalledTimes(1);
  });
});
