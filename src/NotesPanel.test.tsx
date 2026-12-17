// @vitest-environment happy-dom

// The notes panel next to Hangar Note (ADR 0025): a save the backend refuses (the other app holds
// the notes) keeps the text in the editor, and a signal that the notes changed outside Hangar does
// not read over it; the save is tried again on its own.

import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { NoteDrag } from "./noteDrag";
import { EMPTY_VERSION } from "./noteSaves";
import { OWN_MODE, type NotesMode } from "./notesMode";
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
  hangarNoteNew: vi.fn<(folder: unknown) => Promise<unknown>>(),
  searchNotes: vi.fn<(query: string) => Promise<unknown>>(),
  deleteNote: vi.fn<(folder: unknown, id: string, expected?: unknown) => Promise<unknown>>(),
  sharedNotesStatus: vi.fn<(folder: unknown) => Promise<unknown>>(),
  sharedNotesTeam: vi.fn<(folder: unknown) => Promise<unknown>>(),
  sharedNotesTeamEnable: vi.fn<(folder: unknown) => Promise<unknown>>(),
}));

/** What the panel of a test gets beyond the defaults (ADR 0037). */
interface Extras {
  mode: NotesMode;
  sessions: { id: number; title: string }[];
  activeSessionId: number | null;
  onSend: (text: string, sessionId: number | null) => void;
  onDragNote?: (drag: NoteDrag) => void;
  onNoteAppGone?: () => void;
  sessionFolder: { path: string | null } | null;
}
let extras: Extras;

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
const COMPANION: NotesMode = {
  kind: "companion",
  openIn: "hangarNote",
  caps: { newFolder: true, openShared: false },
};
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
  backend.hangarNoteNew.mockResolvedValue(null);
  backend.searchNotes.mockResolvedValue([]);
  // Like a backend without shared notes: no answer, as before these were stubbed.
  backend.sharedNotesStatus.mockResolvedValue(null);
  backend.sharedNotesTeam.mockResolvedValue(null);
  backend.sharedNotesTeamEnable.mockResolvedValue(null);
  extras = {
    mode: OWN_MODE,
    sessions: [],
    activeSessionId: null,
    onSend: () => undefined,
    sessionFolder: null,
  };
  // The toast that notes now open in Hangar Note counts as shown, except where a test asks.
  localStorage.setItem("hangar.notesOpenInSeen", "1");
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
        sessionFolder={extras.sessionFolder}
        folders={[{ folderKey: "general", path: null, noteCount: 1, updatedAt: 1 }]}
        sessions={extras.sessions}
        activeSessionId={extras.activeSessionId}
        request={request}
        refreshToken={refreshToken}
        projectNames={new Map()}
        teamRevision={0}
        handle={createRef<NotesHandle>()}
        onSend={extras.onSend}
        onChanged={onChanged}
        onEscape={() => undefined}
        onNoteOpen={onNoteOpen}
        mode={extras.mode}
        {...(extras.onDragNote === undefined ? {} : { onDragNote: extras.onDragNote })}
        {...(extras.onNoteAppGone === undefined ? {} : { onNoteAppGone: extras.onNoteAppGone })}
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
    extras.mode = COMPANION;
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
    extras.mode = COMPANION;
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
    extras.mode = COMPANION;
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
    extras.mode = OWN_MODE;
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
// The panel remembers its view and the newest request between mounts; the ADR 0037 block after
// this one uses higher tokens.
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

// The panel as Hangar Note's companion (ADR 0037): a click opens a note there, Shift+Enter and the
// row menu in Hangar's editor, "New note" makes it there, the start states say what happened, and
// a row drags onto a terminal in every mode.
describe("NotesPanel as Hangar Note's companion (ADR 0037)", () => {
  /** The list of a folder's notes, as the panel shows it after "Notes in ...". */
  async function showList(token: number, folder: { path: string | null } = general) {
    act(() => {
      root.render(panel(0, { token, kind: "openFolder", folder }));
    });
    await advance(50);
  }

  function row(): HTMLButtonElement {
    const found = host.querySelector<HTMLButtonElement>("button.note-row");
    if (found === null) throw new Error("no row");
    return found;
  }

  function menuItems(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  }

  function key(target: Element, name: string, shift = false) {
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, shiftKey: shift, bubbles: true }),
      );
    });
  }

  function rightClick(target: Element) {
    act(() => {
      target.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      );
    });
  }

  function click(label: string) {
    const item = menuItems().find((entry) => entry.textContent.startsWith(label));
    if (item === undefined) throw new Error(`no menu entry ${label}`);
    act(() => {
      item.click();
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    extras.mode = COMPANION;
  });

  it("opens a row in Hangar Note with one click, in Hangar Note's look", async () => {
    await showList(30_000_000);
    expect(host.querySelector(".notes.note-look")).not.toBeNull();
    act(() => {
      row().click();
    });
    await advance(50);
    expect(backend.hangarNoteOpen).toHaveBeenCalledWith(general, id);
    expect(editor.loaded).not.toContain("on disk");
    expect(host.textContent).toContain(t("notes.opening"));
    expect(row().getAttribute("aria-describedby")).not.toBeNull();
    expect(host.textContent).toContain(t("notes.rowHintNote"));
  });

  it("saves the open note's pending text before Hangar Note reads it", async () => {
    backend.writeNote.mockResolvedValue({ kind: "saved", version: "b".repeat(64) });
    act(() => {
      root.render(panel(0, { token: 30_050_000, kind: "openNote", folder: general, id }));
    });
    await advance(50);
    act(() => {
      editor.type("typed just now");
    });
    const more = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === t("notes.more"),
    );
    act(() => {
      more?.click();
    });
    click(t("hangarNote.open"));
    await advance(50);
    expect(backend.hangarNoteOpen).toHaveBeenCalledWith(general, id);
    const written = backend.writeNote.mock.calls.findIndex((call) => call[2] === "typed just now");
    expect(written).toBeGreaterThanOrEqual(0);
    expect(backend.writeNote.mock.invocationCallOrder[written] ?? Infinity).toBeLessThan(
      backend.hangarNoteOpen.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("says once that notes now open in Hangar Note", async () => {
    localStorage.removeItem("hangar.notesOpenInSeen");
    await showList(30_070_000);
    act(() => {
      row().click();
    });
    await advance(50);
    expect(host.textContent).toContain(t("notes.nowInHangarNote"));
    expect(localStorage.getItem("hangar.notesOpenInSeen")).toBe("1");
  });

  it("opens the editor on a click while Hangar is the choice", async () => {
    extras.mode = { ...COMPANION, openIn: "hangar" };
    await showList(30_100_000);
    act(() => {
      row().click();
    });
    await advance(50);
    expect(backend.hangarNoteOpen).not.toHaveBeenCalled();
    expect(editor.loaded.at(-1)).toBe("on disk");
  });

  it("names the other way in the row's hint while Hangar is the choice", async () => {
    extras.mode = { ...COMPANION, openIn: "hangar" };
    await showList(30_110_000);
    expect(host.textContent).toContain(t("notes.rowHintHangar"));
  });

  it("edits in Hangar with Shift+Enter", async () => {
    await showList(30_200_000);
    key(row(), "Enter", true);
    await advance(50);
    expect(backend.hangarNoteOpen).not.toHaveBeenCalled();
    expect(editor.loaded.at(-1)).toBe("on disk");
  });

  it("edits in Hangar from the row menu", async () => {
    await showList(30_210_000);
    rightClick(row());
    click(t("notes.editInHangar"));
    await advance(50);
    expect(backend.hangarNoteOpen).not.toHaveBeenCalled();
    expect(editor.loaded.at(-1)).toBe("on disk");
  });

  it("opens a shared note in Hangar until Hangar Note opens shared notes", async () => {
    const shared = { path: "C:/work/repo", shared: true };
    backend.searchNotes.mockResolvedValue([
      { folderKey: "repo", path: "C:/work/repo", shared: true, id, title: "Plan", excerpt: "" },
    ]);
    const search = async (token: number) => {
      await showList(token);
      const input = host.querySelector<HTMLInputElement>('input[type="search"]');
      act(() => {
        if (input === null) return;
        // Through the prototype's setter, so React sees a change as from typing.
        Reflect.set(HTMLInputElement.prototype, "value", "plan", input);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await advance(300);
    };
    await search(30_300_000);
    act(() => {
      row().click();
    });
    await advance(50);
    expect(backend.hangarNoteOpen).not.toHaveBeenCalled();
    expect(editor.loaded.at(-1)).toBe("on disk");

    extras.mode = { ...COMPANION, caps: { newFolder: true, openShared: true } };
    await search(30_310_000);
    act(() => {
      row().click();
    });
    await advance(50);
    expect(backend.hangarNoteOpen).toHaveBeenCalledWith(shared, id);
  });

  it("makes a new note in Hangar Note where a new note goes", async () => {
    await showList(30_400_000);
    act(() => {
      host.querySelector<HTMLButtonElement>("button.notes-new")?.click();
    });
    await advance(50);
    expect(backend.hangarNoteNew).toHaveBeenLastCalledWith(general);

    const project = { path: "C:/work/app" };
    extras.sessionFolder = project;
    await showList(30_410_000, project);
    act(() => {
      host.querySelector<HTMLButtonElement>("button.notes-new")?.click();
    });
    await advance(50);
    expect(backend.hangarNoteNew).toHaveBeenLastCalledWith(project);
    expect(editor.loaded).not.toContain("on disk");
  });

  it("opens the note here and says so when Hangar Note is gone", async () => {
    const gone = vi.fn();
    extras.onNoteAppGone = gone;
    backend.hangarNoteOpen.mockRejectedValueOnce(
      "[hangar_note_missing] Hangar Note is not installed",
    );
    await showList(30_500_000);
    act(() => {
      row().click();
    });
    await advance(50);
    expect(gone).toHaveBeenCalled();
    expect(editor.loaded.at(-1)).toBe("on disk");
    expect(host.textContent).toContain(t("notes.noteAppGone"));
  });

  it("opens the note here and says so when Hangar Note cannot open it", async () => {
    backend.hangarNoteOpen.mockRejectedValueOnce("[hangar_note_invalid] Hangar Note cannot open");
    await showList(30_510_000);
    act(() => {
      row().click();
    });
    await advance(50);
    expect(editor.loaded.at(-1)).toBe("on disk");
    expect(host.textContent).toContain(t("hangarNote.invalid"));
  });

  it("offers a retry and Hangar's editor when Hangar Note did not start", async () => {
    backend.hangarNoteOpen.mockRejectedValueOnce("[hangar_note_start] Hangar Note did not start");
    await showList(30_600_000);
    act(() => {
      row().click();
    });
    await advance(50);
    const alert = [...host.querySelectorAll('[role="alert"]')].find((node) =>
      node.textContent.includes(t("hangarNote.start")),
    );
    expect(alert).toBeDefined();
    const buttons = [...(alert?.querySelectorAll("button") ?? [])];
    expect(buttons.map((button) => button.textContent)).toEqual([
      t("notes.editInHangar"),
      t("notes.tryAgain"),
    ]);
    expect(editor.loaded).not.toContain("on disk");
    act(() => {
      buttons.at(-1)?.click();
    });
    await advance(50);
    expect(backend.hangarNoteOpen).toHaveBeenCalledTimes(2);
  });

  it("says Hangar Note is slow after 8 seconds", async () => {
    await showList(30_700_000);
    act(() => {
      row().click();
    });
    await advance(8100);
    expect(host.textContent).toContain(t("notes.slowStart"));
  });

  it("says nothing more once the window lost the focus to Hangar Note", async () => {
    await showList(30_710_000);
    act(() => {
      row().click();
    });
    await advance(50);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    await advance(8100);
    expect(host.textContent).not.toContain(t("notes.slowStart"));
    expect(host.textContent).not.toContain(t("notes.opening"));
  });

  it("opens the row menu by right click, without Delete", async () => {
    await showList(30_800_000);
    rightClick(row());
    const labels = menuItems().map((item) => item.textContent);
    expect(labels[0]).toBe(t("hangarNote.open"));
    expect(labels[1]?.startsWith(t("notes.editInHangar"))).toBe(true);
    expect(labels).toContain(t("notes.copyMarkdown"));
    expect(labels.some((label) => label.startsWith(t("notes.delete")))).toBe(false);
  });

  it("opens the row menu with the Context Menu key", async () => {
    await showList(30_810_000);
    key(row(), "ContextMenu");
    expect(menuItems().length).toBeGreaterThan(0);
  });

  it("opens the row menu with Shift+F10", async () => {
    await showList(30_820_000);
    key(row(), "F10", true);
    expect(menuItems().length).toBeGreaterThan(0);
  });

  it("sends a note from its menu as pasted text, never with Enter", async () => {
    const onSend = vi.fn();
    extras.onSend = onSend;
    extras.sessions = [{ id: 7, title: "Claude" }];
    extras.activeSessionId = 7;
    backend.readNote.mockResolvedValue({
      content: "line one\nline two\n\n",
      version: "a".repeat(64),
    });
    await showList(30_900_000);
    rightClick(row());
    click(t("notes.sendTo", { session: "Claude" }));
    await advance(50);
    expect(onSend).toHaveBeenCalledWith("line one\nline two", 7);
  });

  it("opens a note with an old team key and asks there before sending it", async () => {
    const onSend = vi.fn();
    extras.onSend = onSend;
    extras.sessions = [{ id: 7, title: "Claude" }];
    extras.activeSessionId = 7;
    backend.listNotes.mockResolvedValue([
      { id, title: "Plan", updatedAt: 1, order: 0, oldKey: true },
    ]);
    await showList(31_000_000);
    rightClick(row());
    click(t("notes.sendTo", { session: "Claude" }));
    await advance(50);
    expect(onSend).not.toHaveBeenCalled();
    expect(editor.loaded.at(-1)).toBe("on disk");
    expect(host.textContent).toContain(t("sharedNotes.oldKeySend"));
  });

  it("treats a shared note known only as a search hit as one that may have an old key", async () => {
    const onSend = vi.fn();
    extras.onSend = onSend;
    extras.sessions = [{ id: 7, title: "Claude" }];
    extras.activeSessionId = 7;
    const drags: NoteDrag[] = [];
    extras.onDragNote = (drag) => {
      drags.push(drag);
    };
    const shared = { path: "C:/work/other", shared: true };
    backend.searchNotes.mockResolvedValue([
      { folderKey: "other", path: "C:/work/other", shared: true, id, title: "Plan", excerpt: "" },
    ]);
    // The shared side of that project is never listed here: only the search knows the note.
    backend.listNotes.mockImplementation((folder: unknown) =>
      Promise.resolve(
        typeof folder === "object" && folder !== null && Reflect.get(folder, "shared") === true
          ? [{ id, title: "Plan", updatedAt: 1, order: 0, oldKey: true }]
          : [],
      ),
    );
    await showList(31_050_000);
    const input = host.querySelector<HTMLInputElement>('input[type="search"]');
    act(() => {
      if (input === null) return;
      Reflect.set(HTMLInputElement.prototype, "value", "plan", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await advance(300);

    // Not draggable while its key is unknown: a drop would paste it without the question.
    act(() => {
      row().dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          isPrimary: true,
          pointerId: 1,
          clientX: 10,
          clientY: 10,
        }),
      );
      window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 60 }));
      window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 60 }));
    });
    expect(drags).toEqual([]);

    rightClick(row());
    click(t("notes.sendTo", { session: "Claude" }));
    await advance(50);
    expect(onSend).not.toHaveBeenCalled();
    expect(backend.listNotes).toHaveBeenCalledWith(shared);
    expect(host.textContent).toContain(t("sharedNotes.oldKeySend"));
  });

  it("sends a shared search hit at once once its key is known to be current", async () => {
    const onSend = vi.fn();
    extras.onSend = onSend;
    extras.sessions = [{ id: 7, title: "Claude" }];
    extras.activeSessionId = 7;
    backend.searchNotes.mockResolvedValue([
      { folderKey: "other", path: "C:/work/other", shared: true, id, title: "Plan", excerpt: "" },
    ]);
    backend.listNotes.mockImplementation((folder: unknown) =>
      Promise.resolve(
        typeof folder === "object" && folder !== null && Reflect.get(folder, "shared") === true
          ? [{ id, title: "Plan", updatedAt: 1, order: 0, oldKey: false }]
          : [],
      ),
    );
    await showList(31_060_000);
    const input = host.querySelector<HTMLInputElement>('input[type="search"]');
    act(() => {
      if (input === null) return;
      Reflect.set(HTMLInputElement.prototype, "value", "plan", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await advance(300);
    rightClick(row());
    click(t("notes.sendTo", { session: "Claude" }));
    await advance(50);
    expect(onSend).toHaveBeenCalledWith("on disk", 7);
    expect(host.textContent).not.toContain(t("sharedNotes.oldKeySend"));
  });

  it("keeps today's panel without Hangar Note: no look, no row menu, but the drag", async () => {
    extras.mode = OWN_MODE;
    const drags: NoteDrag[] = [];
    extras.onDragNote = (drag) => {
      drags.push(drag);
    };
    await showList(31_100_000);
    expect(host.querySelector(".note-look")).toBeNull();
    rightClick(row());
    expect(menuItems()).toEqual([]);

    const pointer = (type: string, x: number, target: EventTarget) => {
      act(() => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            button: 0,
            isPrimary: true,
            pointerId: 1,
            clientX: x,
            clientY: 10,
          }),
        );
      });
    };
    pointer("pointerdown", 10, row());
    pointer("pointermove", 12, window);
    expect(drags).toEqual([]);
    pointer("pointermove", 40, window);
    pointer("pointerup", 40, window);
    expect(drags.map((drag) => drag.phase)).toEqual(["move", "drop"]);
    expect(await drags[1]?.text()).toBe("on disk");
    // The click that follows the drop does not open the note.
    act(() => {
      row().click();
    });
    await advance(50);
    expect(editor.loaded).not.toContain("on disk");
  });
});

describe("the note that stays open while the terminal has the focus", () => {
  let token = 40_000_000;

  const leavePanel = async () => {
    act(() => {
      host.firstElementChild?.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
      );
    });
    await advance(50);
  };

  /** Opens the note, types into it (saved as version b) and moves the focus to the terminal. */
  const typeAndLeave = async () => {
    vi.useFakeTimers();
    token += 1;
    const request: NotesRequest = { token, kind: "openNote", folder: general, id };
    act(() => {
      root.render(panel(0, request));
    });
    await advance(50);
    backend.writeNote.mockReset();
    backend.writeNote.mockResolvedValue({ kind: "saved", version: "b".repeat(64) });
    backend.readNote.mockResolvedValue({ content: "first", version: "b".repeat(64) });
    act(() => {
      editor.type("first");
    });
    await advance(600);
    await leavePanel();
  };

  it("still expects the version it wrote last when typing goes on", async () => {
    await typeAndLeave();
    act(() => {
      editor.type("first, second");
    });
    await advance(600);
    expect(backend.writeNote).toHaveBeenCalledTimes(2);
    expect(backend.writeNote.mock.calls[1]?.[2]).toBe("first, second");
    expect(backend.writeNote.mock.calls[1]?.[3]).toBe("b".repeat(64));
  });

  it("loads what another program wrote meanwhile", async () => {
    await typeAndLeave();
    backend.readNote.mockResolvedValue({ content: "theirs", version: "c".repeat(64) });
    window.dispatchEvent(new Event("focus"));
    await advance(50);
    expect(editor.loaded.at(-1)).toBe("theirs");
  });

  it("is not deleted when it is empty", async () => {
    await typeAndLeave();
    expect(backend.writeNote).toHaveBeenCalledTimes(1);
    act(() => {
      editor.type("");
    });
    await advance(600);
    await leavePanel();
    expect(backend.deleteNote).not.toHaveBeenCalled();
  });
});

describe("the list", () => {
  it("ignores an older answer that arrives after a newer one", async () => {
    vi.useFakeTimers();
    const request: NotesRequest = { token: 50_000_000, kind: "openFolder", folder: general };
    act(() => {
      root.render(panel(0, request));
    });
    await advance(50);
    let late: (value: unknown) => void = () => undefined;
    backend.listNotes.mockReturnValueOnce(
      new Promise((resolve) => {
        late = resolve;
      }),
    );
    act(() => {
      root.render(panel(1, request));
    });
    await advance(50);
    backend.listNotes.mockResolvedValue([{ id, title: "Newer", updatedAt: 2, order: 0 }]);
    act(() => {
      root.render(panel(2, request));
    });
    await advance(50);
    expect(host.textContent).toContain("Newer");
    late([{ id, title: "Older", updatedAt: 1, order: 0 }]);
    await advance(50);
    expect(host.textContent).toContain("Newer");
    expect(host.textContent).not.toContain("Older");
  });
});

describe("the status of the shared notes dialog", () => {
  const projectA = { path: "C:\\work\\project-a" };
  const projectB = { path: "C:\\work\\project-b" };
  const TEAM = { project: "t1", manager: true, speaks: true, linked: true, exists: true };
  const UNLOCKED = {
    state: "unlocked",
    uncommitted: 0,
    ignored: false,
    unreadable: 0,
    resolved: [],
    renewing: false,
    team: true,
  };

  it("is not taken over by the project shown now when the dialog was opened for another", async () => {
    vi.useFakeTimers();
    backend.sharedNotesStatus.mockResolvedValue({ state: "off" });
    backend.sharedNotesTeam.mockResolvedValue(TEAM);
    let enabled: (value: unknown) => void = () => undefined;
    backend.sharedNotesTeamEnable.mockReturnValue(
      new Promise((resolve) => {
        enabled = resolve;
      }),
    );
    const request: NotesRequest = { token: 60_000_000, kind: "openFolder", folder: projectA };
    extras.sessionFolder = projectA;
    act(() => {
      root.render(panel(0, request));
    });
    await advance(50);
    const shared = host.querySelector<HTMLInputElement>('input[type="radio"][value="shared"]');
    if (shared === null) throw new Error("no shared side");
    act(() => {
      shared.click();
    });
    await advance(50);
    const teamOn = [...host.querySelectorAll<HTMLButtonElement>(".notes-group-line button")].find(
      (button) => button.textContent === t("sharedNotes.turnOn"),
    );
    if (teamOn === undefined) throw new Error("no team notes button");
    act(() => {
      teamOn.click();
    });
    expect(document.querySelector(".shared-notes-dialog")).not.toBeNull();

    // The active session moves to another project while the dialog stays open.
    extras.sessionFolder = projectB;
    backend.sharedNotesStatus.mockReturnValue(new Promise(() => undefined));
    act(() => {
      root.render(panel(1, request));
    });
    await advance(50);
    const confirm = [...document.querySelectorAll(".shared-notes-dialog button")].find(
      (button) => button.textContent === t("sharedNotes.turnOn"),
    );
    if (!(confirm instanceof HTMLElement)) throw new Error("no confirm button");
    act(() => {
      confirm.click();
    });
    await act(async () => {
      enabled(UNLOCKED);
      await Promise.resolve();
    });
    await advance(50);

    expect(backend.sharedNotesTeamEnable.mock.calls[0]?.[0]).toEqual(projectA);
    expect(document.querySelector(".shared-notes-dialog")).toBeNull();
    // Project B's own status is still on its way: the one answered for project A is not it, so
    // the shared notes of project B do not appear (no side switch, no unlocked group).
    expect(host.querySelector('input[type="radio"][value="shared"]')).toBeNull();
    expect(host.textContent).not.toContain(t("sharedNotes.empty"));
  });
});
