// @vitest-environment happy-dom

// The website check of the top bar: asked on mount and every five minutes while the window is
// visible, skipped while it is hidden and caught up once it shows again.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseWebsiteStatus, useWebsiteStatus, WEBSITE_CHECK_MS } from "./useWebsiteStatus";

const websiteStatus = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock("./api", () => ({ api: { websiteStatus } }));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLElement;
let root: Root | null = null;
let visibility: DocumentVisibilityState = "visible";

function Probe() {
  return <span>{useWebsiteStatus()}</span>;
}

function mount() {
  act(() => {
    root?.render(<Probe />);
  });
}

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function show(state: DocumentVisibilityState) {
  visibility = state;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  websiteStatus.mockReset();
  websiteStatus.mockResolvedValue("up");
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
  vi.useRealTimers();
});

describe("useWebsiteStatus", () => {
  it("is unknown until the first answer, then shows it", async () => {
    let answer: (value: unknown) => void = () => undefined;
    websiteStatus.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    mount();
    expect(host.textContent).toBe("unknown");
    expect(websiteStatus).toHaveBeenCalledOnce();
    await act(async () => {
      answer("down");
      await Promise.resolve();
    });
    expect(host.textContent).toBe("down");
  });

  it("asks again every five minutes while visible", async () => {
    mount();
    await wait(0);
    expect(host.textContent).toBe("up");
    expect(websiteStatus).toHaveBeenCalledTimes(1);
    websiteStatus.mockResolvedValue("down");
    await wait(WEBSITE_CHECK_MS - 1);
    expect(websiteStatus).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(websiteStatus).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe("down");
    await wait(WEBSITE_CHECK_MS);
    expect(websiteStatus).toHaveBeenCalledTimes(3);
  });

  it("skips the check while hidden and catches up once visible again", async () => {
    mount();
    await wait(0);
    show("hidden");
    await wait(3 * WEBSITE_CHECK_MS);
    expect(websiteStatus).toHaveBeenCalledTimes(1);
    show("visible");
    await wait(0);
    expect(websiteStatus).toHaveBeenCalledTimes(2);
    // The next round counts from this check.
    await wait(WEBSITE_CHECK_MS - 1);
    expect(websiteStatus).toHaveBeenCalledTimes(2);
    await wait(1);
    expect(websiteStatus).toHaveBeenCalledTimes(3);
  });

  it("does not ask when the window shows again before the check is due", async () => {
    mount();
    await wait(0);
    show("hidden");
    await wait(WEBSITE_CHECK_MS / 2);
    show("visible");
    await wait(0);
    expect(websiteStatus).toHaveBeenCalledTimes(1);
    await wait(WEBSITE_CHECK_MS / 2);
    expect(websiteStatus).toHaveBeenCalledTimes(2);
  });

  it("waits for a window that starts hidden", async () => {
    visibility = "hidden";
    mount();
    await wait(WEBSITE_CHECK_MS);
    expect(websiteStatus).not.toHaveBeenCalled();
    expect(host.textContent).toBe("unknown");
    show("visible");
    await wait(0);
    expect(websiteStatus).toHaveBeenCalledOnce();
    expect(host.textContent).toBe("up");
  });

  it("keeps the last state when the backend cannot be asked", async () => {
    mount();
    await wait(0);
    websiteStatus.mockRejectedValue(new Error("no backend"));
    await wait(WEBSITE_CHECK_MS);
    expect(host.textContent).toBe("up");
  });

  it("stops asking once unmounted", async () => {
    mount();
    await wait(0);
    act(() => {
      root?.unmount();
    });
    root = null;
    await wait(2 * WEBSITE_CHECK_MS);
    show("visible");
    expect(websiteStatus).toHaveBeenCalledOnce();
  });
});

describe("parseWebsiteStatus", () => {
  it("accepts only the two words the backend sends", () => {
    expect(parseWebsiteStatus("up")).toBe("up");
    expect(parseWebsiteStatus("down")).toBe("down");
    expect(parseWebsiteStatus("Up")).toBeNull();
    expect(parseWebsiteStatus(null)).toBeNull();
    expect(parseWebsiteStatus({ status: "up" })).toBeNull();
  });
});
