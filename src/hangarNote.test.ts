// Hangar Note's logo beside a session (ADR 0026): which folder a new note goes to, and where the
// logo shows.

import { describe, expect, it } from "vitest";

import {
  DEFAULT_NOTE_PLACE,
  effectiveNotePlace,
  headerNote,
  noteFolder,
  noteShownAt,
  parseNotePlace,
} from "./hangarNote";

const session = (cwd: string, kind: "agent" | "update" = "agent") => ({ cwd, kind });

describe("noteFolder", () => {
  it("takes the session's local absolute working folder", () => {
    expect(noteFolder(session("C:\\Users\\Jörg Müller\\proj (1)"), "windows")).toBe(
      "C:\\Users\\Jörg Müller\\proj (1)",
    );
    expect(noteFolder(session("D:/work/app"), "windows")).toBe("D:/work/app");
    expect(noteFolder(session("/home/jörg/proj"), "linux")).toBe("/home/jörg/proj");
    expect(noteFolder(session("/Users/a/proj"), "mac")).toBe("/Users/a/proj");
  });

  it("offers nothing for WSL, share, relative or odd folders and for update sessions", () => {
    for (const cwd of [
      "\\\\wsl.localhost\\Ubuntu\\home\\a",
      "\\\\server\\share\\proj",
      "/home/a/proj",
      "proj",
      "C:",
      "",
      "C:\\a\u0007b",
    ]) {
      expect(noteFolder(session(cwd), "windows"), cwd).toBeNull();
    }
    expect(noteFolder(session("C:\\proj"), "linux")).toBeNull();
    expect(noteFolder(session("C:\\proj", "update"), "windows")).toBeNull();
  });
});

describe("the logo's place", () => {
  it("defaults to the session row like Hangar Drive's and reads only known places", () => {
    expect(DEFAULT_NOTE_PLACE).toBe("sessionCard");
    expect(parseNotePlace("leftGutter")).toBe("leftGutter");
    expect(parseNotePlace("off")).toBe("off");
    expect(parseNotePlace("elsewhere")).toBe("sessionCard");
    expect(parseNotePlace(undefined)).toBe("sessionCard");
  });

  it("moves beside the row without a folder line and leaves the left edge to Hangar Drive", () => {
    expect(effectiveNotePlace("sessionCard", true, false)).toBe("sessionCard");
    expect(effectiveNotePlace("sessionCard", false, false)).toBe("besideCard");
    expect(effectiveNotePlace("leftGutter", true, false)).toBe("leftGutter");
    expect(effectiveNotePlace("leftGutter", true, true)).toBe("besideCard");
    expect(effectiveNotePlace("projectHeader", false, true)).toBe("projectHeader");
  });

  it("shows only at its place, never while off or without a folder", () => {
    expect(noteShownAt("besideCard", "besideCard", "C:\\p")).toBe(true);
    expect(noteShownAt("besideCard", "leftGutter", "C:\\p")).toBe(false);
    expect(noteShownAt("besideCard", "besideCard", null)).toBe(false);
    expect(noteShownAt("off", "off", "C:\\p")).toBe(false);
  });

  it("puts the header's logo on the group's first session with a folder", () => {
    const folders = new Map([
      [2, "C:\\b"],
      [3, "C:\\c"],
    ]);
    expect(headerNote("projectHeader", [1, 2, 3], folders)).toBe(2);
    expect(headerNote("projectHeader", [1], folders)).toBeNull();
    expect(headerNote("sessionCard", [2], folders)).toBeNull();
  });
});
