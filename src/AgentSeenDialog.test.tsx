// @vitest-environment happy-dom

// "What did the agent see?": the dialog reads the list from the backend, shows warnings first,
// filters by the words typed and opens a file of the project through the caller.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentSeenDialog } from "./AgentSeenDialog";
import { createTranslator, I18nContext } from "./i18n";

const mocks = vi.hoisted(() => ({
  seen: vi.fn<(id: number) => Promise<unknown>>(),
}));

vi.mock("./api", () => ({
  api: { sessionSeen: mocks.seen },
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;
let onOpenFile: ReturnType<typeof vi.fn<(path: string) => void>>;
let onClose: ReturnType<typeof vi.fn<() => void>>;

function item(over: Record<string, unknown>) {
  return {
    kind: "file",
    access: "read",
    target: "src/a.rs",
    count: 1,
    last: 1_700_000_000,
    secretFile: false,
    outside: false,
    secrets: [],
    ...over,
  };
}

const REPORT = {
  located: true,
  partial: false,
  summary: { files: 3, commands: 1, pages: 1, searches: 0, warnings: 2 },
  items: [
    item({ target: ".env", secretFile: true }),
    item({ target: "/etc/hosts", outside: true }),
    item({ target: "src/a.rs", count: 3 }),
    item({ kind: "command", access: "run", target: "cargo test" }),
    item({ kind: "web", access: "fetch", target: "https://example.org/doc" }),
  ],
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  onOpenFile = vi.fn<(path: string) => void>();
  onClose = vi.fn<() => void>();
  mocks.seen.mockReset();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

async function render() {
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <AgentSeenDialog sessionId={7} title="Work" onOpenFile={onOpenFile} onClose={onClose} />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

const body = () => document.body.querySelector(".seen-dialog");
const headings = () =>
  [...document.body.querySelectorAll(".seen-group h3")].map((h) => h.textContent);
const targets = () => [...document.body.querySelectorAll(".seen-target")].map((e) => e.textContent);

describe("AgentSeenDialog", () => {
  it("shows the summary, warnings first, then the groups", async () => {
    mocks.seen.mockResolvedValue(REPORT);
    await render();
    expect(mocks.seen).toHaveBeenCalledWith(7);
    expect(document.getElementById("seen-title")?.textContent).toContain(t("seen.title"));
    expect(document.body.querySelector(".seen-summary")?.textContent).toBe(
      "Files: 3 · Commands: 1 · Web pages: 1 · Warnings: 2",
    );
    expect(headings()).toEqual(["Needs a look", "Files and folders", "Commands", "Web"]);
    expect(targets()).toEqual([
      ".env",
      "/etc/hosts",
      "src/a.rs",
      "cargo test",
      "https://example.org/doc",
    ]);
    const marks = [...document.body.querySelectorAll(".seen-marks")].map((e) => e.textContent);
    expect(marks).toEqual(["File usually holds secrets", "Outside the project folder"]);
    expect(body()?.textContent).toContain("\u00d73");
    expect(body()?.textContent).toContain(t("seen.privacy"));
  });

  it("opens a file of the project, but not one outside or a command", async () => {
    mocks.seen.mockResolvedValue(REPORT);
    await render();
    const buttons = [...document.body.querySelectorAll<HTMLButtonElement>(".seen-open")];
    // .env (read, inside) and src/a.rs; /etc/hosts and the command are no buttons.
    expect(buttons.map((b) => b.querySelector(".seen-target")?.textContent)).toEqual([
      ".env",
      "src/a.rs",
    ]);
    await act(async () => {
      buttons[1]?.click();
      await Promise.resolve();
    });
    expect(onOpenFile).toHaveBeenCalledWith("src/a.rs");
  });

  it("filters by the words typed", async () => {
    mocks.seen.mockResolvedValue(REPORT);
    await render();
    const input = document.body.querySelector<HTMLInputElement>('input[type="search"]');
    if (!input) throw new Error("no search field");
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "cargo", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    expect(targets()).toEqual(["cargo test"]);
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "zzz", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    expect(targets()).toEqual([]);
    expect(body()?.textContent).toContain(t("seen.noMatch"));
  });

  it("says so when the log is not there yet or nothing was seen", async () => {
    mocks.seen.mockResolvedValue({ ...REPORT, located: false, items: [] });
    await render();
    expect(body()?.textContent).toContain(t("seen.notFound"));
    expect(document.body.querySelector('input[type="search"]')).toBeNull();
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    mocks.seen.mockResolvedValue({ ...REPORT, items: [] });
    await render();
    expect(body()?.textContent).toContain(t("seen.empty"));
  });

  it("plans the next read only after the last one ended", async () => {
    vi.useFakeTimers();
    try {
      let finish: (value: unknown) => void = () => undefined;
      mocks.seen.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await render();
      expect(mocks.seen).toHaveBeenCalledTimes(1);
      // The read is still open: no second one, however long it takes.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(mocks.seen).toHaveBeenCalledTimes(1);
      await act(async () => {
        finish(REPORT);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mocks.seen).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.seen).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names a failed read and a partial list", async () => {
    mocks.seen.mockRejectedValue("The conversation cannot be read");
    await render();
    expect(body()?.textContent).toContain("The conversation cannot be read");
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    mocks.seen.mockResolvedValue({ ...REPORT, partial: true });
    await render();
    expect(body()?.textContent).toContain(t("seen.partial"));
  });
});
