// @vitest-environment happy-dom

// The search across sessions lists the kept text of closed sessions after the open ones, as a
// group "Closed" with each session's name, folder and date (ADR 0034).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClosedSearch } from "./closedScrollback";
import { createTranslator, I18nContext } from "./i18n";
import type { RowSource } from "./sessionSearch";
import { SessionSearchDialog, type ClosedSource } from "./SessionSearchDialog";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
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

const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";
const CLOSED_AT = Date.UTC(2026, 10, 27, 14, 5);

const answer: ClosedSearch = {
  hits: [{ key: KEY, line: 7, column: 6, excerpt: "found needle here", start: 6, length: 6 }],
  entries: [
    {
      key: KEY,
      title: "Old agent",
      cwd: "C:\\Projects\\My App",
      profileId: "claude",
      closedAt: CLOSED_AT,
      reopen: null,
    },
  ],
  truncated: false,
  cancelled: false,
};

function source(lines: readonly string[]): RowSource {
  return { length: lines.length, row: (index) => ({ text: lines[index] ?? "", wrapped: false }) };
}

async function render(closed: ClosedSource, onReveal = vi.fn()) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <SessionSearchDialog
          sessions={[{ id: 1, title: "Open shell" }]}
          targets={() => [{ sessionId: 1, source: source(["a needle in an open session"]) }]}
          seed="needle"
          badge={() => null}
          onClose={() => undefined}
          onReveal={onReveal}
          closed={closed}
        />
      </I18nContext.Provider>,
    );
  });
  // The typing pause, then the searches.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
}

describe("SessionSearchDialog with closed sessions", () => {
  it("lists closed hits after the open ones under 'Closed' with name, folder and date", async () => {
    const search = vi.fn(() => Promise.resolve(answer));
    await render({ search, onOpen: vi.fn(), language: "en" });
    expect(search).toHaveBeenCalledWith("needle");
    const text = host.textContent;
    expect(text).toContain("Open shell");
    expect(text).toContain(t("searchAll.closed"));
    expect(text).toContain("Old agent");
    expect(text).toContain("My App");
    expect(host.querySelector(".search-closed-meta")?.getAttribute("title")).toBe(
      "C:\\Projects\\My App",
    );
    // The open session comes first, the closed group after it.
    expect(text.indexOf("Open shell")).toBeLessThan(text.indexOf(t("searchAll.closed")));
    const options = host.querySelectorAll('[role="option"]');
    expect(options).toHaveLength(2);
    expect(options[1]?.querySelector("mark")?.textContent).toBe("needle");
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      t("searchAll.count", { count: 2 }),
    );
  });

  it("opens the read-only view for a chosen closed hit", async () => {
    const onOpen = vi.fn();
    const onReveal = vi.fn();
    await render({ search: () => Promise.resolve(answer), onOpen, language: "en" }, onReveal);
    const options = host.querySelectorAll<HTMLElement>('[role="option"]');
    act(() => {
      options[1]?.click();
    });
    expect(onOpen).toHaveBeenCalledWith(answer.hits[0], answer.entries[0]);
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("shows no closed group when nothing closed matches or the backend fails", async () => {
    await render({
      search: () => Promise.reject(new Error("gone")),
      onOpen: vi.fn(),
      language: "en",
    });
    expect(host.textContent).not.toContain(t("searchAll.closed"));
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(1);
  });
});
