// @vitest-environment happy-dom

// The notes panel next to Hangar Note (ADR 0025): a save the backend refuses (the other app holds
// the notes) keeps the text in the editor, and a signal that the notes changed outside Hangar does
// not read over it; the save is tried again on its own.

import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { EMPTY_VERSION } from "./noteSaves";
import {
  flushNotes,
  NotesPanel,
  noteSaves,
  type NotesHandle,
  type NotesRequest,
} from "./NotesPanel";

const backend = vi.hoisted(() => ({
  readNote: vi.fn<(folder: unknown, id: string) => Promise<unknown>>(),
  writeNote:
    vi.fn<(folder: unknown, id: string, content: string, expected?: unknown) => Promise<unknown>>(),
  listNotes: vi.fn<(folder: unknown) => Promise<unknown>>(),
  createNote: vi.fn<(folder: unknown, title: string) => Promise<unknown>>(),
  renameNote:
    vi.fn<(folder: unknown, id: string, title: string, expected?: unknown) => Promise<unknown>>(),
  noteSaveGivenUp: vi.fn<(reason: string) => Promise<unknown>>(),
  exportNote: vi.fn<(folder: unknown, id: string) => Promise<unknown>>(),
  moveNote: vi.fn<(from: unknown, id: string, to: unknown) => Promise<unknown>>(),
  hangarNoteStatus: vi.fn<() => Promise<unknown>>(),
  hangarNoteOpen: vi.fn<(folder: unknown, id: string | null) => Promise<unknown>>(),
}));

/** What the stand-in editor was last loaded with, and how to type into it. */
interface StandInEditor {
  loaded: string[];
  type: (text: string) => void;
}
const editor = vi.hoisted((): StandInEditor => ({
  loaded: [],
  type: () => undefined,
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  const api = new Proxy(actual.api, {
    get: (target, name): unknown => {
      if (name in backend) return Reflect.get(backend, name);
      // Every other call answers nothing, as a backend without data would.
      return typeof Reflect.get(target, name) === "function"
        ? () => Promise.resolve(null)
        : Reflect.get(target, name);
    },
  });
  return { ...actual, api };
});

vi.mock("./NoteEditor", async () => {
  const { useEffect } = await import("react");
  return {
    NoteEditor: (props: {
      loadKey: string;
      text: string;
      onChange: (text: string) => void;
      onLoaded: (key: string) => void;
    }) => {
      useEffect(() => {
        editor.loaded.push(props.text);
        editor.type = props.onChange;
        props.onLoaded(props.loadKey);
        // Only a new load counts, as in the real editor.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [props.loadKey]);
      return null;
    },
  };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
const general = { path: null };
const id = "00000000-0000-4000-8000-000000000001";
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  editor.loaded = [];
  noteSaves.clear();
  backend.listNotes.mockResolvedValue([{ id, title: "Plan", updatedAt: 1, order: 0 }]);
  backend.readNote.mockResolvedValue({ content: "on disk", version: "a".repeat(64) });
  backend.noteSaveGivenUp.mockResolvedValue(null);
  backend.hangarNoteStatus.mockResolvedValue(false);
  backend.hangarNoteOpen.mockResolvedValue(null);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function panel(
  refreshToken: number,
  request: NotesRequest,
  onNoteOpen: (open: boolean) => void = () => undefined,
  onChanged: (folder: unknown) => void = () => undefined,
) {
  return (
    <I18nContext.Provider value={t}>
      <NotesPanel
        language="en"
        sessionFolder={null}
        folders={[{ folderKey: "general", path: null, noteCount: 1, updatedAt: 1 }]}
        sessions={[]}
        activeSessionId={null}
        request={request}
        refreshToken={refreshToken}
        projectNames={new Map()}
        teamRevision={0}
        handle={createRef<NotesHandle>()}
        onSend={() => undefined}
        onChanged={onChanged}
        onEscape={() => undefined}
        onNoteOpen={onNoteOpen}
      />
    </I18nContext.Provider>
  );
}

/** Lets timers and the promises after them run. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("NotesPanel next to Hangar Note", () => {
  it("keeps text a refused save left unsaved when the notes change outside", async () => {
    vi.useFakeTimers();
    const request: NotesRequest = { token: 1_000_000, kind: "openNote", folder: general, id };
    act(() => {
      root.render(panel(0, request));
    });
    await advance(50);
    expect(editor.loaded.at(-1)).toBe("on disk");

    // The other app holds the notes: the save is refused.
    backend.writeNote.mockRejectedValue("[notes_busy] The notes are busy in another program");
    act(() => {
      editor.type("typed, not saved");
    });
    await advance(600);
    expect(backend.writeNote).toHaveBeenCalledTimes(1);
    expect(backend.writeNote.mock.calls[0]?.[2]).toBe("typed, not saved");

    // Hangar Note changed the file; the watcher's signal arrives.
    backend.readNote.mockResolvedValue({ content: "theirs", version: "b".repeat(64) });
    act(() => {
      root.render(panel(1, request));
    });
    await advance(50);
    window.dispatchEvent(new Event("focus"));
    await advance(50);
    expect(editor.loaded).not.toContain("theirs");

    // The save is tried again on its own with the same text and the version it read.
    backend.writeNote.mockResolvedValue({ kind: "changed", version: "b".repeat(64) });
    await advance(600);
    expect(backend.writeNote).toHaveBeenCalledTimes(2);
    expect(backend.writeNote.mock.calls[1]?.[2]).toBe("typed, not saved");
    expect(backend.writeNote.mock.calls[1]?.[3]).toBe("a".repeat(64));
    // The change elsewhere is a question now, never a silent replacement.
    expect(host.textContent).toContain(t("notes.changedElsewhere"));
    expect(editor.loaded).not.toContain("theirs");
  });
  it("still saves a refused save when Hangar quits meanwhile", async () => {
    vi.useFakeTimers();
    const request: NotesRequest = { token: 2_000_000, kind: "openNote", folder: general, id };
    act(() => {
      root.render(panel(0, request));
    });
    await advance(50);
    backend.writeNote
      .mockRejectedValueOnce("[notes_busy] The notes are busy in another program")
      .mockResolvedValue({ kind: "saved", version: "c".repeat(64) });
    act(() => {
      editor.type("typed before quitting");
    });
    // Quitting saves at once; the refused save is tried again before quitting goes on, not
    // left to a retry timer of a panel that is about to go away.
    let done = false;
    void flushNotes().then(() => {
      done = true;
    });
    await advance(50);
    expect(backend.writeNote).toHaveBeenCalledTimes(2);
    expect(backend.writeNote.mock.calls[1]?.[2]).toBe("typed before quitting");
    expect(backend.writeNote.mock.calls[1]?.[3]).toBe("a".repeat(64));
    // Quitting ends at the latest after its wait for saves tried again.
    await advance(5000);
    expect(done).toBe(true);
  });

  it("saves a refused note on its own when the person goes on to type in another", async () => {
    vi.useFakeTimers();
    const other = "00000000-0000-4000-8000-000000000002";
    backend.listNotes.mockResolvedValue([
      { id, title: "Plan", updatedAt: 1, order: 0 },
      { id: other, title: "Other", updatedAt: 2, order: 1 },
    ]);
    backend.readNote.mockImplementation((_folder, note) =>
      Promise.resolve(
        note === id
          ? { content: "A on disk", version: "a".repeat(64) }
          : { content: "B on disk", version: "b".repeat(64) },
      ),
    );
    const busyAnswer = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValue("[notes_busy] The notes are busy in another program");
    let refusedA = 0;
    backend.writeNote.mockImplementation((_folder, note) => {
      if (note === id && refusedA < 3) {
        refusedA += 1;
        // The backend rejects with its message text, not an Error.
        return busyAnswer();
      }
      return Promise.resolve({ kind: "saved", version: "d".repeat(64) });
    });
    act(() => {
      root.render(panel(0, { token: 3_000_000, kind: "openNote", folder: general, id }));
    });
    await advance(50);
    act(() => {
      editor.type("A typed");
    });
    await advance(600);
    // The person opens note B; leaving A fails to save once more.
    act(() => {
      root.render(panel(0, { token: 3_000_001, kind: "openNote", folder: general, id: other }));
    });
    await advance(50);
    expect(editor.loaded.at(-1)).toBe("B on disk");
    act(() => {
      editor.type("B typed");
    });
    await advance(600);
    // A keeps trying on its own along the ladder (0.5, 1, 2 s after its failures).
    await advance(4000);
    const writes = backend.writeNote.mock.calls;
    const toB = writes.filter((call) => call[1] === other);
    expect(toB.at(-1)?.[2]).toBe("B typed");
    // A's text was not replaced by B's input: it reached its note, at the version A was read at.
    const toA = writes.filter((call) => call[1] === id);
    expect(toA.length).toBeGreaterThan(3);
    expect(toA.at(-1)?.[2]).toBe("A typed");
    expect(toA.at(-1)?.[3]).toBe("a".repeat(64));
  });

  it("writes into the note it already made when keeping a version deleted elsewhere", async () => {
    vi.useFakeTimers();
    const made = "00000000-0000-4000-8000-000000000003";
    act(() => {
      root.render(panel(0, { token: 4_000_000, kind: "openNote", folder: general, id }));
    });
    await advance(50);
    backend.writeNote.mockResolvedValueOnce({ kind: "changed", version: null });
    act(() => {
      editor.type("mine");
    });
    await advance(600);
    expect(host.textContent).toContain(t("notes.deletedElsewhere"));
    backend.createNote.mockResolvedValue(made);
    backend.writeNote.mockRejectedValueOnce("[notes_busy] busy");
    const keep = () =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === t("notes.keepMine"));
    act(() => {
      keep()?.click();
    });
    await advance(50);
    // The write failed; the question is back, the new note is remembered.
    expect(keep()).toBeDefined();
    backend.writeNote.mockResolvedValue({ kind: "saved", version: "e".repeat(64) });
    act(() => {
      keep()?.click();
    });
    await advance(50);
    expect(backend.createNote).toHaveBeenCalledTimes(1);
    expect(backend.writeNote.mock.calls.at(-1)?.slice(1, 3)).toEqual([made, "mine"]);
  });

  it("reopens a note with its text still on its way, so typing keeps it (N7)", async () => {
    vi.useFakeTimers();
    const other = "00000000-0000-4000-8000-000000000002";
    backend.listNotes.mockResolvedValue([
      { id, title: "Plan", updatedAt: 1, order: 0 },
      { id: other, title: "Other", updatedAt: 2, order: 1 },
    ]);
    backend.readNote.mockImplementation((_folder, note) =>
      Promise.resolve(
        note === id
          ? { content: "A on disk", version: "a".repeat(64) }
          : { content: "B on disk", version: "b".repeat(64) },
      ),
    );
    let firstToA = true;
    backend.writeNote.mockImplementation((_folder, note) => {
      if (note === id && firstToA) {
        firstToA = false;
        // The other app holds the notes for a while: this write takes three seconds.
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve({ kind: "saved", version: "1".repeat(64) });
          }, 3000);
        });
      }
      return Promise.resolve({ kind: "saved", version: "2".repeat(64) });
    });
    act(() => {
      root.render(panel(0, { token: 5_000_000, kind: "openNote", folder: general, id }));
    });
    await advance(50);
    act(() => {
      editor.type("A typed");
    });
    await advance(600);
    act(() => {
      root.render(panel(0, { token: 5_000_001, kind: "openNote", folder: general, id: other }));
    });
    await advance(1600);
    expect(editor.loaded.at(-1)).toBe("B on disk");
    // Back to A while its write is still on its way: the disk still has the older text.
    act(() => {
      root.render(panel(0, { token: 5_000_002, kind: "openNote", folder: general, id }));
    });
    await advance(50);
    expect(editor.loaded.at(-1)).toBe("A typed");
    await advance(2000);
    act(() => {
      editor.type("A typed, more");
    });
    await advance(600);
    const toA = backend.writeNote.mock.calls.filter((call) => call[1] === id);
    expect(toA.at(-1)?.slice(2, 4)).toEqual(["A typed, more", "1".repeat(64)]);
  });

  it("does not export a note whose text is not saved yet (N8)", async () => {
    vi.useFakeTimers();
    act(() => {
      root.render(panel(0, { token: 6_000_000, kind: "openNote", folder: general, id }));
    });
    await advance(50);
    backend.writeNote.mockRejectedValue("[notes_busy] The notes are busy in another program");
    act(() => {
      editor.type("typed, not saved");
    });
    await advance(600);
    const more = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === t("notes.more"),
    );
    act(() => {
      more?.click();
    });
    const exportItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === t("notes.export"),
    );
    expect(exportItem).toBeDefined();
    act(() => {
      exportItem?.click();
    });
    await advance(50);
    expect(backend.exportNote).not.toHaveBeenCalled();
    expect(host.textContent).toContain(t("notes.stillSaving"));
  });

  it("does not move a note whose text is not saved yet", async () => {
    vi.useFakeTimers();
    const shared = { path: "C:\\work", shared: true };
    act(() => {
      root.render(panel(0, { token: 7_000_000, kind: "openNote", folder: shared, id }));
    });
    await advance(50);
    backend.writeNote.mockRejectedValue("[notes_busy] The notes are busy in another program");
    act(() => {
      editor.type("typed, not saved");
    });
    await advance(600);
    const more = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === t("notes.more"),
    );
    act(() => {
      more?.click();
    });
    const moveItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === t("sharedNotes.moveToLocal"),
    );
    expect(moveItem).toBeDefined();
    act(() => {
      moveItem?.click();
    });
    await advance(50);
    expect(backend.moveNote).not.toHaveBeenCalled();
    expect(host.textContent).toContain(t("notes.stillSaving"));
  });

  it("writes a note it just made only while it is still empty (security review N2)", async () => {
    vi.useFakeTimers();
    const made = "00000000-0000-4000-8000-000000000004";
    backend.listNotes.mockResolvedValue([]);
    backend.createNote.mockResolvedValue(made);
    // Hangar Note wrote into the new note between making it and the first write.
    backend.writeNote.mockResolvedValue({ kind: "changed", version: "c".repeat(64) });
    act(() => {
      root.render(
        panel(0, { token: 8_000_000, kind: "capture", text: "marker-output", source: "Shell" }),
      );
    });
    await advance(600);
    expect(backend.createNote).toHaveBeenCalledTimes(1);
    const writes = backend.writeNote.mock.calls.filter((call) => call[1] === made);
    expect(writes.length).toBeGreaterThan(0);
    // Never unchecked: the first write expects the empty note, so the other text stays.
    expect(writes.map((call) => call[3])).toEqual(writes.map(() => EMPTY_VERSION));
    expect(noteSaves.held({ folder: general, id: made })).toBe(true);
  });
});

describe("NotesPanel next to an installed Hangar Note (ADR 0026)", () => {
  /** The note menu's entries after opening the note `id` in the General area and typing. */
  async function noteMenu(token: number, typed: string | null): Promise<HTMLElement[]> {
    act(() => {
      root.render(panel(0, { token, kind: "openNote", folder: general, id }));
    });
    await advance(50);
    if (typed !== null) {
      act(() => {
        editor.type(typed);
      });
    }
    const more = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === t("notes.more"),
    );
    act(() => {
      more?.click();
    });
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  }

  it("opens the current note in Hangar Note once its text is saved", async () => {
    vi.useFakeTimers();
    backend.hangarNoteStatus.mockResolvedValue(true);
    backend.hangarNoteOpen.mockResolvedValue(null);
    backend.writeNote.mockResolvedValue({ kind: "saved", version: "b".repeat(64) });
    const items = await noteMenu(9_000_000, "typed just now");
    const open = items.find((item) => item.textContent === t("hangarNote.open"));
    expect(open).toBeDefined();
    act(() => {
      open?.click();
    });
    await advance(50);
    expect(backend.hangarNoteOpen).toHaveBeenCalledWith(general, id);
    const written = backend.writeNote.mock.calls.findIndex((call) => call[2] === "typed just now");
    expect(written).toBeGreaterThanOrEqual(0);
    const writtenAt = backend.writeNote.mock.invocationCallOrder[written] ?? Infinity;
    expect(writtenAt).toBeLessThan(backend.hangarNoteOpen.mock.invocationCallOrder[0] ?? 0);
  });

  it("does not open a note in Hangar Note whose text is not saved yet", async () => {
    vi.useFakeTimers();
    backend.hangarNoteStatus.mockResolvedValue(true);
    backend.writeNote.mockRejectedValue("[notes_busy] The notes are busy in another program");
    const items = await noteMenu(9_200_000, "typed, not saved");
    await advance(600);
    const open = items.find((item) => item.textContent === t("hangarNote.open"));
    expect(open).toBeDefined();
    act(() => {
      open?.click();
    });
    await advance(50);
    expect(backend.hangarNoteOpen).not.toHaveBeenCalled();
    expect(host.textContent).toContain(t("notes.stillSaving"));
  });

  it("opens the shown folder in Hangar Note from the list's menu", async () => {
    vi.useFakeTimers();
    backend.hangarNoteStatus.mockResolvedValue(true);
    act(() => {
      root.render(panel(9_300_000, { token: 9_300_000, kind: "openNote", folder: general, id }));
    });
    await advance(50);
    const back = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === t("notes.backToList"),
    );
    act(() => {
      back?.click();
    });
    await advance(50);
    const more = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === t("notes.more"),
    );
    act(() => {
      more?.click();
    });
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.some((item) => item.textContent === t("notes.openFolder"))).toBe(true);
    const open = items.find((item) => item.textContent === t("hangarNote.open"));
    expect(open).toBeDefined();
    act(() => {
      open?.click();
    });
    await advance(50);
    expect(backend.hangarNoteOpen).toHaveBeenCalledWith(general, null);
  });

  it("offers nothing of Hangar Note while it is not installed", async () => {
    vi.useFakeTimers();
    backend.hangarNoteStatus.mockResolvedValue(false);
    const items = await noteMenu(9_100_000, null);
    expect(items.length).toBeGreaterThan(0);
    expect(items.some((item) => item.textContent === t("hangarNote.open"))).toBe(false);
  });
});

// A shared project note keeps its title in its file (ADR 0036): a rename saves the text first,
// expects the version that left, and refuses when the file was written elsewhere meanwhile.
describe("NotesPanel renaming a shared note", () => {
  const shared = { path: "C:/work/shared project", shared: true };
  const written = "b".repeat(64);
  const renamed = "c".repeat(64);

  /** Opens the shared note `title`, types `text` and lets its save answer `written`. */
  async function openTyped(token: number, title: string, text: string, onChanged = vi.fn()) {
    vi.useFakeTimers();
    backend.listNotes.mockResolvedValue([{ id, title, updatedAt: 1, order: 0 }]);
    backend.writeNote.mockResolvedValue({ kind: "saved", version: written });
    act(() => {
      root.render(panel(0, { token, kind: "openNote", folder: shared, id }, undefined, onChanged));
    });
    await advance(50);
    expect(editor.loaded.at(-1)).toBe("on disk");
    act(() => {
      editor.type(text);
    });
    return onChanged;
  }

  const titleButton = () => host.querySelector<HTMLButtonElement>("button.note-title");

  /** Types `value` as the new title and confirms it with Enter. */
  async function renameTo(value: string) {
    act(() => {
      titleButton()?.click();
    });
    const input = host.querySelector<HTMLInputElement>("input.note-rename");
    expect(input).not.toBeNull();
    if (input === null) return;
    input.value = value;
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await advance(50);
  }

  it("saves the text first, renames with its version and writes on from the new one", async () => {
    await openTyped(15_000_000, "Plan", "typed before renaming");
    backend.renameNote.mockResolvedValue({ kind: "renamed", version: renamed });
    // Renamed before the save timer runs: the rename itself sends the text.
    await renameTo("Roadmap");

    expect(backend.writeNote).toHaveBeenCalledTimes(1);
    expect(backend.writeNote.mock.calls[0]?.[2]).toBe("typed before renaming");
    expect(backend.renameNote).toHaveBeenCalledTimes(1);
    expect(backend.renameNote.mock.calls[0]).toEqual([shared, id, "Roadmap", written]);
    const [saved] = backend.writeNote.mock.invocationCallOrder;
    const [rename] = backend.renameNote.mock.invocationCallOrder;
    expect(saved).toBeLessThan(rename ?? 0);
    expect(titleButton()?.textContent).toBe("Roadmap");
    expect(noteSaves.version({ folder: shared, id })).toBe(renamed);

    // The next save expects the version the rename left, not the one before it.
    act(() => {
      editor.type("typed after renaming");
    });
    await advance(600);
    expect(backend.writeNote).toHaveBeenCalledTimes(2);
    expect(backend.writeNote.mock.calls[1]?.slice(2, 4)).toEqual(["typed after renaming", renamed]);
  });

  it("keeps the title and says why when the note changed elsewhere meanwhile", async () => {
    const onChanged = await openTyped(15_100_000, "Plan", "typed before renaming");
    backend.renameNote.mockResolvedValue({ kind: "changed" });
    await renameTo("Roadmap");

    expect(backend.renameNote.mock.calls[0]).toEqual([shared, id, "Roadmap", written]);
    expect(host.textContent).toContain(t("notes.renameChanged"));
    expect(titleButton()?.textContent).toBe("Plan");
    expect(noteSaves.version({ folder: shared, id })).toBe(written);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("gives an untitled note its first line as title with the version it saved", async () => {
    const onChanged = await openTyped(15_200_000, "Note 1", "Shopping list\nmilk");
    backend.renameNote.mockResolvedValue({ kind: "renamed", version: renamed });
    let done = false;
    void flushNotes().then(() => {
      done = true;
    });
    await advance(600);
    expect(done).toBe(true);

    expect(backend.renameNote).toHaveBeenCalledTimes(1);
    expect(backend.renameNote.mock.calls[0]).toEqual([shared, id, "Shopping list", written]);
    expect(onChanged).toHaveBeenCalledWith(shared);
  });

  it("leaves an untitled note as it is when it changed elsewhere before its title", async () => {
    const onChanged = await openTyped(15_300_000, "Note 1", "Shopping list\nmilk");
    backend.renameNote.mockResolvedValue({ kind: "changed" });
    let done = false;
    void flushNotes().then(() => {
      done = true;
    });
    await advance(600);
    expect(done).toBe(true);

    expect(backend.renameNote.mock.calls[0]).toEqual([shared, id, "Shopping list", written]);
    // It stops there: no change is reported, nothing is deleted or renamed again.
    expect(onChanged).not.toHaveBeenCalled();
    expect(backend.renameNote).toHaveBeenCalledTimes(1);
  });
});

// The main window sends a terminal capture into the open note, else to Hangar Note (ADR 0027).
// Last in this file: the panel remembers its view and the newest request between mounts.
describe("NotesPanel and the capture routing", () => {
  it("tells whether a note is open, and that none is once it goes", async () => {
    vi.useFakeTimers();
    const onNoteOpen = vi.fn<(open: boolean) => void>();
    const show = (request: NotesRequest) => {
      act(() => {
        root.render(panel(0, request, onNoteOpen));
      });
    };
    show({ token: 20_000_000, kind: "openNote", folder: general, id });
    await advance(50);
    expect(onNoteOpen).toHaveBeenLastCalledWith(true);
    show({ token: 20_000_001, kind: "openFolder", folder: general });
    await advance(50);
    expect(onNoteOpen).toHaveBeenLastCalledWith(false);
    show({ token: 20_000_002, kind: "openNote", folder: general, id });
    await advance(50);
    expect(onNoteOpen).toHaveBeenLastCalledWith(true);
    act(() => {
      root.unmount();
    });
    expect(onNoteOpen).toHaveBeenLastCalledWith(false);
    root = createRoot(host);
  });
});
