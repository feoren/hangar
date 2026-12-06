// @vitest-environment happy-dom

// The cost limit per session: a row hears of it only once its session's estimated cost reaches
// the limit, and again when the limit changes.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tokens = { input: 1, output: 2, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
vi.mock("./api", () => ({
  COST_USAGE_CHANGED: "cost-usage-changed",
  api: {
    costReport: vi.fn(() =>
      Promise.resolve({
        today: "2026-12-06",
        sessions: [
          { sessionId: 1, tokens, total: 100, costUsd: 6.5, partial: false },
          { sessionId: 2, tokens, total: 100, costUsd: 1, partial: false },
          { sessionId: 3, tokens, total: 100, costUsd: null, partial: false },
        ],
        days: [],
        priceSource: "docs",
        priceDate: "2026-12-01",
      }),
    ),
  },
}));

import { setSessionCostLimit, useSessionCostLimit, useSessionOverCostLimit } from "./useCosts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

function Probe({ id }: { id: number }) {
  const over = useSessionOverCostLimit(id);
  const limit = useSessionCostLimit();
  return <p data-id={id}>{`${String(over)}|${String(limit)}`}</p>;
}

let host: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    setSessionCostLimit(null);
    root?.unmount();
  });
  root = null;
  host.remove();
});

function text(id: number): string {
  return host.querySelector(`[data-id="${String(id)}"]`)?.textContent ?? "";
}

describe("useSessionOverCostLimit", () => {
  it("names only the sessions at or over the limit, and none without a limit", async () => {
    await act(async () => {
      root?.render(
        <>
          <Probe id={1} />
          <Probe id={2} />
          <Probe id={3} />
        </>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    // Off by default: the report is there, nothing is marked.
    expect(text(1)).toBe("null|null");
    act(() => {
      setSessionCostLimit(5);
    });
    expect(text(1)).toBe("6.5|5");
    expect(text(2)).toBe("null|5");
    // Without a price there is nothing to compare.
    expect(text(3)).toBe("null|5");
    act(() => {
      setSessionCostLimit(0.5);
    });
    expect(text(2)).toBe("1|0.5");
    act(() => {
      setSessionCostLimit(null);
    });
    expect(text(1)).toBe("null|null");
  });
});
