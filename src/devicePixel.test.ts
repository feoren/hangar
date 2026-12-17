// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import { devicePx, devicePxValue, watchPixelRatio } from "./devicePixel";

describe("devicePx", () => {
  it("is one CSS pixel divided by the scale", () => {
    expect(devicePx(1)).toBe(1);
    expect(devicePx(1.25)).toBe(0.8);
    expect(devicePx(2)).toBe(0.5);
  });

  it("falls back to one CSS pixel for a broken ratio", () => {
    for (const ratio of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(devicePx(ratio)).toBe(1);
    }
  });
});

describe("devicePxValue", () => {
  it("writes a short CSS length that still lands on the device pixel", () => {
    expect(devicePxValue(1)).toBe("1px");
    expect(devicePxValue(1.25)).toBe("0.8px");
    expect(devicePxValue(1.5)).toBe("0.666667px");
    for (const ratio of [1.25, 1.5, 1.75, 2, 2.25, 2.5, 3]) {
      const px = Number.parseFloat(devicePxValue(ratio));
      // Whole device pixels in one and three CSS pixels, as CSS round(down, ...) computes them.
      expect(Math.floor(1 / px)).toBe(Math.floor(ratio));
      expect(Math.floor(3 / px)).toBe(Math.floor(3 * ratio));
    }
  });
});

describe("watchPixelRatio", () => {
  /** The queries the watcher asked for, with how often each got and lost its listener. */
  interface Asked {
    media: string;
    query: MediaQueryList;
    added: number;
    removed: number;
  }
  const asked: Asked[] = [];

  function install(): void {
    asked.length = 0;
    const original = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((media) => {
      const query = original(media);
      const entry: Asked = { media, query, added: 0, removed: 0 };
      const add = query.addEventListener.bind(query);
      const remove = query.removeEventListener.bind(query);
      vi.spyOn(query, "addEventListener").mockImplementation((...args) => {
        entry.added += 1;
        add(...args);
      });
      vi.spyOn(query, "removeEventListener").mockImplementation((...args) => {
        entry.removed += 1;
        remove(...args);
      });
      asked.push(entry);
      return query;
    });
  }

  function setRatio(ratio: number): void {
    Object.defineProperty(window, "devicePixelRatio", { value: ratio, configurable: true });
  }

  function fire(entry: Asked | undefined): void {
    if (entry === undefined) throw new Error("no such query");
    entry.query.dispatchEvent(new Event("change"));
  }

  afterEach(() => {
    vi.restoreAllMocks();
    setRatio(1);
  });

  it("calls back on each change and watches the new ratio afterwards", () => {
    install();
    setRatio(1);
    let calls = 0;
    const stop = watchPixelRatio(() => {
      calls += 1;
    });
    expect(calls).toBe(0);
    expect(asked[0]?.media).toBe("(resolution: 1dppx)");

    setRatio(1.5);
    fire(asked[0]);
    expect(calls).toBe(1);
    expect(asked[0]?.removed).toBe(1);
    expect(asked[1]?.media).toBe("(resolution: 1.5dppx)");

    setRatio(2);
    fire(asked[1]);
    expect(calls).toBe(2);
    expect(asked[2]?.media).toBe("(resolution: 2dppx)");

    stop();
    expect(asked[2]?.removed).toBe(1);
  });
});
