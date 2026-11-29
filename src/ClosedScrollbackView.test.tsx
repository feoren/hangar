// @vitest-environment happy-dom

// The read-only view of a closed session's text: the hit marked, "Reopen session" only where the
// session can be reopened, and a history that is gone said in words (ADR 0034).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClosedEntry, ClosedMeta } from "./closedScrollback";
import { ClosedScrollbackView } from "./ClosedScrollbackView";
import { createTranslator, I18nContext } from "./i18n";
import type { RecentSession } from "./recentlyOpened";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // happy-dom has no layout; the view scrolls the hit into view.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

const reopen: RecentSession = {
  profileId: "claude",
  cwd: "C:\\Projects\\My App",
  title: "Old agent",
  color: null,
  emoji: null,
  cliSessionId: null,
  closedAt: 5,
};

const meta: ClosedMeta = {
  key: "0f8fad5b-d9cb-469f-a165-70867728950e",
  title: "Old agent",
  cwd: "C:\\Projects\\My App",
  profileId: "claude",
  closedAt: Date.UTC(2026, 10, 27, 14, 5),
  reopen,
};

const hit = { key: meta.key, line: 1, column: 4, excerpt: "two needle", start: 4, length: 6 };

async function render(entry: ClosedEntry | null, onReopen?: (entry: RecentSession) => void) {
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <ClosedScrollbackView
          meta={entry?.meta ?? meta}
          hit={hit}
          language="en"
          load={() => Promise.resolve(entry)}
          onReopen={onReopen}
          onClose={() => undefined}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

describe("ClosedScrollbackView", () => {
  it("shows the whole text with the hit marked and reopens the session", async () => {
    const onReopen = vi.fn();
    await render({ meta, text: "one\ntwo needle\nthree\n" }, onReopen);
    expect(host.querySelector(".closed-scrollback-text")?.textContent).toBe(
      "one\ntwo needle\nthree\n",
    );
    expect(host.querySelector(".closed-scrollback-text mark")?.textContent).toBe("needle");
    expect(host.textContent).toContain(meta.cwd);
    const button = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === t("closedView.reopen"),
    );
    act(() => {
      button?.click();
    });
    expect(onReopen).toHaveBeenCalledWith(reopen);
  });

  it("offers no reopen for a session without one", async () => {
    await render({ meta: { ...meta, reopen: null }, text: "one\ntwo needle\n" }, vi.fn());
    expect(host.textContent).not.toContain(t("closedView.reopen"));
  });

  it("says so when the history is gone", async () => {
    await render(null);
    expect(host.textContent).toContain(t("closedView.gone"));
  });
});
