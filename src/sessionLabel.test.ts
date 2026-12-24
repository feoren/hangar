import { describe, expect, it } from "vitest";

import {
  detailPlace,
  isProgramTitle,
  projectFolder,
  projectRowName,
  sessionNameIn,
  sessionLabels,
  statusSubject,
  type LabelInput,
} from "./sessionLabel";

describe("projectRowName", () => {
  it("leads with the program where the folder led, keeps an own name and a worktree title", () => {
    const byFolder = { primary: "hangar", secondary: "Claude Code", byFolder: true };
    const ownName = { primary: "Review", secondary: "hangar", byFolder: false };
    expect(projectRowName(byFolder, "Claude Code")).toBe("Claude Code");
    expect(projectRowName({ ...byFolder, secondary: "Claude Code (2)" }, "x")).toBe(
      "Claude Code (2)",
    );
    expect(projectRowName(ownName, "Review")).toBe("Review");
    expect(projectRowName(null, "hangar/fix-login")).toBe("hangar/fix-login");
  });
});

describe("projectFolder", () => {
  it("takes the last folder of Windows, POSIX and WSL paths", () => {
    expect(projectFolder("E:\\Work\\hangar")).toBe("hangar");
    expect(projectFolder("/home/me/projects/site")).toBe("site");
    expect(projectFolder("\\\\wsl.localhost\\Ubuntu\\home\\me\\api")).toBe("api");
    expect(projectFolder("\\\\wsl$\\Ubuntu\\home\\me\\api")).toBe("api");
  });

  it("ignores separators at the end", () => {
    expect(projectFolder("E:\\Work\\hangar\\")).toBe("hangar");
    expect(projectFolder("/home/me/site//")).toBe("site");
  });

  it("keeps drive and file system roots as they are", () => {
    expect(projectFolder("C:\\")).toBe("C:\\");
    expect(projectFolder("/")).toBe("/");
  });

  it("is empty without a path", () => {
    expect(projectFolder("")).toBe("");
    expect(projectFolder("   ")).toBe("");
  });
});

describe("isProgramTitle", () => {
  it("accepts the program name and its numbered forms", () => {
    expect(isProgramTitle("Claude Code", ["Claude Code"])).toBe(true);
    expect(isProgramTitle("Claude Code (2)", ["Claude Code"])).toBe(true);
    expect(isProgramTitle(" claude code (12) ", ["Claude Code"])).toBe(true);
    expect(isProgramTitle("", ["Claude Code"])).toBe(true);
  });

  it("rejects names the person gave", () => {
    expect(isProgramTitle("Release prep", ["Claude Code"])).toBe(false);
    expect(isProgramTitle("Claude Code (fix)", ["Claude Code"])).toBe(false);
    expect(isProgramTitle("Claude Code 2", ["Claude Code"])).toBe(false);
    expect(isProgramTitle("Claude", ["Claude Code"])).toBe(false);
    expect(isProgramTitle("anything", [""])).toBe(false);
  });
});

const names: Record<string, string> = { claude: "Claude Code", codex: "Codex CLI" };
const nameOf = (id: string): string | undefined => names[id];

function session(id: number, patch: Partial<LabelInput> = {}): LabelInput {
  return { id, title: "Claude Code", cwd: "E:\\Work\\hangar", profileId: "claude", ...patch };
}

describe("sessionLabels", () => {
  it("leads with the folder and moves the program to the second line", () => {
    const labels = sessionLabels([session(1)], nameOf);
    expect(labels.get(1)).toEqual({ primary: "hangar", secondary: "Claude Code", byFolder: true });
  });

  it("drops the number when the folders differ", () => {
    const labels = sessionLabels(
      [session(1), session(2, { title: "Claude Code (2)", cwd: "/srv/site" })],
      nameOf,
    );
    expect(labels.get(2)).toEqual({ primary: "site", secondary: "Claude Code", byFolder: true });
  });

  it("keeps the numbered title for the same program in folders of the same name", () => {
    const labels = sessionLabels(
      [session(1), session(2, { title: "Claude Code (2)", cwd: "D:\\Other\\Hangar\\" })],
      nameOf,
    );
    expect(labels.get(1)?.secondary).toBe("Claude Code");
    expect(labels.get(2)?.secondary).toBe("Claude Code (2)");
  });

  it("names different programs in one folder by program only", () => {
    const labels = sessionLabels(
      [session(1), session(2, { profileId: "codex", title: "Codex CLI" })],
      nameOf,
    );
    expect(labels.get(1)?.secondary).toBe("Claude Code");
    expect(labels.get(2)?.secondary).toBe("Codex CLI");
  });

  it("leads with the folder for a name the person gave too, the name in the second place", () => {
    const labels = sessionLabels([session(1, { title: "Release prep" })], nameOf);
    expect(labels.get(1)).toEqual({
      primary: "hangar",
      secondary: "Release prep",
      byFolder: true,
    });
  });

  it("treats a name that only repeats the folder like the program name", () => {
    const labels = sessionLabels(
      [session(1, { title: "hangar" }), session(2, { title: "Hangar", cwd: "D:\\Other\\hangar" })],
      nameOf,
    );
    expect(labels.get(1)).toEqual({ primary: "hangar", secondary: "Claude Code", byFolder: true });
    expect(labels.get(2)).toEqual({ primary: "hangar", secondary: "Claude Code", byFolder: true });
  });

  it("recognizes the profile id as a title of an unknown or restored program", () => {
    const labels = sessionLabels([session(1, { profileId: "gone", title: "gone" })], nameOf);
    expect(labels.get(1)).toEqual({ primary: "hangar", secondary: "gone", byFolder: true });
  });

  it("leaves update sessions and sessions without a folder by their title", () => {
    const labels = sessionLabels([session(1, { kind: "update" }), session(2, { cwd: "" })], nameOf);
    expect(labels.get(1)?.primary).toBe("Claude Code");
    expect(labels.get(2)?.primary).toBe("Claude Code");
  });
});

describe("statusSubject", () => {
  const byFolder = { primary: "hangar", secondary: "Claude Code", byFolder: true };
  const ownName = { primary: "Review", secondary: "hangar", byFolder: false };

  it("names the program the folder-first title moved out", () => {
    expect(statusSubject(byFolder, "Claude Code", "Claude Code")).toBe("Claude Code");
    // Twins keep their numbered title, so the two stay apart.
    const twin = { ...byFolder, secondary: "Claude Code (2)" };
    expect(statusSubject(twin, "Claude Code", "Claude Code (2)")).toBe("Claude Code (2)");
  });

  it("names the program next to a name of its own", () => {
    expect(statusSubject(ownName, "Codex CLI", "Review")).toBe("Codex CLI");
    expect(statusSubject(null, "PowerShell 7", "feature/x")).toBe("PowerShell 7");
  });

  it("falls back to the title for an unknown program", () => {
    expect(statusSubject(null, undefined, "Old agent")).toBe("Old agent");
  });
});

describe("detailPlace", () => {
  it("keeps the folder even when it already is the title", () => {
    expect(detailPlace({ primary: "hangar", secondary: "Claude Code", byFolder: true }, "x")).toBe(
      "hangar",
    );
  });

  it("has no place without a folder", () => {
    expect(detailPlace(null, "")).toBeNull();
  });

  it("keeps the folder next to a name of its own and in worktree rows", () => {
    expect(detailPlace({ primary: "Review", secondary: "hangar", byFolder: false }, "x")).toBe(
      "hangar",
    );
    expect(detailPlace(null, "hangar")).toBe("hangar");
  });
});

describe("sessionNameIn", () => {
  const program = (id: string) => (id === "claude" ? "Claude Code" : undefined);
  const row = (id: number, title: string, cwd: string) => ({ id, title, cwd, profileId: "claude" });

  it("says both places of the row in one line, and nothing for a session that is gone", () => {
    const sessions = [
      row(1, "Claude Code", "E:\\Work\\hangar"),
      row(2, "Claude Code (4)", "E:\\Work\\hangar-note"),
      row(3, "Claude Code (5)", "E:\\Work\\hangar"),
      row(4, "Review", "E:\\Work\\site"),
      { ...row(5, "site/fix-login", "E:\\Work\\site-fix"), worktree: {} },
    ];
    expect(sessionNameIn(sessions, 2, program)).toBe("hangar-note · Claude Code");
    expect(sessionNameIn(sessions, 3, program)).toBe("hangar · Claude Code (5)");
    expect(sessionNameIn(sessions, 4, program)).toBe("site · Review");
    expect(sessionNameIn(sessions, 5, program)).toBe("site/fix-login");
    expect(sessionNameIn(sessions, 9, program)).toBeUndefined();
  });
});
