// @vitest-environment happy-dom

// The work states in "Recently opened": nothing while empty, name (the person's or the folders'),
// session count, age and link mark per row, program icons (one badge or a mosaic), a click opens,
// the pencil renames, the x removes; the rename dialog hands the typed name back.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { BadgeLook } from "./programPrefs";
import { RenameWorkStateDialog, stateProgramIds, WorkStateList } from "./WorkStateList";
import type { StateSession, WorkState } from "./workStates";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const NOW = new Date(2026, 10, 9, 12, 0).getTime();
const letters: BadgeLook = { kind: "letters", text: "CC", color: "#4a8fe7" };

function session(profileId: string, cwd: string): StateSession {
  return { profileId, cwd, title: "t", color: null, emoji: null, cliSessionId: null };
}

const mixed: WorkState = {
  id: "state-1",
  origin: "auto",
  savedAt: NOW - 5 * 60_000,
  sessions: [
    session("claude", "C:/work/app"),
    session("codex", "C:/work/web"),
    session("claude", "C:/work/api"),
  ],
  link: true,
};

const single: WorkState = {
  id: "state-2",
  name: "Release",
  origin: "manual",
  savedAt: NOW - 3_600_000,
  sessions: [session("claude", "C:/a"), session("claude", "C:/b")],
};

describe("WorkStateList", () => {
  let host: HTMLDivElement;
  let root: Root;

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

  function render(entries: readonly WorkState[]) {
    const handlers = { onOpen: vi.fn(), onRename: vi.fn(), onRemove: vi.fn() };
    act(() => {
      root.render(
        <I18nContext.Provider value={createTranslator("de")}>
          <WorkStateList
            entries={entries}
            badgeFor={() => letters}
            programName={(id) => id}
            language="de"
            now={NOW}
            {...handlers}
          />
        </I18nContext.Provider>,
      );
    });
    return handlers;
  }

  it("shows nothing while empty", () => {
    render([]);
    expect(host.innerHTML).toBe("");
  });

  it("names the entry, counts its sessions, shows the age, the link mark and the programs", () => {
    render([mixed, single]);
    const rows = host.querySelectorAll("li");
    expect(rows[0]?.querySelector(".recent-folder")?.textContent).toBe("app + web + 1");
    expect(rows[0]?.querySelector(".recent-name")?.textContent).toBe("3 Sessions");
    expect(rows[0]?.querySelector(".recent-age")?.textContent).toBe(" · vor 5 Min.");
    expect(rows[0]?.querySelector('[aria-label="Verbunden"]')).not.toBeNull();
    expect(rows[0]?.querySelectorAll(".work-state-mosaic .badge")).toHaveLength(2);
    expect(rows[1]?.querySelector(".recent-folder")?.textContent).toBe("Release");
    expect(rows[1]?.querySelector('[aria-label="Verbunden"]')).toBeNull();
    // One program: its badge alone, no mosaic.
    expect(rows[1]?.querySelector(".work-state-mosaic")).toBeNull();
    expect(rows[1]?.querySelectorAll(".badge")).toHaveLength(1);
    expect(rows[0]?.querySelector("button.recent-open")?.getAttribute("title")).toContain(
      "codex: t (web)",
    );
  });

  it("opens on a click, renames with the pencil and removes with the x", () => {
    const { onOpen, onRename, onRemove } = render([single]);
    act(() => {
      host.querySelector<HTMLButtonElement>("button.recent-open")?.click();
    });
    expect(onOpen).toHaveBeenCalledWith(single);
    act(() => {
      host.querySelector<HTMLButtonElement>("button.work-state-rename")?.click();
    });
    expect(onRename).toHaveBeenCalledWith(single);
    const buttons = host.querySelectorAll<HTMLButtonElement>("button.recent-remove");
    act(() => {
      buttons[1]?.click();
    });
    expect(onRemove).toHaveBeenCalledWith(single);
  });
});

describe("stateProgramIds", () => {
  it("lists each program once, in tab order", () => {
    expect(stateProgramIds(mixed)).toEqual(["claude", "codex"]);
  });
});

describe("RenameWorkStateDialog", () => {
  it("starts with the shown name and hands the typed one back", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onRename = vi.fn();
    act(() => {
      root.render(
        <I18nContext.Provider value={createTranslator("de")}>
          <RenameWorkStateDialog state={single} onRename={onRename} onClose={() => undefined} />
        </I18nContext.Provider>,
      );
    });
    const input = document.querySelector<HTMLInputElement>("input.text-input");
    expect(input?.value).toBe("Release");
    const form = document.querySelector("form");
    act(() => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onRename).toHaveBeenCalledWith("Release");
    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it("keeps a name from the folders when it is confirmed unchanged", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onRename = vi.fn();
    act(() => {
      root.render(
        <I18nContext.Provider value={createTranslator("de")}>
          <RenameWorkStateDialog state={mixed} onRename={onRename} onClose={() => undefined} />
        </I18nContext.Provider>,
      );
    });
    act(() => {
      document
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onRename).toHaveBeenCalledWith("");
    act(() => {
      root.unmount();
    });
    host.remove();
  });
});
