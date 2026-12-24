// @vitest-environment happy-dom

// The context use per session: a change event that arrives before the first snapshot is
// newer than that snapshot, so the snapshot must not replace it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: { payload: unknown }) => void;

const mocks = vi.hoisted(() => ({
  listen: vi.fn<(name: string, handler: Handler) => Promise<() => void>>(),
  usage: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("./api", () => ({
  CONTEXT_USAGE_CHANGED: "context-usage-changed",
  api: { contextUsage: mocks.usage },
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const snapshot = (used: number) => ({ sessions: [{ sessionId: 1, used, window: 1000 }] });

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
  mocks.usage.mockReset();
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
  const { useSessionContext } = await import("./useContextUsage");
  function Probe() {
    return <span>{String(useSessionContext(1)?.used ?? 0)}</span>;
  }
  await act(async () => {
    root?.render(<Probe />);
    await Promise.resolve();
  });
}

describe("useSessionContext", () => {
  it("takes the first snapshot when no change came before it", async () => {
    mocks.usage.mockResolvedValue(snapshot(2));
    await mount();
    expect(host.textContent).toBe("2");
  });

  it("drops the first snapshot when a change arrived while it was on its way", async () => {
    let reply: (value: unknown) => void = () => undefined;
    mocks.usage.mockReturnValue(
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

  it("keeps the model once a compaction made the context use unknown", async () => {
    const at = (used: number | null) => ({
      sessions: [{ sessionId: 1, used, window: 1000, model: "claude-opus-5-5" }],
    });
    mocks.usage.mockResolvedValue(at(500));
    const { useSessionContext, useSessionModel } = await import("./useContextUsage");
    function Probe() {
      const used = useSessionContext(1)?.used;
      const model = useSessionModel(1);
      return <span>{`${String(used)} ${String(model)}`}</span>;
    }
    await act(async () => {
      root?.render(<Probe />);
      await Promise.resolve();
    });
    expect(host.textContent).toBe("500 claude-opus-5-5");
    act(() => {
      handler({ payload: at(null) });
    });
    expect(host.textContent).toBe("undefined claude-opus-5-5");
  });
});
