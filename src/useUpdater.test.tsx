// @vitest-environment happy-dom

// The update check: an automatic check runs silently and leaves a found update on offer, and a
// failed check only replaces the "checking" state, never an install already under way.

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  check: vi.fn<() => Promise<unknown>>(),
  blocked: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({ check: mocks.check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
vi.mock("./api", () => ({
  api: { appUpdateBlocked: mocks.blocked },
  errorText: (error: unknown) => String(error),
}));
vi.mock("./usageStats", () => ({ countFeatureNow: vi.fn(() => Promise.resolve()) }));

import { useUpdater } from "./useUpdater";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

type Hook = ReturnType<typeof useUpdater>;

let host: HTMLDivElement;
let root: Root | null = null;
let latest: Hook | null = null;

function hook(): Hook {
  if (latest === null) throw new Error("hook not rendered");
  return latest;
}

function Probe() {
  const current = useUpdater("1.0.0", false);
  useEffect(() => {
    latest = current;
  });
  return <span>{current.state.kind}</span>;
}

const kind = () => host.textContent;

/** An update whose download never ends, so an install stays "installing". */
function stuckUpdate() {
  return { download: () => new Promise<void>(() => undefined) };
}

/** A check whose answer the test gives later. */
function deferredCheck() {
  let answer: (value: unknown) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  mocks.check.mockReturnValueOnce(
    new Promise((resolve, reject) => {
      answer = resolve;
      fail = reject;
    }),
  );
  return { answer, fail };
}

async function run(manual: boolean) {
  await act(async () => {
    void hook().check(manual);
    await Promise.resolve();
  });
}

async function settle(step: () => void) {
  await act(async () => {
    step();
    await Promise.resolve();
  });
}

beforeEach(() => {
  mocks.check.mockReset();
  mocks.blocked.mockReset().mockResolvedValue(false);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(<Probe />);
  });
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

describe("useUpdater", () => {
  it("leaves a found update on offer while an automatic check runs and when it fails", async () => {
    mocks.check.mockResolvedValueOnce(stuckUpdate());
    await run(true);
    expect(kind()).toBe("available");

    const later = deferredCheck();
    await run(false);
    expect(kind()).toBe("available");
    await settle(() => {
      later.fail(new Error("offline"));
    });
    expect(kind()).toBe("available");
  });

  it("still shows a manual check as checking and reports its failure", async () => {
    const pending = deferredCheck();
    await run(true);
    expect(kind()).toBe("checking");
    await settle(() => {
      pending.fail(new Error("offline"));
    });
    expect(kind()).toBe("error");
  });

  it("downloads nothing when the app cannot be replaced where it lies", async () => {
    const download = vi.fn(() => Promise.resolve());
    mocks.check.mockResolvedValueOnce({ download });
    mocks.blocked.mockResolvedValue(true);
    await run(true);
    const found = hook().state;
    if (found.kind !== "available") throw new Error("an update should be on offer");
    await act(async () => {
      await hook().install(found.update);
    });
    expect(kind()).toBe("error");
    expect(download).not.toHaveBeenCalled();
  });

  it("keeps an install under way when a check fails meanwhile", async () => {
    mocks.check.mockResolvedValueOnce(stuckUpdate());
    await run(true);
    const found = hook().state;
    if (found.kind !== "available") throw new Error("an update should be on offer");
    const pending = deferredCheck();
    await run(true);
    expect(kind()).toBe("checking");
    await act(async () => {
      void hook().install(found.update);
      await Promise.resolve();
    });
    expect(kind()).toBe("installing");
    await settle(() => {
      pending.fail(new Error("offline"));
    });
    expect(kind()).toBe("installing");
  });
});
