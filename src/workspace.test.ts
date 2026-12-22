import { describe, expect, it } from "vitest";

import { MAX_QUEUED_CHARS } from "./messageQueue";
import {
  buildWorkspace,
  EMPTY_WORKSPACE,
  isSessionKey,
  mergeWorkspace,
  newSessionKey,
  parseWorkspace,
  queuedMessagesOf,
  queuedStartsOf,
  restorable,
  sameWorkspace,
  scrollbackDue,
  trimScrollback,
  utf8Length,
  withQueuedMessages,
} from "./workspace";

const A = "0f8fad5b-d9cb-469f-a165-70867728950e";
const B = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const C = "16fd2706-8baf-433b-82eb-8c7fada847da";

const entry = (key: string, title = "Claude Code") => ({
  key,
  profileId: "claude",
  cwd: "C:\\Users\\x\\project",
  title,
});

describe("session keys", () => {
  it("are UUIDs in upper or lower case", () => {
    expect(isSessionKey(A)).toBe(true);
    expect(isSessionKey(A.toUpperCase())).toBe(true);
    expect(isSessionKey("..\\x")).toBe(false);
    expect(isSessionKey(42)).toBe(false);
    expect(isSessionKey(newSessionKey())).toBe(true);
  });
});

describe("buildWorkspace", () => {
  it("numbers in sidebar order and remembers the active session", () => {
    const workspace = buildWorkspace([entry(B, "b"), entry(A, "a")], A);
    expect(workspace).toEqual({
      version: 1,
      sessions: [
        {
          ...entry(B, "b"),
          order: 0,
          color: null,
          emoji: null,
          worktree: null,
          cliSessionId: null,
          subAgent: null,
          queuedMessage: null,
        },
        {
          ...entry(A, "a"),
          order: 1,
          color: null,
          emoji: null,
          worktree: null,
          cliSessionId: null,
          subAgent: null,
          queuedMessage: null,
        },
      ],
      activeKey: A,
    });
  });

  it("remembers no update sessions, not even as the active one", () => {
    const workspace = buildWorkspace(
      [
        { ...entry(A, "Claude Code"), kind: "agent" as const },
        { ...entry(B, "Update: Claude Code"), kind: "update" as const },
        entry(C, "no kind"),
      ],
      B,
    );
    expect(workspace.sessions.map((s) => s.key)).toEqual([A, C]);
    expect(workspace.sessions.map((s) => s.order)).toEqual([0, 1]);
    expect(workspace.activeKey).toBeNull();
    // Only what the backend knows is saved: no `kind` field.
    expect(Object.keys(workspace.sessions[0] ?? {}).sort()).toEqual([
      "cliSessionId",
      "color",
      "cwd",
      "emoji",
      "key",
      "order",
      "profileId",
      "queuedMessage",
      "subAgent",
      "title",
      "worktree",
    ]);
    expect(restorable({ kind: "update" })).toBe(false);
    expect(restorable({ kind: "agent" })).toBe(true);
    expect(restorable({})).toBe(true);
  });

  it("keeps a valid sub-agent name and drops any other", () => {
    const workspace = buildWorkspace(
      [
        { ...entry(A), subAgent: "backend" },
        { ...entry(B), subAgent: "Big Name" },
        { ...entry(C), subAgent: null },
      ],
      null,
    );
    expect(workspace.sessions.map((s) => s.subAgent)).toEqual(["backend", null, null]);
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0, subAgent: "tester" },
        { ...entry(B), order: 1, subAgent: "a & b" },
        { ...entry(C), order: 2 },
      ],
      activeKey: null,
    });
    expect(parsed?.sessions.map((s) => s.subAgent)).toEqual(["tester", null, null]);
  });

  it("keeps a valid model choice, and writes no field without one", () => {
    const opus = { source: "provider", id: "opus" } as const;
    const workspace = buildWorkspace(
      [
        { ...entry(A), model: opus },
        { ...entry(B), model: { source: "ollama", id: "-rm" } },
        { ...entry(C), model: null },
      ],
      null,
    );
    expect(workspace.sessions[0]?.model).toEqual(opus);
    // The backend refuses fields it does not know: no choice means no field at all.
    expect(workspace.sessions[1]).not.toHaveProperty("model");
    expect(workspace.sessions[2]).not.toHaveProperty("model");
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0, model: { source: "lmstudio", id: "qwen/qwen3-8b" } },
        { ...entry(B), order: 1, model: { source: "cloud", id: "x" } },
      ],
      activeKey: null,
    });
    expect(parsed?.sessions.map((s) => s.model ?? null)).toEqual([
      { source: "lmstudio", id: "qwen/qwen3-8b" },
      null,
    ]);
  });

  it("writes the queued message as it is queued, blank as null", () => {
    const workspace = buildWorkspace(
      [
        { ...entry(A), queuedMessage: "run the tests\n\n" },
        { ...entry(B), queuedMessage: " \n " },
        { ...entry(C), queuedMessage: "x".repeat(MAX_QUEUED_CHARS + 5) },
      ],
      null,
    );
    expect(workspace.sessions.map((s) => s.queuedMessage)).toEqual([
      "run the tests",
      null,
      "x".repeat(MAX_QUEUED_CHARS),
    ]);
    expect(queuedMessagesOf(workspace)).toEqual(
      new Map([
        [A, "run the tests"],
        [C, "x".repeat(MAX_QUEUED_CHARS)],
      ]),
    );
  });

  it("reads the queued message back, and older files without one", () => {
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0, queuedMessage: "commit then" },
        { ...entry(B), order: 1, queuedMessage: 42 },
        { ...entry(C), order: 2 },
      ],
      activeKey: null,
    });
    expect(parsed?.sessions.map((s) => s.queuedMessage)).toEqual(["commit then", null, null]);
    // Round trip: what is written reads back the same.
    expect(parsed && parseWorkspace(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("fills in older messages only where the workspace has none", () => {
    const current = buildWorkspace(
      [{ ...entry(A), queuedMessage: "mine" }, entry(B), entry(C)],
      null,
    );
    const filled = withQueuedMessages(current, {
      [A]: "old",
      [B.toUpperCase()]: "go\n",
      [C]: "  ",
      "16fd2706-0000-433b-82eb-8c7fada847da": "nobody's",
    });
    expect(filled.sessions.map((s) => s.queuedMessage)).toEqual(["mine", "go", null]);
    expect(withQueuedMessages(current, { [A]: "old" })).toBe(current);
  });

  it("leaves out invalid and duplicate entries instead of dropping everything", () => {
    const workspace = buildWorkspace(
      [
        entry("broken"),
        entry(A),
        entry(A.toUpperCase()),
        { ...entry(B), profileId: " " },
        entry(C),
      ],
      B,
    );
    expect(workspace.sessions.map((s) => [s.key, s.order])).toEqual([
      [A, 0],
      [C, 1],
    ]);
    // The active session is gone: no active one rather than an invalid one.
    expect(workspace.activeKey).toBeNull();
  });

  it("writes keys in lower case, as the backend stores them", () => {
    const workspace = buildWorkspace([entry(A.toUpperCase())], A.toUpperCase());
    expect(workspace.sessions[0]?.key).toBe(A);
    expect(workspace.activeKey).toBe(A);
  });
});

describe("conversation id", () => {
  const X = "9b2c7e1a-0d4f-4c3b-8a6e-5f1d2c3b4a59";
  const Y = "e3a1c2b4-5d6f-4a7b-9c8d-0e1f2a3b4c5d";

  it("is saved in lower case per session", () => {
    const workspace = buildWorkspace(
      [
        { ...entry(A), cliSessionId: X.toUpperCase() },
        { ...entry(B), cliSessionId: Y },
        { ...entry(C), cliSessionId: null },
      ],
      null,
    );
    expect(workspace.sessions.map((s) => s.cliSessionId)).toEqual([X, Y, null]);
  });

  it("is left out when invalid or already taken, so the backend accepts the workspace", () => {
    const workspace = buildWorkspace(
      [
        { ...entry(A), cliSessionId: X },
        { ...entry(B), cliSessionId: X.toUpperCase() },
        { ...entry(C), cliSessionId: "--resume" },
      ],
      null,
    );
    // Every session stays; only the second one starts a fresh conversation on restore.
    expect(workspace.sessions.map((s) => [s.key, s.cliSessionId])).toEqual([
      [A, X],
      [B, null],
      [C, null],
    ]);
  });

  it("is restored, and older files without it still load", () => {
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0, cliSessionId: X },
        { ...entry(B), order: 1 },
        { ...entry(C), order: 2, cliSessionId: 7 },
      ],
      activeKey: null,
    });
    expect(parsed?.sessions.map((s) => [s.key, s.cliSessionId])).toEqual([
      [A, X],
      [B, null],
      [C, null],
    ]);
  });

  it("survives a merge after a reload without turning into a duplicate", () => {
    const remembered = buildWorkspace([{ ...entry(A), cliSessionId: X }], null);
    const current = buildWorkspace([{ ...entry(B), cliSessionId: X }], B);
    const merged = mergeWorkspace(current, remembered);
    expect(merged.sessions.map((s) => [s.key, s.cliSessionId])).toEqual([
      [A, X],
      [B, null],
    ]);
  });
});

describe("session marker", () => {
  it("is saved with color in lowercase and a valid emoji", () => {
    const workspace = buildWorkspace(
      [
        { ...entry(A), color: "#E5534B", emoji: "\u{1F680}" },
        { ...entry(B), color: "red", emoji: "" },
        { ...entry(C), color: null, emoji: "\u{1F600}".repeat(5) },
      ],
      null,
    );
    expect(workspace.sessions.map((s) => [s.color, s.emoji])).toEqual([
      ["#e5534b", "\u{1F680}"],
      [null, null],
      [null, null],
    ]);
  });

  it("is restored, and older files without it still load", () => {
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0, color: "#46A758", emoji: "\u{2B50}", worktree: null },
        { ...entry(B), order: 1 },
        { ...entry(C), order: 2, color: 5, emoji: "a\nb" },
      ],
      activeKey: null,
    });
    expect(parsed?.sessions.map((s) => [s.key, s.color, s.emoji])).toEqual([
      [A, "#46a758", "\u{2B50}"],
      [B, null, null],
      [C, null, null],
    ]);
  });
});

describe("worktree", () => {
  const worktree = {
    path: "/home/x/.local/share/hangar/worktrees/project-1a2b3c4d/claude-code-a1b2c3",
    branch: "hangar/claude-code-a1b2c3",
    repoRoot: "/home/x/project",
  };

  it("is saved with the session and comes back on restore", () => {
    const workspace = buildWorkspace([{ ...entry(A), worktree }, entry(B)], null);
    expect(workspace.sessions.map((s) => s.worktree)).toEqual([worktree, null]);
    const parsed = parseWorkspace(JSON.parse(JSON.stringify(workspace)));
    expect(parsed?.sessions[0]?.worktree).toEqual(worktree);
  });

  it("drops a malformed worktree but keeps the session", () => {
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0, worktree: { ...worktree, branch: "main" } },
        { ...entry(B), order: 1, worktree: { path: 5 } },
      ],
      activeKey: null,
    });
    expect(parsed?.sessions.map((s) => [s.key, s.worktree])).toEqual([
      [A, null],
      [B, null],
    ]);
  });
});

describe("parseWorkspace", () => {
  it("reads the saved state and sorts by order", () => {
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(B, "b"), order: 5 },
        { ...entry(A, "a"), order: 2 },
      ],
      activeKey: B,
    });
    expect(parsed?.sessions.map((s) => [s.title, s.order])).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
    expect(parsed?.activeKey).toBe(B);
  });

  it("returns null for missing or foreign content", () => {
    expect(parseWorkspace(null)).toBeNull();
    expect(parseWorkspace("x")).toBeNull();
    expect(parseWorkspace([])).toBeNull();
    expect(parseWorkspace({ version: 2, sessions: [] })).toBeNull();
    expect(parseWorkspace({ version: 1 })).toBeNull();
  });

  it("skips broken entries and an unknown active session", () => {
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0 },
        { ...entry(B), order: -1 },
        { key: C, profileId: "claude", cwd: 3, title: "x", order: 1 },
        "nonsense",
      ],
      activeKey: C,
    });
    expect(parsed?.sessions.map((s) => s.key)).toEqual([A]);
    expect(parsed?.activeKey).toBeNull();
  });

  it("survives a round trip unchanged", () => {
    const workspace = buildWorkspace([entry(A), entry(B)], B);
    const parsed = parseWorkspace(JSON.parse(JSON.stringify(workspace)));
    expect(parsed && sameWorkspace(parsed, workspace)).toBe(true);
    expect(sameWorkspace(EMPTY_WORKSPACE, workspace)).toBe(false);
  });
});

describe("recap", () => {
  const recap = {
    task: { kind: "shown", text: "fix the marker" },
    question: "permission",
    tests: { tool: "vitest", verdict: "failed", failed: 1, passed: 9, at: 1_764_000_000_000 },
  } as const;

  it("is saved with its session and read back after a restart", () => {
    const workspace = buildWorkspace([{ ...entry(A), recap }, entry(B)], A);
    expect(workspace.sessions[0]?.recap).toEqual(recap);
    expect(workspace.sessions[1] && "recap" in workspace.sessions[1]).toBe(false);
    const parsed = parseWorkspace(JSON.parse(JSON.stringify(workspace)));
    expect(parsed?.sessions[0]?.recap).toEqual(recap);
  });

  it("costs only the broken part, never the session, and is missing in older files", () => {
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0, recap: { ...recap, tests: { ...recap.tests, tool: "mocha" } } },
        { ...entry(B), order: 1, recap: "where" },
        { ...entry(C), order: 2 },
      ],
      activeKey: null,
    });
    expect(parsed?.sessions.map((s) => s.key)).toEqual([A, B, C]);
    expect(parsed?.sessions[0]?.recap).toEqual({ task: recap.task, question: "permission" });
    expect(parsed?.sessions[1]?.recap).toBeUndefined();
    expect(parsed?.sessions[2]?.recap).toBeUndefined();
  });
});

describe("mergeWorkspace", () => {
  it("keeps the remembered state after reloading and appends new sessions", () => {
    const remembered = buildWorkspace([entry(A, "old 1"), entry(B, "old 2")], B);
    const current = buildWorkspace([entry(C, "new")], C);
    const merged = mergeWorkspace(current, remembered);
    expect(merged.sessions.map((s) => [s.key, s.order])).toEqual([
      [A, 0],
      [B, 1],
      [C, 2],
    ]);
    expect(merged.activeKey).toBe(C);
  });

  it("takes the remembered active session while no new one is open", () => {
    const remembered = buildWorkspace([entry(A), entry(B)], B);
    expect(mergeWorkspace(EMPTY_WORKSPACE, remembered)).toEqual(remembered);
  });

  it("duplicates no session and changes nothing without a remembered state", () => {
    const remembered = buildWorkspace([entry(A, "remembered")], A);
    const current = buildWorkspace([entry(A, "current"), entry(B)], null);
    const merged = mergeWorkspace(current, remembered);
    expect(merged.sessions.map((s) => s.key)).toEqual([A, B]);
    expect(merged.sessions[0]?.title).toBe("remembered");
    expect(mergeWorkspace(current, null)).toBe(current);
    expect(mergeWorkspace(current, EMPTY_WORKSPACE)).toBe(current);
  });
});

describe("scrollbackDue", () => {
  it("saves only changed sessions after enough quiet", () => {
    expect(scrollbackDue({ dirty: false, lastOutputAt: 0 }, 10_000, 1500, false)).toBe(false);
    expect(scrollbackDue({ dirty: true, lastOutputAt: 9000 }, 10_000, 1500, false)).toBe(false);
    expect(scrollbackDue({ dirty: true, lastOutputAt: 8500 }, 10_000, 1500, false)).toBe(true);
  });

  it("takes every changed session when quitting", () => {
    expect(scrollbackDue({ dirty: true, lastOutputAt: 10_000 }, 10_000, 1500, true)).toBe(true);
    expect(scrollbackDue({ dirty: false, lastOutputAt: 0 }, 10_000, 1500, true)).toBe(false);
  });
});

describe("trimScrollback", () => {
  it("keeps short scrollback unchanged", () => {
    expect(trimScrollback("a\r\nb", 100)).toBe("a\r\nb");
  });

  it("trims from the front at line ends and resets the colors", () => {
    const text = ["one", "two", "three", "four"].join("\r\n");
    const trimmed = trimScrollback(text, 16);
    expect(trimmed).toBe("\x1b[0mthree\r\nfour");
    expect(utf8Length(trimmed)).toBeLessThanOrEqual(16);
  });

  it("counts bytes, not characters", () => {
    const text = `${"ä".repeat(10)}\nok`;
    // 20 bytes for the umlauts: does not fit in 12, so only the last line remains.
    expect(trimScrollback(text, 12)).toBe("\x1b[0mok");
  });

  it("returns empty when even the last line is too long", () => {
    expect(trimScrollback("x".repeat(50), 10)).toBe("");
  });
});

describe("queued start time (ADR 0029)", () => {
  const AT = 1_800_000_120_000;

  it("is saved only with a message and a valid time", () => {
    const workspace = buildWorkspace(
      [
        { ...entry(A), queuedMessage: "go on", queuedStartAt: AT },
        { ...entry(B), queuedMessage: null, queuedStartAt: AT },
        { ...entry(C), queuedMessage: "x", queuedStartAt: 1.5 },
      ],
      null,
    );
    expect(workspace.sessions.map((s) => s.queuedStartAt)).toEqual([AT, undefined, undefined]);
    // Left out without one, so the file reads in an older Hangar.
    expect("queuedStartAt" in (workspace.sessions[1] ?? {})).toBe(false);
    expect(queuedStartsOf(workspace)).toEqual(new Map([[A, AT]]));
  });

  it("is read back, and a malformed one only costs the timing", () => {
    const parsed = parseWorkspace({
      version: 1,
      sessions: [
        { ...entry(A), order: 0, queuedMessage: "go on", queuedStartAt: AT },
        { ...entry(B), order: 1, queuedMessage: "keep", queuedStartAt: "soon" },
        { ...entry(C), order: 2, queuedStartAt: AT },
      ],
      activeKey: null,
    });
    expect(parsed?.sessions.map((s) => [s.queuedMessage, s.queuedStartAt])).toEqual([
      ["go on", AT],
      ["keep", undefined],
      [null, undefined],
    ]);
  });
});

describe("pinned sessions (ADR 0042)", () => {
  it("saves the pin only for a pinned session", () => {
    const workspace = buildWorkspace(
      [
        { ...entry(A), pinned: true },
        { ...entry(B), pinned: false },
        { ...entry(C), pinned: null },
      ],
      null,
    );
    expect(workspace.sessions[0]?.pinned).toBe(true);
    expect(workspace.sessions[1]).not.toHaveProperty("pinned");
    expect(workspace.sessions[2]).not.toHaveProperty("pinned");
  });

  it("reads the pin back and ignores anything but true", () => {
    const raw = {
      version: 1,
      activeKey: null,
      sessions: [
        { ...entry(A), order: 0, pinned: true },
        { ...entry(B), order: 1, pinned: "yes" },
        { ...entry(C), order: 2 },
      ],
    };
    const parsed = parseWorkspace(raw);
    expect(parsed?.sessions.map((s) => s.pinned)).toEqual([true, undefined, undefined]);
  });

  it("survives a round trip through JSON", () => {
    const saved = buildWorkspace([{ ...entry(A), pinned: true }, entry(B)], A);
    const again = parseWorkspace(JSON.parse(JSON.stringify(saved)));
    expect(again).toEqual(saved);
  });

  it("counts a changed pin as a changed workspace", () => {
    const plain = buildWorkspace([entry(A)], null);
    const pinned = buildWorkspace([{ ...entry(A), pinned: true }], null);
    expect(sameWorkspace(plain, pinned)).toBe(false);
  });
});

describe("marker icon (ADR 0042)", () => {
  it("saves the icon only when there is one", () => {
    const workspace = buildWorkspace(
      [{ ...entry(A), icon: "rocket" }, entry(B), { ...entry(C), icon: "nope" }],
      null,
    );
    expect(workspace.sessions[0]?.icon).toBe("rocket");
    expect(workspace.sessions[1]).not.toHaveProperty("icon");
    // An id this version does not know is not written.
    expect(workspace.sessions[2]).not.toHaveProperty("icon");
  });

  it("reads old files without an icon and drops an unknown or odd one, keeping the session", () => {
    const parsed = parseWorkspace({
      version: 1,
      activeKey: null,
      sessions: [
        { ...entry(A), order: 0, icon: "bolt" },
        { ...entry(B), order: 1, icon: "from-a-newer-version" },
        { ...entry(C), order: 2, icon: 3 },
        { ...entry("16fd2706-8baf-433b-82eb-8c7fada847db"), order: 3 },
      ],
    });
    expect(parsed?.sessions.map((s) => s.icon)).toEqual(["bolt", undefined, undefined, undefined]);
    expect(parsed?.sessions).toHaveLength(4);
  });
});

describe("a program that left the catalog", () => {
  it("keeps its saved session, which the window then reports as unknown", () => {
    const saved = buildWorkspace([{ ...entry(A, "Codebuff"), profileId: "codebuff" }], A);
    const loaded = parseWorkspace(JSON.parse(JSON.stringify(saved)));
    expect(loaded?.sessions.map((session) => session.profileId)).toEqual(["codebuff"]);
  });
});
