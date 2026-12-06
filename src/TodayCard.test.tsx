// @vitest-environment happy-dom

// The "Today" card: the four numbers of the day, an empty day, a failed load and the way on to
// the full review.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DailyReview } from "./dailyReview";
import { createTranslator, I18nContext } from "./i18n";
import { TodayCard } from "./TodayCard";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");

const REVIEW: DailyReview = {
  start: 0,
  end: 1,
  activeMs: 3_600_000,
  runMs: 3_600_000,
  sessionCount: 3,
  turnCount: 12,
  commitCount: 1,
  projects: [
    {
      path: "/work/alpha",
      isRepo: true,
      activeMs: 3_600_000,
      runMs: 3_600_000,
      sessions: [],
      commits: [],
      files: [],
      fileCount: 4,
      uncommitted: [{ path: "/work/alpha", worktree: false, files: [], count: 2 }],
    },
  ],
  truncated: false,
};

let host: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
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
  document.body.replaceChildren();
});

async function show(answer: () => Promise<unknown>, onDetails: () => void = () => undefined) {
  await act(async () => {
    root?.render(
      <I18nContext.Provider value={t}>
        <TodayCard
          language="en"
          load={answer}
          onDetails={onDetails}
          onClose={() => undefined}
          now={() => new Date(2026, 11, 6, 20, 0)}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

function tiles(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const tile of document.querySelectorAll(".today-tile")) {
    result[tile.querySelector("dt")?.textContent ?? ""] =
      tile.querySelector("dd")?.textContent ?? "";
  }
  return result;
}

describe("TodayCard", () => {
  it("shows sessions, finished turns, changed files and cost of the day", async () => {
    await show(() => Promise.resolve(REVIEW));
    expect(tiles()).toEqual({
      [t("today.sessions")]: "3",
      [t("today.turns")]: "12",
      [t("today.files")]: "6",
      // No cost report yet: the card says so instead of showing a zero.
      [t("today.cost")]: t("today.costNone"),
    });
    expect(document.querySelector(".today-date")?.textContent).toContain("2026");
  });

  it("says that nothing happened instead of four zeros", async () => {
    await show(() => Promise.resolve({ ...REVIEW, sessionCount: 0, turnCount: 0, projects: [] }));
    expect(document.querySelector(".today-tile")).toBeNull();
    expect(document.body.textContent).toContain(t("today.empty"));
  });

  it("says so when the review cannot be read", async () => {
    await show(() => Promise.reject(new Error("no")));
    expect(document.querySelector("[role=alert]")?.textContent).toBe(t("today.failed"));
    await show(() => Promise.resolve({ nonsense: true }));
    expect(document.querySelector("[role=alert]")?.textContent).toBe(t("today.failed"));
  });

  it("leads on to the full review", async () => {
    let opened = 0;
    await show(
      () => Promise.resolve(REVIEW),
      () => {
        opened += 1;
      },
    );
    const details = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === t("today.details"),
    );
    await act(async () => {
      details?.click();
      await Promise.resolve();
    });
    expect(opened).toBe(1);
  });
});
