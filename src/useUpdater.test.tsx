// @vitest-environment happy-dom

// The update check: an automatic check runs silently and leaves a found update on offer, and a
// failed check only replaces the "checking" state, never an install already under way.

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  check: vi.fn<(options?: { target?: string }) => Promise<unknown>>(),
  relaunch: vi.fn(() => Promise.resolve()),
  updateSource: vi.fn<() => Promise<{ channel: string; target: string | null }>>(),
  blocked: vi.fn<() => Promise<boolean>>(),
  installPackageUpdate:
    vi.fn<(rid: number, onProgress: (percent: number | null) => void) => Promise<string>>(),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({ check: mocks.check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: mocks.relaunch }));
vi.mock("./api", () => ({
  api: {
    updateSource: mocks.updateSource,
    installPackageUpdate: mocks.installPackageUpdate,
    appUpdateBlocked: mocks.blocked,
  },
  errorText: (error: unknown) => String(error),
}));
vi.mock("./usageStats", () => ({ countFeatureNow: vi.fn(() => Promise.resolve()) }));

import { useUpdater, WAITING_AFTER_MS } from "./useUpdater";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const DEB = "linux-x86_64-deb-pkexec";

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

/** Lets the awaits before and after a mocked answer pass, without waiting for a pending one. */
async function flush() {
  for (let step = 0; step < 8; step += 1) await Promise.resolve();
}

async function run(manual: boolean) {
  await act(async () => {
    void hook().check(manual);
    await flush();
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
  mocks.relaunch.mockClear();
  mocks.updateSource.mockReset().mockResolvedValue({ channel: "plugin", target: null });
  mocks.installPackageUpdate.mockReset();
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

  /** Offers the update of an installed .deb or .rpm and starts installing it. */
  async function installPackage() {
    mocks.updateSource.mockResolvedValue({ channel: "package", target: DEB });
    // Without `download`: the plugin's own install must not be used for packages.
    mocks.check.mockResolvedValueOnce({ rid: 7, version: "2.0.0" });
    await run(true);
    const found = hook().state;
    if (found.kind !== "available") throw new Error("an update should be on offer");
    await act(async () => {
      await hook().install(found.update);
    });
  }

  it("installs a package through the backend and restarts", async () => {
    mocks.installPackageUpdate.mockImplementationOnce((rid, onProgress) => {
      expect(rid).toBe(7);
      onProgress(40);
      return Promise.resolve("installed");
    });
    await installPackage();
    expect(mocks.check).toHaveBeenCalledWith({ target: DEB });
    expect(hook().state).toMatchObject({ kind: "installing", percent: 40 });
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });

  it("keeps the update on offer when the password dialog is closed", async () => {
    mocks.installPackageUpdate.mockResolvedValueOnce("cancelled");
    await installPackage();
    expect(kind()).toBe("available");
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  it("points to the download page where Hangar cannot ask for the password", async () => {
    mocks.installPackageUpdate.mockResolvedValueOnce("manual");
    await installPackage();
    expect(hook().state).toEqual({ kind: "external", version: "2.0.0", how: "manual" });
  });

  it("keeps the update on offer when the password was not confirmed", async () => {
    mocks.installPackageUpdate.mockResolvedValueOnce("denied");
    await installPackage();
    const denied = hook().state;
    expect(denied).toMatchObject({ kind: "available", denied: true });
    if (denied.kind !== "available") throw new Error("the update should stay on offer");
    act(() => {
      hook().dismiss();
    });
    expect(hook().state).toEqual({ kind: "available", update: denied.update });
    // The next attempt uses the same update and starts without the notice.
    mocks.installPackageUpdate.mockResolvedValueOnce("cancelled");
    await act(async () => {
      await hook().install(denied.update);
    });
    expect(mocks.installPackageUpdate).toHaveBeenCalledTimes(2);
    expect(hook().state).toEqual({ kind: "available", update: denied.update });
  });

  it("tells that it waits when the package manager takes long, and goes on", async () => {
    vi.useFakeTimers();
    try {
      let finish: (outcome: string) => void = () => undefined;
      mocks.installPackageUpdate.mockImplementationOnce((_rid, onProgress) => {
        onProgress(100);
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
      mocks.updateSource.mockResolvedValue({ channel: "package", target: DEB });
      mocks.check.mockResolvedValueOnce({ rid: 7, version: "2.0.0" });
      await run(true);
      const found = hook().state;
      if (found.kind !== "available") throw new Error("an update should be on offer");
      await act(async () => {
        void hook().install(found.update);
        await flush();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(WAITING_AFTER_MS - 1);
      });
      expect(hook().state).not.toHaveProperty("waiting");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(hook().state).toMatchObject({ kind: "installing", waiting: true });
      await act(async () => {
        finish("cancelled");
        await flush();
      });
      expect(kind()).toBe("available");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never lets the plugin install where the channel is not its own", async () => {
    const update = { rid: 7, version: "2.0.0", download: vi.fn(), install: vi.fn() };
    mocks.check.mockResolvedValueOnce(update);
    await run(true);
    const found = hook().state;
    if (found.kind !== "available") throw new Error("an update should be on offer");
    // The program was replaced after the check, so the backend no longer knows its package.
    mocks.updateSource.mockReset().mockResolvedValue({ channel: "managed", target: DEB });
    await act(async () => {
      await hook().install(found.update);
    });
    expect(mocks.updateSource).toHaveBeenCalledOnce();
    expect(hook().state).toEqual({ kind: "external", version: "2.0.0", how: "managed" });
    expect(update.download).not.toHaveBeenCalled();
    expect(update.install).not.toHaveBeenCalled();
    expect(mocks.installPackageUpdate).not.toHaveBeenCalled();
  });

  it("lets the plugin pick the entry of an AppImage, Windows or macOS copy", async () => {
    const update = {
      version: "2.0.0",
      download: vi.fn(() => Promise.resolve()),
      install: vi.fn(() => Promise.resolve()),
    };
    mocks.check.mockResolvedValueOnce(update);
    await run(true);
    expect(mocks.check).toHaveBeenCalledWith(undefined);
    const found = hook().state;
    if (found.kind !== "available") throw new Error("an update should be on offer");
    await act(async () => {
      await hook().install(found.update);
    });
    expect(update.install).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });

  it("reports a refused package and does not restart", async () => {
    mocks.installPackageUpdate.mockRejectedValueOnce(new Error("no space"));
    await installPackage();
    expect(kind()).toBe("error");
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  it("offers nothing to install where a package manager updates Hangar", async () => {
    mocks.updateSource.mockResolvedValue({ channel: "managed", target: DEB });
    mocks.check.mockResolvedValue({ rid: 7, version: "2.0.0" });
    await run(false);
    expect(kind()).toBe("idle");
    await run(true);
    expect(hook().state).toEqual({ kind: "external", version: "2.0.0", how: "managed" });
  });
});
