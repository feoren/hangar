// @vitest-environment happy-dom

// The local servers' store in the window: it reads `local_llm_status` once, follows
// `local-llm-changed` and asks for a probe at once when the window gains focus.

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  status: vi.fn<() => Promise<unknown>>(),
  refresh: vi.fn<() => Promise<unknown>>(),
  start: vi.fn<(server: string) => Promise<unknown>>(),
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    calls.handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      localLlmStatus: calls.status,
      localLlmRefresh: calls.refresh,
      startLocalServer: calls.start,
    },
  };
});

import { LOCAL_LLM_CHANGED } from "./api";
import type { LocalLlmState } from "./localLlm";
import { acceptLocalLlm, startLocalServer, useLocalLlm, useStartStatus } from "./useLocalLlm";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const OFF = {
  ollama: { running: false, models: [] },
  lmstudio: { running: false, models: [] },
  llamaapp: { running: false, models: [] },
  strata: { running: false, models: [] },
  unsloth: { running: false, models: [] },
  magnitude: { running: false, models: [] },
};
const ON = {
  ollama: { running: true, models: [{ id: "qwen3:8b", label: "qwen3:8b", loaded: false }] },
  lmstudio: { running: false, models: [] },
  llamaapp: { running: false, models: [] },
  strata: { running: false, models: [] },
  unsloth: { running: false, models: [] },
  magnitude: { running: false, models: [] },
};

const seenStates: (LocalLlmState | null)[] = [];
function Probe() {
  const state = useLocalLlm();
  useEffect(() => {
    seenStates.push(state);
  }, [state]);
  return null;
}

const seen = () => seenStates.at(-1);

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  calls.status.mockResolvedValue(OFF);
  calls.refresh.mockResolvedValue(OFF);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("useLocalLlm", () => {
  it("reads the state, follows the event and probes on focus", async () => {
    act(() => {
      root.render(<Probe />);
    });
    await settle();
    expect(calls.status).toHaveBeenCalledOnce();
    expect(seen()).toEqual(OFF);

    act(() => {
      calls.handlers.get(LOCAL_LLM_CHANGED)?.({ payload: ON });
    });
    expect(seen()).toEqual(ON);

    // A malformed payload changes nothing.
    act(() => {
      calls.handlers.get(LOCAL_LLM_CHANGED)?.({ payload: "nonsense" });
    });
    expect(seen()).toEqual(ON);

    act(() => {
      window.dispatchEvent(new Event("focus"));
      // Focus and visibility together still probe once.
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(calls.refresh).toHaveBeenCalledOnce();
    expect(seen()).toEqual(OFF);
  });
});

describe("starting a server", () => {
  let startsSeen: Partial<Record<string, string>>[] = [];
  function Starts() {
    const starts = useStartStatus();
    useEffect(() => {
      startsSeen.push(starts);
    }, [starts]);
    return null;
  }

  it("is 'starting' while it runs, ignores a second start, and ends cleared", async () => {
    startsSeen = [];
    let finish: (value: unknown) => void = () => undefined;
    calls.start.mockReset();
    calls.start.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => {
      root.render(<Starts />);
    });
    await act(async () => {
      void startLocalServer("lmstudio");
      void startLocalServer("lmstudio");
      await Promise.resolve();
    });
    expect(calls.start).toHaveBeenCalledTimes(1);
    expect(startsSeen.at(-1)).toEqual({ lmstudio: "starting" });
    await act(async () => {
      finish(ON);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(startsSeen.at(-1)).toEqual({});
  });

  it("is 'failed' after a start that did not work, until the next try", async () => {
    startsSeen = [];
    calls.start.mockReset();
    calls.start.mockImplementation(() => Promise.reject(new Error("failed")));
    act(() => {
      root.render(<Starts />);
    });
    await act(async () => {
      await startLocalServer("lmstudio");
    });
    expect(startsSeen.at(-1)).toEqual({ lmstudio: "failed" });
    calls.start.mockImplementation(() => new Promise(() => undefined));
    await act(async () => {
      void startLocalServer("lmstudio");
      await Promise.resolve();
    });
    expect(startsSeen.at(-1)).toEqual({ lmstudio: "starting" });
  });
});

describe("what a start left to say", () => {
  const ANSWERS = [
    { running: true, models: [] },
    { running: false, models: [], hint: "keyMissing" },
  ];

  it.each(
    ["timeout", "failed"].flatMap((code) => ANSWERS.map((answer) => [code, answer] as const)),
  )("is gone once the server answers (%s, %o)", async (code, answer) => {
    const seen: { status?: string | undefined } = {};
    function Probe() {
      const status = useStartStatus().unsloth;
      useEffect(() => {
        seen.status = status;
      });
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => {
      acceptLocalLlm(OFF);
      root.render(<Probe />);
    });
    calls.start.mockReset().mockRejectedValue(code);
    await act(async () => {
      await startLocalServer("unsloth");
    });
    expect(seen.status).toBe(code === "timeout" ? "slow" : "failed");
    act(() => {
      // Its program alone is no answer: the message stays.
      acceptLocalLlm({ ...OFF, unsloth: { running: false, models: [], hint: "appOnly" } });
    });
    expect(seen.status).toBe(code === "timeout" ? "slow" : "failed");
    act(() => {
      acceptLocalLlm({ ...OFF, unsloth: answer });
    });
    expect(seen.status).toBeUndefined();
    // Off again later: nothing old comes back.
    act(() => {
      acceptLocalLlm(OFF);
    });
    expect(seen.status).toBeUndefined();
    act(() => {
      root.unmount();
    });
  });
});
