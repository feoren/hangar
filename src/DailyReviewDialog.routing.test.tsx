// @vitest-environment happy-dom

// "Add to notes" of the daily review next to Hangar Note (ADR 0027): the notice says where the
// note went, and after an answer Hangar Note did not confirm, "Save in Hangar instead" writes it
// in Hangar exactly once.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DailyReviewDialog } from "./DailyReviewDialog";
import type { ReviewSaved } from "./hangarNoteRouting";
import { createTranslator, I18nContext } from "./i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
const HOUR = 3_600_000;
const DAY = new Date(2026, 10, 14).getTime();
const REVIEW = {
  start: DAY,
  end: DAY + 24 * HOUR,
  activeMs: HOUR,
  runMs: HOUR,
  sessionCount: 1,
  turnCount: 0,
  commitCount: 0,
  truncated: false,
  projects: [
    {
      path: "/work/hangar",
      isRepo: true,
      activeMs: HOUR,
      runMs: HOUR,
      sessions: [
        {
          key: "r-1",
          title: "Fix login",
          program: "Claude Code",
          cwd: "/work/hangar",
          worktree: false,
          first: DAY + 9 * HOUR,
          last: DAY + 10 * HOUR,
          activeMs: HOUR,
          runMs: HOUR,
          running: false,
        },
      ],
      commits: [],
      files: [],
      fileCount: 0,
      uncommitted: [],
    },
  ],
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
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

async function open(onToNotes: () => Promise<ReviewSaved>) {
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <DailyReviewDialog
          language="en"
          load={() => Promise.resolve(REVIEW)}
          onCopy={() => Promise.resolve()}
          onToNotes={onToNotes}
          onClose={() => undefined}
          now={() => new Date(2026, 10, 14, 18, 0)}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

function button(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find((item) => item.textContent === label);
}

async function click(label: string) {
  await act(async () => {
    button(label)?.click();
    await Promise.resolve();
  });
}

function notice(): string {
  return document.querySelector(".review-notice")?.textContent ?? "";
}

describe("DailyReviewDialog next to Hangar Note", () => {
  it("says the note is in Hangar Note when it took it", async () => {
    await open(() => Promise.resolve({ kind: "hangarNote" }));
    await click(t("review.toNotes"));
    expect(notice()).toBe(t("hangarNote.saved"));
    expect(button(t("hangarNote.saveHereInstead"))).toBeUndefined();
  });

  it("says it is in Hangar's notes when Hangar wrote it", async () => {
    await open(() => Promise.resolve({ kind: "here" }));
    await click(t("review.toNotes"));
    expect(notice()).toBe(t("review.saved"));
  });

  it("offers saving it in Hangar after an unconfirmed answer, and writes once", async () => {
    const saveHere = vi.fn(() => Promise.resolve());
    await open(() => Promise.resolve({ kind: "unconfirmed", saveHere }));
    await click(t("review.toNotes"));
    expect(saveHere).not.toHaveBeenCalled();
    expect(notice()).toBe(t("hangarNote.unconfirmed"));
    await click(t("hangarNote.saveHereInstead"));
    expect(saveHere).toHaveBeenCalledTimes(1);
    expect(notice()).toBe(t("review.saved"));
    expect(button(t("hangarNote.saveHereInstead"))).toBeUndefined();
  });
});
