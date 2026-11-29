import { describe, expect, it } from "vitest";

import {
  handOverFolder,
  canBackUp,
  DEFAULT_DRIVE_PLACE,
  DRIVE_PLACES,
  driveMark,
  driveMarkAt,
  effectiveDrivePlace,
  headerDrive,
  parseDrivePlace,
  type DriveMark,
  driveMarkKey,
  isLocalFolder,
  NO_DRIVE,
  parseDriveStatus,
  driveFolder,
  refusedByDrive,
} from "./hangarDrive";

describe("parseDriveStatus", () => {
  it("pairs each mark and refusal with the path it was asked for", () => {
    const view = parseDriveStatus(["C:\\a", "C:\\b", "C:\\c"], {
      ready: true,
      home: "C:\\Users\\a",
      marks: ["paused", null, "active"],
      refused: [false, true, false],
    });
    expect(view.ready).toBe(true);
    expect(view.home).toBe("C:\\Users\\a");
    expect([...view.marks]).toEqual([
      ["C:\\a", "paused"],
      ["C:\\c", "active"],
    ]);
    expect([...view.refused]).toEqual(["C:\\b"]);
  });

  it("counts a missing refusal as refused", () => {
    const view = parseDriveStatus(["C:\\a", "C:\\b"], {
      ready: true,
      home: null,
      marks: [],
      refused: [false],
    });
    expect([...view.refused]).toEqual(["C:\\b"]);
    expect(view.home).toBeNull();
  });

  it("drops states it does not know and treats a broken answer as no Hangar Drive", () => {
    const answer = { ready: true, home: null, marks: ["later"], refused: [false] };
    expect(parseDriveStatus(["C:\\a"], answer).marks.size).toBe(0);
    expect(parseDriveStatus(["C:\\a"], { ...answer, ready: false })).toBe(NO_DRIVE);
    expect(parseDriveStatus(["C:\\a"], { ...answer, refused: undefined })).toBe(NO_DRIVE);
    expect(parseDriveStatus(["C:\\a"], { installed: true, marks: [] })).toBe(NO_DRIVE);
    expect(parseDriveStatus(["C:\\a"], null)).toBe(NO_DRIVE);
    expect(parseDriveStatus(["C:\\a"], "yes")).toBe(NO_DRIVE);
  });
});

describe("driveMarkKey", () => {
  it("names the state only where the folder does not simply sync", () => {
    expect(driveMarkKey("active")).toBe("drive.synced");
    expect(driveMarkKey("other")).toBe("drive.synced");
    expect(driveMarkKey("paused")).toBe("drive.paused");
    expect(driveMarkKey("stopped")).toBe("drive.stopped");
  });
});

describe("isLocalFolder", () => {
  it("takes local absolute folders only", () => {
    expect(isLocalFolder("C:\\Users\\Jörg Müller\\proj #1")).toBe(true);
    expect(isLocalFolder("C:/work")).toBe(true);
    expect(isLocalFolder("D:")).toBe(true);
    expect(isLocalFolder("/home/a/proj")).toBe(true);
    for (const path of [
      "",
      "proj",
      "C:proj",
      "\\\\server\\share",
      "//server/share",
      "\\\\?\\C:\\a",
      "\\\\.\\C:\\a",
      "C:\\a\\..\\b",
      "C:\\a\nb",
      "\\work",
    ]) {
      expect(isLocalFolder(path), path).toBe(false);
    }
  });

  it("refuses folders with a character Hangar Drive drops the link for", () => {
    for (const char of [
      "\u00a0",
      "\u200b",
      "\u00ad",
      "\u061c",
      "\u180e",
      "\u2028",
      "\u202e",
      "\u202f",
      "\u205f",
      "\u2066",
      "\u3000",
      "\u3164",
      "\ufe0f",
      "\ufeff",
      "\u{e0001}",
      "\u{e0041}",
      "\u{e0100}",
      "\u{1d173}",
    ]) {
      expect(refusedByDrive(char), char.codePointAt(0)?.toString(16)).toBe(true);
      expect(isLocalFolder(`C:\\Users\\a\\my${char}proj`)).toBe(false);
      expect(isLocalFolder(`/home/a/my${char}proj`)).toBe(false);
    }
    for (const path of ["C:\\Users\\a\\my proj", "C:\\Users\\a\\Jörg Müller", "/home/a/项目"]) {
      expect(isLocalFolder(path), path).toBe(true);
    }
    for (const char of [" ", "é", "\u17b4", "\u{e0000}", "\ufff0"]) {
      expect(refusedByDrive(char), char).toBe(false);
    }
  });

  it("refuses reserved device names and parts ending in a dot or space on Windows", () => {
    for (const path of [
      "C:\\CON",
      "C:\\a\\nul.txt",
      "C:\\a\\Aux.tar.gz",
      "C:\\a\\COM1\\b",
      "C:\\a\\lpt9",
      "C:\\a\\prn .txt",
      "C:\\a\\proj.",
      "C:\\a\\proj \\b",
    ]) {
      expect(isLocalFolder(path), path).toBe(false);
    }
    for (const path of ["C:\\a\\console", "C:\\a\\com10", "C:\\a\\v1.2", "C:\\"]) {
      expect(isLocalFolder(path), path).toBe(true);
    }
    expect(isLocalFolder("/home/a/con")).toBe(true);
    expect(isLocalFolder("/home/a/proj.")).toBe(true);
  });

  it("refuses parts starting with a dot at any level", () => {
    for (const path of [
      "C:\\a\\.git",
      "C:\\.config\\proj",
      "C:/a/.ssh/b",
      "C:\\a\\.\\b",
      "/home/a/.config",
      "/home/.a/proj",
    ]) {
      expect(isLocalFolder(path), path).toBe(false);
    }
    expect(isLocalFolder("C:\\a\\proj.d")).toBe(true);
  });

  it("refuses the home folder and its direct children, not deeper folders", () => {
    const home = "C:\\Users\\Jörg";
    for (const path of [
      "C:\\Users\\Jörg",
      "c:\\users\\jörg\\",
      "C:\\Users\\Jörg\\Documents",
      "C:/USERS/JÖRG/Desktop",
    ]) {
      expect(isLocalFolder(path, home), path).toBe(false);
    }
    expect(isLocalFolder("C:\\Users\\Jörg\\Documents\\proj", home)).toBe(true);
    expect(isLocalFolder("C:\\Users", home)).toBe(true);
    expect(isLocalFolder("C:\\Users\\Jörg2", home)).toBe(true);
    expect(isLocalFolder("C:\\Users\\Jörg\\Documents")).toBe(true);
    expect(isLocalFolder("/home/a/proj", "/home/a")).toBe(false);
    expect(isLocalFolder("/home/A/proj", "/home/a")).toBe(true);
    expect(isLocalFolder("/home/a/work/proj", "/home/a")).toBe(true);
  });
});

describe("driveFolder", () => {
  it("is the worktree's main folder, else the working folder", () => {
    expect(driveFolder({ cwd: "C:\\a\\proj" })).toBe("C:\\a\\proj");
    expect(
      driveFolder({
        cwd: "C:\\a\\proj\\.claude\\worktrees\\x",
        worktree: { path: "C:\\a\\proj\\.claude\\worktrees\\x", repoRoot: "C:\\a\\proj" },
      }),
    ).toBe("C:\\a\\proj");
  });

  it("is nothing for update sessions and network folders", () => {
    expect(driveFolder({ cwd: "C:\\Users\\a", kind: "update" })).toBeNull();
    expect(driveFolder({ cwd: "\\\\server\\share\\proj" })).toBeNull();
    expect(driveFolder({ cwd: "" })).toBeNull();
  });
});

describe("canBackUp", () => {
  const ready = {
    ready: true,
    home: "C:\\Users\\a",
    marks: new Map([["C:\\a\\proj", "active" as const]]),
    refused: new Set(["C:\\a\\hidden"]),
  };

  it("offers only a ready Hangar Drive a folder it does not hold yet", () => {
    expect(canBackUp(ready, "C:\\a\\other")).toBe(true);
    expect(canBackUp(ready, "C:\\a\\proj")).toBe(false);
    expect(canBackUp(ready, null)).toBe(false);
    expect(canBackUp(NO_DRIVE, "C:\\a\\other")).toBe(false);
  });

  it("offers nothing the backend refuses or the rules forbid", () => {
    expect(canBackUp(ready, "C:\\a\\hidden")).toBe(false);
    expect(canBackUp(ready, "C:\\Users\\a\\Documents")).toBe(false);
    expect(canBackUp(ready, "C:\\Users\\a")).toBe(false);
    expect(canBackUp(ready, "C:\\Users\\a\\Documents\\proj")).toBe(true);
    expect(canBackUp(ready, "C:\\a\\.git")).toBe(false);
  });
});

describe("handOverFolder", () => {
  it("is the repository's main folder for a session in a subfolder", () => {
    const roots = new Map([["C:\\a\\proj\\src", "C:\\a\\proj"]]);
    expect(handOverFolder({ cwd: "C:\\a\\proj\\src" }, roots)).toBe("C:\\a\\proj");
  });

  it("keeps the session's folder outside a repository or when git failed", () => {
    const roots = new Map([["C:\\a\\plain", null]]);
    expect(handOverFolder({ cwd: "C:\\a\\plain" }, roots)).toBe("C:\\a\\plain");
  });

  it("is nothing while git has not answered, so the menu offers nothing yet", () => {
    expect(handOverFolder({ cwd: "C:\\a\\proj\\src" }, new Map())).toBeNull();
  });

  it("needs no git answer for a worktree and is nothing for an update session", () => {
    const worktree = { path: "C:\\a\\wt", repoRoot: "C:\\a\\proj" };
    expect(handOverFolder({ cwd: "C:\\a\\wt", worktree }, new Map())).toBe("C:\\a\\proj");
    const roots = new Map([["C:\\Users\\a", null]]);
    expect(handOverFolder({ cwd: "C:\\Users\\a", kind: "update" }, roots)).toBeNull();
  });

  it("offers no entry for a subfolder of a project directly in the home folder", () => {
    // The gap this closes: the session's own folder is fine, its project is not, and the entry
    // used to show and then hand over nothing.
    const view = { ...NO_DRIVE, ready: true, home: "C:\\Users\\a" };
    const session = { cwd: "C:\\Users\\a\\proj\\src" };
    expect(canBackUp(view, session.cwd)).toBe(true);
    const roots = new Map([[session.cwd, "C:\\Users\\a\\proj"]]);
    const folder = handOverFolder(session, roots);
    expect(folder).toBe("C:\\Users\\a\\proj");
    expect(canBackUp(view, folder)).toBe(false);
    // Nor for a main folder the backend refuses (hidden, say), and never a subfolder instead.
    const deeper = { cwd: "C:\\Users\\a\\work\\proj\\src" };
    const hidden = { ...view, refused: new Set(["C:\\Users\\a\\work\\proj"]) };
    const deeperRoots = new Map([[deeper.cwd, "C:\\Users\\a\\work\\proj"]]);
    expect(canBackUp(hidden, handOverFolder(deeper, deeperRoots))).toBe(false);
    expect(canBackUp(view, handOverFolder(deeper, deeperRoots))).toBe(true);
  });
});

describe("driveMark", () => {
  const ready = parseDriveStatus(["C:\\work\\held", "C:\\work\\new", "C:\\work\\refused"], {
    ready: true,
    home: "C:\\Users\\a",
    marks: ["paused", null, null],
    refused: [false, false, true],
  });

  it("offers the way to back up where Hangar Drive can take the folder", () => {
    expect(driveMark(ready, "C:\\work\\new")).toEqual({ kind: "offer" });
  });

  it("shows the check with the state once Hangar Drive holds the folder", () => {
    expect(driveMark(ready, "C:\\work\\held")).toEqual({ kind: "held", state: "paused" });
  });

  it("shows nothing for a refused folder, an unknown one or without Hangar Drive", () => {
    expect(driveMark(ready, "C:\\work\\refused")).toBeNull();
    expect(driveMark(ready, null)).toBeNull();
    expect(driveMark(NO_DRIVE, "C:\\work\\new")).toBeNull();
    expect(driveMark({ ...ready, ready: false }, "C:\\work\\held")).toBeNull();
  });
});

describe("drive places", () => {
  const offer: DriveMark = { kind: "offer" };
  const held: DriveMark = { kind: "held", state: "active" };

  it("shows the logo only at the chosen place, and nowhere while it is off", () => {
    for (const place of DRIVE_PLACES) {
      const shownAt = DRIVE_PLACES.filter((at) => driveMarkAt(place, at, offer) !== null);
      expect(shownAt).toEqual(place === "off" ? [] : [place]);
    }
    expect(driveMarkAt("sessionCard", "sessionCard", null)).toBeNull();
    expect(driveMarkAt("besideCard", "besideCard", held)).toBe(held);
    expect(driveMarkAt("leftGutter", "sessionCard", held)).toBeNull();
  });

  it("puts the first session's logo of a project group in its header", () => {
    const marks = new Map<number, DriveMark>([
      [2, held],
      [3, offer],
    ]);
    expect(headerDrive("projectHeader", [1, 2, 3], marks)).toEqual({ id: 2, mark: held });
    expect(headerDrive("projectHeader", [1], marks)).toBeNull();
    expect(headerDrive("sessionCard", [1, 2, 3], marks)).toBeNull();
    expect(headerDrive("off", [2], marks)).toBeNull();
  });

  it("reads a stored place and falls back to the session row", () => {
    expect(DEFAULT_DRIVE_PLACE).toBe("sessionCard");
    for (const place of DRIVE_PLACES) expect(parseDrivePlace(place)).toBe(place);
    expect(parseDrivePlace("sidebar")).toBe("sessionCard");
    expect(parseDrivePlace(undefined)).toBe("sessionCard");
  });
});

describe("effectiveDrivePlace", () => {
  it("moves the logo beside a row whose layout has no folder", () => {
    expect(effectiveDrivePlace("sessionCard", false)).toBe("besideCard");
    expect(effectiveDrivePlace("sessionCard", true)).toBe("sessionCard");
    expect(effectiveDrivePlace("leftGutter", false)).toBe("leftGutter");
    expect(effectiveDrivePlace("off", false)).toBe("off");
  });
});
