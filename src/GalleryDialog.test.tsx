// @vitest-environment happy-dom

// The community gallery window (ADR 0049): the list, an entry shown whole before it can be taken,
// the second confirmation for an entry that can run things, and the failure texts. The backend
// calls are stubbed.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";

const mocks = vi.hoisted(() => ({
  galleryList: vi.fn(),
  galleryEntry: vi.fn(),
  galleryTake: vi.fn(),
  galleryInstalled: vi.fn(),
  galleryReport: vi.fn(),
  galleryMine: vi.fn(),
}));

vi.mock("./api", () => ({ api: mocks }));

import { GalleryDialog } from "./GalleryDialog";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

const summary = {
  id: "abc123def456",
  kind: "subagent",
  name: "demo-agent",
  summary: "Reads code",
  tags: [],
  authorName: "Someone",
  language: "en",
  version: 1,
  downloads: 3,
  license: "MIT-0",
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
};

function detail(power: string[]) {
  return {
    ...summary,
    description: "",
    content: "---\nname: demo-agent\n---\nBe careful.\n",
    sha256: "c".repeat(64),
    review: {
      kind: "subagent",
      name: "demo-agent",
      tools: null,
      power,
      unknown: [],
      danger: [],
      risky: power.length > 0,
    },
  };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.galleryInstalled.mockResolvedValue([]);
  mocks.galleryList.mockResolvedValue({ entries: [summary], nextPage: null });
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

async function open() {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <GalleryDialog
          view="browse"
          kind={null}
          onClose={() => undefined}
          onSignIn={() => undefined}
        />
      </I18nContext.Provider>,
    );
  });
  await flush();
}

const button = (text: string) =>
  [...host.querySelectorAll("button")].find((element) => element.textContent.includes(text));

async function openEntry(power: string[]) {
  mocks.galleryEntry.mockResolvedValue(detail(power));
  await open();
  const row = host.querySelector<HTMLButtonElement>(".gallery-row");
  expect(row?.textContent).toContain("demo-agent");
  act(() => {
    row?.click();
  });
  await flush();
}

describe("GalleryDialog", () => {
  it("lists the entries the website sent", async () => {
    await open();
    expect(host.querySelectorAll(".gallery-row")).toHaveLength(1);
    expect(mocks.galleryList).toHaveBeenCalled();
  });

  it("says when the record of taken entries cannot be read, and still lists entries", async () => {
    mocks.galleryInstalled.mockRejectedValue({ kind: "recordDamaged", detail: "C:/x.json" });
    await open();
    expect(host.querySelector(".gallery-problem")?.textContent).toBe(
      t("gallery.err.recordDamaged", { path: "C:/x.json" }),
    );
    expect(host.querySelectorAll(".gallery-row")).toHaveLength(1);
  });

  it("says so when the list is empty", async () => {
    mocks.galleryList.mockResolvedValue({ entries: [], nextPage: null });
    await open();
    expect(host.textContent).toContain(t("gallery.empty"));
  });

  it("shows the whole content and takes it with the digest it showed", async () => {
    mocks.galleryTake.mockResolvedValue({
      id: summary.id,
      kind: "subagent",
      version: 1,
      name: "demo-agent",
    });
    await openEntry([]);
    expect(host.querySelector(".gallery-content")?.textContent).toContain("Be careful.");
    const take = button(t("gallery.take"));
    expect(take?.disabled).toBe(false);
    act(() => {
      take?.click();
    });
    await flush();
    expect(mocks.galleryTake).toHaveBeenCalledWith(summary.id, "c".repeat(64), false);
    expect(host.textContent).toContain("demo-agent");
    expect(host.querySelector(".gallery-done")).not.toBeNull();
  });

  it("an entry with power fields needs the second confirmation", async () => {
    await openEntry(["hooks"]);
    const take = button(t("gallery.take"));
    expect(take?.disabled).toBe(true);
    expect(host.querySelector(".gallery-warning")?.textContent).toContain("hooks");
    const confirm = host.querySelector<HTMLInputElement>(".gallery-confirm input");
    act(() => {
      confirm?.click();
    });
    expect(button(t("gallery.take"))?.disabled).toBe(false);
  });

  it("a refused take shows its own text, not the server's", async () => {
    mocks.galleryTake.mockRejectedValue({ kind: "exists", detail: "demo-agent" });
    await openEntry([]);
    act(() => {
      button(t("gallery.take"))?.click();
    });
    await flush();
    expect(host.querySelector(".gallery-problem")?.textContent).toBe(
      t("gallery.err.exists", { name: "demo-agent" }),
    );
  });

  it("going back from an entry keeps the search the person typed", async () => {
    {
      mocks.galleryEntry.mockResolvedValue(detail([]));
      await open();
      const input = host.querySelector<HTMLInputElement>(".gallery-search-input");
      act(() => {
        if (input === null) throw new Error("search field");
        const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
        descriptor?.set?.call(input, "review");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
      });
      act(() => {
        host.querySelector<HTMLButtonElement>(".gallery-row")?.click();
      });
      await flush();
      act(() => {
        button(t("gallery.back"))?.click();
      });
      expect(host.querySelector<HTMLInputElement>(".gallery-search-input")?.value).toBe("review");
    }
  });

  it("a risky profile shows the other argument lists and why it is risky", async () => {
    mocks.galleryEntry.mockResolvedValue({
      ...summary,
      kind: "profile",
      description: "",
      content: "[[profile]]",
      sha256: "d".repeat(64),
      review: {
        kind: "profile",
        id: "demo",
        command: "claude",
        args: ["--model", "a b"],
        secretEnv: [],
        resumeArgs: ["--continue"],
        sessionIdArgs: [],
        resumeIdArgs: [],
        danger: ["agentSwitch"],
        risky: true,
      },
    });
    await open();
    act(() => {
      host.querySelector<HTMLButtonElement>(".gallery-row")?.click();
    });
    await flush();
    expect(host.querySelector(".gallery-command code")?.textContent).toBe('claude --model "a b"');
    expect(host.textContent).toContain("--continue");
    expect(host.querySelector(".gallery-warning")).not.toBeNull();
    expect(button(t("gallery.take"))?.disabled).toBe(true);
  });
});
