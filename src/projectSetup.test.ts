import { describe, expect, it } from "vitest";

import {
  choicesFor,
  DISMISSED_LIMIT,
  initialChoice,
  loadDismissed,
  offerReview,
  offerSetup,
  parseOutcomes,
  parsePlan,
  parseReview,
  parseStatus,
  SETUP_DISMISSED_KEY,
  setupFolder,
  withDismissed,
  withDismissedReview,
} from "./projectSetup";

const plan = {
  root: "C:\\src\\shop",
  setUp: false,
  found: [],
  project: "shop",
  kinds: ["node"],
  checks: [{ kind: "node", command: "pnpm run lint", source: "package.json" }],
  roles: ["hangar-developer"],
  files: [
    { path: "HANGAR.md", action: "create", preview: "# shop\n", fingerprint: "a" },
    { path: "docs/notes.md", action: "append", preview: "## More\n", fingerprint: "b" },
    { path: "AGENTS.md", action: "unchanged", preview: "", fingerprint: "c" },
    { path: "x/y.md", action: "blocked", reason: "link", preview: "", fingerprint: "d" },
  ],
  template: { custom: false, problem: null },
};

describe("projectSetup", () => {
  it("reads the plan and refuses anything malformed", () => {
    const parsed = parsePlan(plan);
    expect(parsed?.files.map((file) => file.action)).toEqual([
      "create",
      "append",
      "unchanged",
      "blocked",
    ]);
    expect(parsed?.checks[0]?.command).toBe("pnpm run lint");
    expect(parsePlan({ ...plan, kinds: ["cobol"] })).toBeNull();
    expect(parsePlan({ ...plan, files: [{ path: "a", action: "wipe" }] })).toBeNull();
    expect(
      parsePlan({
        ...plan,
        files: [{ path: "a", action: "blocked", reason: "x", preview: "", fingerprint: "" }],
      }),
    ).toBeNull();
    expect(parsePlan({ ...plan, template: { custom: "yes", problem: null } })).toBeNull();
    expect(parsePlan(null)).toBeNull();
    expect(parseStatus({ root: "/r", setUp: true, found: ["CLAUDE.md"] })).toEqual({
      root: "/r",
      setUp: true,
      found: ["CLAUDE.md"],
      instructions: null,
    });
    expect(parseStatus({ root: "/r", setUp: "no", found: [] })).toBeNull();
    const file = { path: "/r/HANGAR.md", fingerprint: "ab", allowed: false };
    expect(parseStatus({ root: "/r", setUp: true, found: [], instructions: file })).toEqual({
      root: "/r",
      setUp: true,
      found: [],
      instructions: file,
    });
    expect(
      parseStatus({ root: "/r", setUp: true, found: [], instructions: { path: "/r/HANGAR.md" } }),
    ).toBeNull();
    expect(
      parseReview({ ...file, text: "Use tabs.", hidden: null, nestedComments: false }),
    ).toEqual({
      ...file,
      text: "Use tabs.",
      hidden: null,
      nestedComments: false,
    });
    expect(
      parseReview({ ...file, text: "x", hidden: "U+200B", nestedComments: false })?.hidden,
    ).toBe("U+200B");
    expect(parseReview({ ...file, text: "x", hidden: 1, nestedComments: false })).toBeNull();
    expect(parseReview({ ...file, text: "x", hidden: null })).toBeNull();
    expect(parseReview(file)).toBeNull();
  });

  it("offers to read a project's HANGAR.md until it is passed on or this text is closed", () => {
    const status = {
      root: "C:\\src\\shop",
      setUp: true,
      found: ["HANGAR.md"],
      instructions: { path: "C:\\src\\shop\\HANGAR.md", fingerprint: "f1", allowed: false },
    };
    expect(offerReview(undefined, [])).toBe(false);
    expect(offerReview({ ...status, instructions: null }, [])).toBe(false);
    expect(offerReview(status, [])).toBe(true);
    expect(
      offerReview({ ...status, instructions: { ...status.instructions, allowed: true } }, []),
    ).toBe(false);
    // Closed for this text only: a changed file is offered again.
    const closed = withDismissedReview([], status);
    expect(offerReview(status, closed)).toBe(false);
    const changed = { ...status, instructions: { ...status.instructions, fingerprint: "f2" } };
    expect(offerReview(changed, closed)).toBe(true);
    // Closing the setup offer of the folder does not close the review.
    expect(offerReview(status, withDismissed([], "C:\\src\\shop"))).toBe(true);
  });

  it("chooses new files only; additions need a tick, other rows never go out", () => {
    const parsed = parsePlan(plan);
    if (parsed === null) throw new Error("plan");
    const chosen = initialChoice(parsed);
    expect([...chosen]).toEqual(["HANGAR.md"]);
    expect(choicesFor(parsed, chosen)).toEqual([{ path: "HANGAR.md", fingerprint: "a" }]);
    const all = new Set(["HANGAR.md", "docs/notes.md", "AGENTS.md", "x/y.md"]);
    expect(choicesFor(parsed, all).map((choice) => choice.path)).toEqual([
      "HANGAR.md",
      "docs/notes.md",
    ]);
  });

  it("reads what was written", () => {
    expect(
      parseOutcomes([
        { path: "HANGAR.md", result: "created" },
        { path: "b", result: "failed", reason: "exists" },
      ]),
    ).toEqual([
      { path: "HANGAR.md", result: "created" },
      { path: "b", result: "failed", reason: "exists" },
    ]);
    expect(parseOutcomes([{ path: "a", result: "deleted" }])).toBeNull();
    expect(parseOutcomes("ok")).toBeNull();
  });

  it("sets up a worktree session's repository and only local folders", () => {
    expect(setupFolder({ cwd: "C:\\src\\shop" }, "windows")).toBe("C:\\src\\shop");
    expect(
      setupFolder(
        {
          cwd: "C:\\data\\worktrees\\shop-1\\x",
          worktree: {
            path: "C:\\data\\worktrees\\shop-1\\x",
            branch: "b",
            repoRoot: "C:\\src\\shop",
          },
        },
        "windows",
      ),
    ).toBe("C:\\src\\shop");
    expect(setupFolder({ cwd: "\\\\host\\share" }, "windows")).toBeNull();
    expect(setupFolder({ cwd: "/home/me/shop" }, "linux")).toBe("/home/me/shop");
    expect(setupFolder({ cwd: "relative" }, "linux")).toBeNull();
    expect(setupFolder({ cwd: "/home/me", kind: "update" }, "linux")).toBeNull();
  });

  it("offers once per folder until it is closed there", () => {
    const status = { root: "C:\\src\\shop", setUp: false, found: [], instructions: null };
    expect(offerSetup("C:\\src\\shop\\ui", undefined, [])).toBe(false);
    expect(offerSetup("C:\\src\\shop\\ui", status, [])).toBe(true);
    expect(offerSetup("C:\\src\\shop\\ui", { ...status, setUp: true }, [])).toBe(false);
    // Closed for the repository: no offer in any of its folders.
    const closed = withDismissed([], "C:\\SRC\\Shop\\");
    expect(offerSetup("C:\\src\\shop\\ui", status, closed)).toBe(false);
    expect(offerSetup("C:\\src\\other", { ...status, root: "C:\\src\\other" }, closed)).toBe(true);
  });

  it("keeps the closed offers bounded and survives broken storage", () => {
    let keys: string[] = [];
    for (let index = 0; index < DISMISSED_LIMIT + 5; index++) {
      keys = withDismissed(keys, `/p/${String(index)}`);
    }
    expect(keys).toHaveLength(DISMISSED_LIMIT);
    expect(keys[0]).toBe("/p/5");
    expect(withDismissed(["/a", "/b"], "/a")).toEqual(["/b", "/a"]);
    const storage = (value: string | null) => ({
      getItem: (key: string) => (key === SETUP_DISMISSED_KEY ? value : null),
    });
    expect(loadDismissed(storage('["/a"]'))).toEqual(["/a"]);
    expect(loadDismissed(storage("{broken"))).toEqual([]);
    expect(loadDismissed(storage('[1, "/a"]'))).toEqual([]);
    expect(loadDismissed(null)).toEqual([]);
    expect(
      loadDismissed({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toEqual([]);
  });
});
