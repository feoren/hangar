// @vitest-environment happy-dom

// The pull request offers (ADR 0032): only a session whose state changed is asked again, a burst
// of changes in one go after the pause, and every session once per refresh.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Worktree } from "./api";
import { OFFER_BATCH_MS, OFFER_REFRESH_MS, usePrOffers, type WorktreeSession } from "./useGithub";

const githubPrOffer = vi.hoisted(() => vi.fn<(worktree: Worktree) => Promise<unknown>>());
vi.mock("./api", () => ({ api: { githubPrOffer, githubStatus: vi.fn() } }));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

function session(id: number, state = "idle"): WorktreeSession {
  return {
    id,
    state,
    worktree: {
      path: `C:\\data\\worktrees\\repo-0123abcd\\s${String(id)}-1a2b3c`,
      branch: `hangar/s${String(id)}-1a2b3c`,
      repoRoot: "C:\\work\\repo",
    },
  };
}

let host: HTMLElement;
let root: Root | null = null;
/** Shows the ids of the offered sessions, so the test reads them from the page. */
function Probe({ sessions }: { sessions: readonly WorktreeSession[] }) {
  const offers = usePrOffers(sessions);
  return <span>{[...offers.keys()].join(",")}</span>;
}

function shown(): string {
  return host.textContent;
}

function render(sessions: readonly WorktreeSession[]) {
  act(() => {
    root?.render(<Probe sessions={sessions} />);
  });
}

/** The ids asked since the last call. */
function asked(): number[] {
  const ids = githubPrOffer.mock.calls.map(([worktree]) =>
    Number(/s(\d+)-/.exec(worktree.branch)?.[1]),
  );
  githubPrOffer.mockClear();
  return ids.sort((a, b) => a - b);
}

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  githubPrOffer.mockReset();
  githubPrOffer.mockImplementation((worktree) =>
    Promise.resolve({
      kind: "ready",
      branch: worktree.branch,
      base: "main",
      ahead: 1,
      repo: "o/r",
    }),
  );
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

describe("usePrOffers", () => {
  it("asks only the sessions that changed, a burst in one go after the pause", async () => {
    render([session(1), session(2), session(3)]);
    expect(asked()).toEqual([]);
    await wait(OFFER_BATCH_MS);
    expect(asked()).toEqual([1, 2, 3]);
    expect(shown()).toBe("1,2,3");

    // Another render with the same states asks nothing.
    render([session(1), session(2), session(3)]);
    await wait(OFFER_BATCH_MS);
    expect(asked()).toEqual([]);

    // Session 2 changes twice and session 3 once within the pause: one call each.
    render([session(1), session(2, "working"), session(3)]);
    await wait(OFFER_BATCH_MS / 2);
    render([session(1), session(2, "attention"), session(3, "working")]);
    expect(asked()).toEqual([]);
    await wait(OFFER_BATCH_MS);
    expect(asked()).toEqual([2, 3]);
  });

  it("asks every session once per refresh and drops a session that went away", async () => {
    render([session(1), session(2)]);
    await wait(OFFER_BATCH_MS);
    asked();
    await wait(OFFER_REFRESH_MS);
    expect(asked()).toEqual([1, 2]);

    githubPrOffer.mockImplementation(() => Promise.resolve({ kind: "nothingAhead", base: "main" }));
    render([session(1, "working"), session(2)]);
    await wait(OFFER_BATCH_MS);
    expect(asked()).toEqual([1]);
    expect(shown()).toBe("2");
    render([session(1, "working")]);
    expect(shown()).toBe("");
  });

  it("drops an older answer that arrives after the answer to a newer question", async () => {
    let late: (value: unknown) => void = () => undefined;
    githubPrOffer.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    );
    render([session(1)]);
    await wait(OFFER_BATCH_MS);
    expect(asked()).toEqual([1]);

    // The session changes; the newer question finds nothing to offer any more.
    githubPrOffer.mockImplementation(() => Promise.resolve({ kind: "nothingAhead", base: "main" }));
    render([session(1, "working")]);
    await wait(OFFER_BATCH_MS);
    expect(asked()).toEqual([1]);
    expect(shown()).toBe("");

    // The first question answers last, with an offer that is no longer true.
    await act(async () => {
      late({ kind: "ready", branch: "hangar/s1-1a2b3c", base: "main", ahead: 1, repo: "o/r" });
      await Promise.resolve();
    });
    expect(shown()).toBe("");
  });
});
