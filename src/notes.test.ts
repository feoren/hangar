import { describe, expect, it } from "vitest";

import {
  cleanTitle,
  byLastChange,
  isUntitled,
  mayReplaceEditor,
  retriesSave,
  saveRetryDelay,
  noteKey,
  parseNoteDelete,
  parseNoteFolders,
  parseNotes,
  parseNoteText,
  parseNoteRename,
  parseNoteWrite,
  parseSearchHits,
  parseTrash,
  sameFolder,
  sameNote,
  titleFromText,
  untitledTitle,
  oldKeyQuestion,
  withOldKeys,
  hasOldKey,
  mayHaveOldKey,
} from "./notes";

describe("parseNoteFolders", () => {
  it("takes valid scopes in backend order", () => {
    expect(
      parseNoteFolders([
        { folderKey: "general", path: null, noteCount: 0, updatedAt: null },
        { folderKey: "ab12", path: "C:\\p\\hangar", noteCount: 3, updatedAt: 5 },
        { folderKey: "", path: null, noteCount: 1 },
        { folderKey: "x", path: 4, noteCount: 1 },
        { folderKey: "y", path: "/y", noteCount: -1 },
      ]),
    ).toEqual([
      { folderKey: "general", path: null, noteCount: 0, updatedAt: null },
      { folderKey: "ab12", path: "C:\\p\\hangar", noteCount: 3, updatedAt: 5 },
    ]);
    expect(parseNoteFolders({})).toEqual([]);
  });
});

describe("parseNotes", () => {
  it("sorts by order and drops duplicate and broken entries", () => {
    expect(
      parseNotes([
        { id: "b", title: "Two", updatedAt: null, order: 2 },
        { id: "a", title: "One", updatedAt: 1, order: 1 },
        { id: "a", title: "Duplicate", order: 3 },
        { id: 5, title: "x" },
        "nonsense",
      ]).map((note) => note.title),
    ).toEqual(["One", "Two"]);
    expect(parseNotes(null)).toEqual([]);
  });

  it("marks only notes the backend reports with an old key", () => {
    const notes = parseNotes([
      { id: "a", title: "One", updatedAt: 1, order: 1, oldKey: true },
      { id: "b", title: "Two", updatedAt: 2, order: 2 },
      { id: "c", title: "Three", updatedAt: 3, order: 3, oldKey: "yes" },
    ]);
    expect(notes.map((note) => note.oldKey)).toEqual([true, false, false]);
  });
});

describe("withOldKeys", () => {
  it("follows the listed notes and keeps the others", () => {
    const known = new Map([
      ["x", true],
      ["y", true],
    ]);
    const next = withOldKeys(known, [
      ["x", false],
      ["z", true],
    ]);
    expect([...next].sort()).toEqual([
      ["x", false],
      ["y", true],
      ["z", true],
    ]);
    expect(known.get("x")).toBe(true);
    // Nothing changed: the same map, so no new render.
    expect(withOldKeys(known, [["y", true]])).toBe(known);
  });
});

describe("mayHaveOldKey", () => {
  it("fails closed for a shared note whose key is not known yet", () => {
    const known = new Map([
      ["old", true],
      ["current", false],
    ]);
    expect(hasOldKey(known, "old")).toBe(true);
    expect(hasOldKey(known, "unknown")).toBe(false);
    expect(mayHaveOldKey(known, "old", true)).toBe(true);
    expect(mayHaveOldKey(known, "current", true)).toBe(false);
    expect(mayHaveOldKey(known, "unknown", true)).toBe(true);
    // Private notes have no team key.
    expect(mayHaveOldKey(known, "unknown", false)).toBe(false);
  });
});

describe("scopes", () => {
  it("compare Windows paths ignoring case and separator differences", () => {
    expect(sameFolder({ path: "C:\\Repo\\Hangar\\" }, { path: "c:/repo/hangar" })).toBe(true);
    expect(sameFolder({ path: "/home/a/Repo" }, { path: "/home/a/repo" })).toBe(false);
    expect(sameFolder({ path: null }, { path: null })).toBe(true);
    expect(sameFolder({ path: null }, { path: "/" })).toBe(false);
  });
});

describe("titles", () => {
  it("takes the lowest free number", () => {
    expect(untitledTitle("Note", [])).toBe("Note 1");
    expect(untitledTitle("Note", ["note 1", "Note 3"])).toBe("Note 2");
  });

  it("validates like the backend", () => {
    expect(cleanTitle("  Ideas ")).toBe("Ideas");
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle("a\nb")).toBeNull();
    expect(cleanTitle("x".repeat(201))).toBeNull();
  });
});

describe("titleFromText", () => {
  it("takes the first non-empty line without Markdown characters", () => {
    expect(titleFromText("# Shopping\n- Milk")).toBe("Shopping");
    expect(titleFromText("\n\n  ## **Plan** for `tomorrow`  \n")).toBe("Plan for tomorrow");
    expect(titleFromText("- [ ] Build release")).toBe("Build release");
    expect(titleFromText("> Quote")).toBe("Quote");
    expect(titleFromText("1. Step one")).toBe("Step one");
    expect(titleFromText("---\nText")).toBe("Text");
  });

  it("returns null without content", () => {
    expect(titleFromText("")).toBeNull();
    expect(titleFromText("   \n#\n- \n")).toBeNull();
  });

  it("shortens long lines with an ellipsis", () => {
    const title = titleFromText("a".repeat(100));
    expect(title).toBe(`${"a".repeat(59)}…`);
    expect(Array.from(title ?? "")).toHaveLength(60);
  });
});

describe("isUntitled", () => {
  const bases = ["Notiz", "Note"];

  it("recognizes names of new notes in every language", () => {
    expect(isUntitled("Notiz 1", bases)).toBe(true);
    expect(isUntitled("note 12", bases)).toBe(true);
    expect(isUntitled("Notizen", bases)).toBe(false);
    expect(isUntitled("Notiz 1a", bases)).toBe(false);
    expect(isUntitled("Shopping", bases)).toBe(false);
  });
});

describe("lists", () => {
  it("sort by last change, notes without a time last", () => {
    const notes = [
      { title: "b", updatedAt: 1 },
      { title: "a", updatedAt: null },
      { title: "c", updatedAt: 9 },
      { title: "d", updatedAt: 1 },
    ];
    expect(byLastChange(notes).map((n) => n.title)).toEqual(["c", "b", "d", "a"]);
  });

  it("tell notes of different scopes apart", () => {
    const a = { folder: { path: "C:\\p" }, id: "1" };
    expect(sameNote(a, { folder: { path: "c:/p" }, id: "1" })).toBe(true);
    expect(sameNote(a, { folder: { path: null }, id: "1" })).toBe(false);
    expect(noteKey(a)).not.toBe(noteKey({ folder: { path: null }, id: "1" }));
  });
});

describe("parseSearchHits", () => {
  it("keeps valid hits with their scope", () => {
    expect(
      parseSearchHits([
        { folderKey: "general", path: null, id: "1", title: "A", excerpt: "x", updatedAt: 3 },
        { folderKey: "k", path: "/p", id: "2", title: "B" },
        { folderKey: "", path: null, id: "3", title: "C" },
        { folderKey: "k", path: 1, id: "4", title: "D" },
        "nonsense",
      ]),
    ).toEqual([
      {
        folderKey: "general",
        folder: { path: null },
        id: "1",
        title: "A",
        excerpt: "x",
        updatedAt: 3,
      },
      { folderKey: "k", folder: { path: "/p" }, id: "2", title: "B", excerpt: "", updatedAt: null },
    ]);
    expect(parseSearchHits(null)).toEqual([]);
  });
});

describe("parseTrash", () => {
  it("keeps entries with ID and title", () => {
    expect(
      parseTrash([{ id: "1", title: "Gone", deletedAt: 5 }, { id: "", title: "x" }, { id: "2" }]),
    ).toEqual([{ id: "1", title: "Gone", deletedAt: 5 }]);
    expect(parseTrash({})).toEqual([]);
  });
});

describe("oldKeyQuestion", () => {
  it("asks before a note with an old key is sent or moved to this computer", () => {
    const send = { kind: "send", sessionId: 3 } as const;
    const toLocal = { kind: "move", to: { path: "C:/repo" } } as const;
    const toShared = { kind: "move", to: { path: "C:/repo", shared: true } } as const;
    expect(oldKeyQuestion(true, send)).toEqual({
      text: "sharedNotes.oldKeySend",
      confirm: "paste.sendAnyway",
    });
    expect(oldKeyQuestion(true, toLocal)).toEqual({
      text: "sharedNotes.oldKeyMove",
      confirm: "sharedNotes.moveAnyway",
    });
    // Into the shared notes the note gets the newest key; nothing to warn about.
    expect(oldKeyQuestion(true, toShared)).toBeNull();
    // Without an old key nothing asks.
    expect(oldKeyQuestion(false, send)).toBeNull();
    expect(oldKeyQuestion(false, toLocal)).toBeNull();
  });
});

describe("note versions (ADR 0025)", () => {
  const version = "a".repeat(64);

  it("reads the text with its version, or without one for the shared notes", () => {
    expect(parseNoteText({ content: "# Plan", version })).toEqual({ content: "# Plan", version });
    expect(parseNoteText({ content: "", version: null })).toEqual({ content: "", version: null });
    expect(parseNoteText({ content: "x", version: 5 })).toEqual({ content: "x", version: null });
    // The old answer (a bare string) and anything else is not a note.
    expect(parseNoteText("text")).toBeNull();
    expect(parseNoteText({ version })).toBeNull();
    expect(parseNoteText(null)).toBeNull();
  });

  it("tells a save from a change made elsewhere", () => {
    expect(parseNoteWrite({ kind: "saved", version })).toEqual({ kind: "saved", version });
    expect(parseNoteWrite({ kind: "changed", version })).toEqual({ kind: "changed", version });
    // Deleted elsewhere: a change without version.
    expect(parseNoteWrite({ kind: "changed", version: null })).toEqual({
      kind: "changed",
      version: null,
    });
    expect(parseNoteWrite({ kind: "other" })).toBeNull();
    expect(parseNoteWrite(null)).toBeNull();
    // A shared note changed elsewhere: the text became a note of its own (ADR 0036).
    const id = "00000000-0000-4000-8000-0000000000c1";
    expect(parseNoteWrite({ kind: "copied", id, title: "Plan (other version)", version })).toEqual({
      kind: "copied",
      id,
      title: "Plan (other version)",
      version,
    });
    expect(parseNoteWrite({ kind: "copied", id: "", title: "x", version })).toBeNull();
    expect(parseNoteWrite({ kind: "copied", id, version })).toBeNull();
  });

  it("tells a rename from a note changed elsewhere", () => {
    expect(parseNoteRename({ kind: "renamed", version })).toEqual({ kind: "renamed", version });
    expect(parseNoteRename({ kind: "renamed", version: null })).toEqual({
      kind: "renamed",
      version: null,
    });
    expect(parseNoteRename({ kind: "changed" })).toEqual({ kind: "changed" });
    expect(parseNoteRename(null)).toBeNull();
    expect(parseNoteRename({ kind: "saved" })).toBeNull();
  });

  it("tells a delete from a note that stays", () => {
    expect(parseNoteDelete({ kind: "deleted" })).toBe("deleted");
    expect(parseNoteDelete({ kind: "changed" })).toBe("changed");
    expect(parseNoteDelete(null)).toBeNull();
    expect(parseNoteDelete({ kind: "saved" })).toBeNull();
  });
});

describe("saving next to Hangar Note (ADR 0025)", () => {
  const idle = {
    pending: false,
    conflict: false,
    creating: false,
    typedSince: false,
    text: "on disk",
    saved: "on disk",
  };

  it("replaces the editor only while it shows exactly what is on disk", () => {
    expect(mayReplaceEditor(idle)).toBe(true);
    // A save failed: nothing waits any more in the old code, but the text is not on disk.
    expect(mayReplaceEditor({ ...idle, text: "typed, not saved" })).toBe(false);
    expect(mayReplaceEditor({ ...idle, saved: undefined })).toBe(false);
    for (const flag of ["pending", "conflict", "creating", "typedSince"] as const) {
      expect(mayReplaceEditor({ ...idle, [flag]: true })).toBe(false);
    }
  });

  it("tries a busy or failed write again, a refused format not", () => {
    expect(retriesSave("[notes_busy] The notes are busy")).toBe(true);
    expect(retriesSave("The note file cannot be read or written: denied")).toBe(true);
    expect(retriesSave("[notes_index_unusable] left as it is")).toBe(false);
    expect(retriesSave("[notes_lock_not_regular] lock")).toBe(false);
    // A full folder stays full: a copy goes to the General area instead of trying again.
    expect(retriesSave("[notes_index_full] full")).toBe(false);
    expect(retriesSave(new Error("x"))).toBe(false);
  });

  it("backs off up to eight seconds", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(saveRetryDelay)).toEqual([
      500, 1000, 2000, 4000, 8000, 8000, 8000,
    ]);
  });
});
