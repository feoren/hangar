import { describe, expect, it } from "vitest";

import {
  companionLook,
  newNoteDestination,
  noteAppFailure,
  NOT_INSTALLED,
  notesMode,
  notesTabHidden,
  opensInHangarNote,
  OWN_MODE,
  parseNoteAppStatus,
  parseNotesOpenIn,
  parseNotesPanelHidden,
  quickNoteDestination,
  rowTarget,
  shownSideTab,
  sideTabs,
  type NoteAppStatus,
  type NotesMode,
} from "./notesMode";

const INSTALLED: NoteAppStatus = { installed: true, newFolder: true, openShared: false };
const SHOWN = { notesOpenIn: "hangarNote" as const, notesPanelHidden: false };
const HIDDEN = { notesOpenIn: "hangarNote" as const, notesPanelHidden: true };

function companion(openIn: "hangarNote" | "hangar", openShared = false): NotesMode {
  return { kind: "companion", openIn, caps: { newFolder: true, openShared } };
}

describe("parseNoteAppStatus", () => {
  it("reads the status object of the backend", () => {
    expect(parseNoteAppStatus({ installed: true, newFolder: true, openShared: true })).toEqual({
      installed: true,
      newFolder: true,
      openShared: true,
    });
  });

  it("counts anything else as not installed", () => {
    for (const value of [
      true,
      false,
      null,
      undefined,
      "installed",
      {},
      { installed: true },
      { installed: "yes", newFolder: true, openShared: true },
      { installed: true, newFolder: 1, openShared: false },
    ]) {
      expect(parseNoteAppStatus(value)).toEqual(NOT_INSTALLED);
    }
  });

  it("drops the capabilities of an app that is not installed", () => {
    expect(parseNoteAppStatus({ installed: false, newFolder: true, openShared: true })).toEqual(
      NOT_INSTALLED,
    );
  });
});

describe("the settings of the notes panel", () => {
  it("default to opening in Hangar Note with the panel shown", () => {
    expect(parseNotesOpenIn(undefined)).toBe("hangarNote");
    expect(parseNotesOpenIn("hangar")).toBe("hangar");
    expect(parseNotesOpenIn("Hangar")).toBe("hangarNote");
    expect(parseNotesOpenIn(1)).toBe("hangarNote");
    expect(parseNotesPanelHidden(true)).toBe(true);
    for (const value of [undefined, "true", 1, null, false]) {
      expect(parseNotesPanelHidden(value)).toBe(false);
    }
  });
});

describe("notesMode", () => {
  it("is the own panel without Hangar Note, whatever the settings say", () => {
    expect(notesMode(NOT_INSTALLED, SHOWN)).toEqual(OWN_MODE);
    expect(notesMode(NOT_INSTALLED, HIDDEN)).toEqual(OWN_MODE);
  });

  it("is the own panel while the status is unknown", () => {
    expect(notesMode(null, SHOWN)).toEqual(OWN_MODE);
    expect(notesMode(null, HIDDEN)).toEqual(OWN_MODE);
  });

  it("is the companion while installed, with the stored choice and the capabilities", () => {
    expect(notesMode(INSTALLED, SHOWN)).toEqual({
      kind: "companion",
      openIn: "hangarNote",
      caps: { newFolder: true, openShared: false },
    });
    expect(notesMode(INSTALLED, { ...SHOWN, notesOpenIn: "hangar" })).toMatchObject({
      kind: "companion",
      openIn: "hangar",
    });
  });

  it("is hidden while installed and the panel is hidden, keeping the choice", () => {
    expect(notesMode(INSTALLED, { notesOpenIn: "hangar", notesPanelHidden: true })).toEqual({
      kind: "hidden",
      openIn: "hangar",
      caps: { newFolder: true, openShared: false },
    });
  });

  it("draws Hangar Note's look in every mode but its own", () => {
    expect(companionLook(OWN_MODE)).toBe(false);
    expect(companionLook(notesMode(INSTALLED, SHOWN))).toBe(true);
    expect(companionLook(notesMode(INSTALLED, HIDDEN))).toBe(true);
  });
});

describe("sideTabs", () => {
  it("leaves the notes out only while they are hidden and not needed", () => {
    expect(sideTabs(false, false)).toEqual(["notes", "changes", "files"]);
    expect(sideTabs(true, false)).toEqual(["changes", "files"]);
    expect(sideTabs(true, true)).toEqual(["notes", "changes", "files"]);
  });

  it("hides the tab by the stored setting until the status is known", () => {
    expect(notesTabHidden(null, HIDDEN)).toBe(true);
    expect(notesTabHidden(null, SHOWN)).toBe(false);
    // An answer "not installed" brings it back.
    expect(notesTabHidden(NOT_INSTALLED, HIDDEN)).toBe(false);
    expect(notesTabHidden(INSTALLED, HIDDEN)).toBe(true);
    expect(notesTabHidden(INSTALLED, SHOWN)).toBe(false);
  });

  it("shows a stored tab that is not offered as the first one there is", () => {
    expect(shownSideTab("notes", sideTabs(true, false))).toBe("changes");
    expect(shownSideTab("files", sideTabs(true, false))).toBe("files");
    expect(shownSideTab("notes", sideTabs(false, false))).toBe("notes");
  });
});

describe("where a note opens", () => {
  it("opens a row in Hangar Note while it is the choice, the other way second", () => {
    expect(rowTarget(companion("hangarNote"), false, "primary")).toBe("hangarNote");
    expect(rowTarget(companion("hangarNote"), false, "secondary")).toBe("hangar");
    expect(rowTarget(companion("hangar"), false, "primary")).toBe("hangar");
    expect(rowTarget(companion("hangar"), false, "secondary")).toBe("hangarNote");
  });

  it("keeps a shared note in Hangar until Hangar Note opens shared notes", () => {
    expect(rowTarget(companion("hangarNote"), true, "primary")).toBe("hangar");
    expect(rowTarget(companion("hangarNote"), true, "secondary")).toBe("hangar");
    expect(opensInHangarNote(companion("hangarNote"), true)).toBe(false);
    expect(rowTarget(companion("hangarNote", true), true, "primary")).toBe("hangarNote");
    expect(opensInHangarNote(companion("hangarNote", true), true)).toBe(true);
  });

  it("keeps every note in Hangar without Hangar Note", () => {
    expect(rowTarget(OWN_MODE, false, "primary")).toBe("hangar");
    expect(rowTarget(OWN_MODE, false, "secondary")).toBe("hangar");
    expect(opensInHangarNote(OWN_MODE, false)).toBe(false);
  });

  it("makes a new private note in Hangar Note, a shared one in Hangar", () => {
    expect(newNoteDestination(companion("hangarNote"), "private")).toBe("hangarNote");
    expect(newNoteDestination(companion("hangarNote"), "shared")).toBe("hangar");
    expect(newNoteDestination(companion("hangar"), "private")).toBe("hangar");
    expect(newNoteDestination(OWN_MODE, "private")).toBe("hangar");
  });

  it("sends Ctrl+Shift+N to Hangar Note unless the focused panel is on its Shared side", () => {
    expect(quickNoteDestination(companion("hangarNote"), null)).toBe("hangarNote");
    expect(quickNoteDestination(companion("hangarNote"), "private")).toBe("hangarNote");
    expect(quickNoteDestination(companion("hangarNote"), "shared")).toBe("hangar");
    expect(quickNoteDestination(companion("hangar"), null)).toBe("hangar");
    expect(quickNoteDestination(OWN_MODE, null)).toBe("hangar");
    const hidden = notesMode(INSTALLED, { notesOpenIn: "hangar", notesPanelHidden: true });
    expect(quickNoteDestination(hidden, null)).toBe("hangarNote");
  });
});

describe("noteAppFailure", () => {
  it("tells the failures of a start apart by their codes", () => {
    expect(noteAppFailure("[hangar_note_missing] Hangar Note is not installed")).toBe("gone");
    expect(noteAppFailure("[hangar_note_invalid] Hangar Note cannot open this")).toBe("invalid");
    expect(noteAppFailure("[hangar_note_start] Hangar Note did not start")).toBe("failed");
    expect(noteAppFailure("The window is not focused")).toBe("other");
    expect(noteAppFailure(new Error("x"))).toBe("other");
  });
});
