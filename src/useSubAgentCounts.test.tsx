// @vitest-environment happy-dom

// The running sub-agents per session: a change event that arrives before the first snapshot is
// newer than that snapshot, so the snapshot must not replace it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: { payload: unknown }) => void;

const mocks = vi.hoisted(() => ({
  listen: vi.fn<(name: string, handler: Handler) => Promise<() => void>>(),
  counts: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("./api", () => ({
  SUB_AGENT_COUNTS_CHANGED: "sub-agent-counts-changed",
  api: { subAgentCounts: mocks.counts },
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const snapshot = (running: number) => ({ sessions: [{ sessionId: 1, running }] });

let host: HTMLDivElement;
let root: Root | null = null;
let handler: Handler = () => undefined;

beforeEach(() => {
  // The store starts once per module; every test needs its own.
  vi.resetModules();
  handler = () => undefined;
  mocks.listen.mockReset().mockImplementation((_name, next) => {
    handler = next;
    return Promise.resolve(() => undefined);
  });
  mocks.counts.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

async function mount() {
  const { useSubAgentCount } = await import("./useSubAgentCounts");
  function Probe() {
    return <span>{String(useSubAgentCount(1))}</span>;
  }
  await act(async () => {
    root?.render(<Probe />);
    await Promise.resolve();
  });
}

describe("useSubAgentCount", () => {
  it("takes the first snapshot when no change came before it", async () => {
    mocks.counts.mockResolvedValue(snapshot(2));
    await mount();
    expect(host.textContent).toBe("2");
  });

  it("drops the first snapshot when a change arrived while it was on its way", async () => {
    let reply: (value: unknown) => void = () => undefined;
    mocks.counts.mockReturnValue(
      new Promise((resolve) => {
        reply = resolve;
      }),
    );
    await mount();
    expect(host.textContent).toBe("0");

    act(() => {
      handler({ payload: snapshot(3) });
    });
    expect(host.textContent).toBe("3");

    await act(async () => {
      reply(snapshot(1));
      await Promise.resolve();
    });
    expect(host.textContent).toBe("3");
  });
});
