import { describe, expect, it } from "vitest";

import {
  foldedMembers,
  grownLinkGroups,
  LINK_BOX_PREFIX,
  linkBoxKey,
  linkBoxSummary,
  linkGroupSnapshot,
  linkRailEdges,
  linkRuns,
  membersToGather,
  runRowsShown,
  treeEndRow,
  type RailRow,
} from "./linkBoxes";
import type { LinkGroup, LinkMark } from "./links";

function mark(group: number, color: number, name: string, braked = false): LinkMark {
  return { group, color, name, braked, lead: false };
}

const row = (id: number) => ({ id });

function group(id: number, sessions: number[]): LinkGroup {
  return {
    id,
    color: 0,
    askFirst: false,
    braked: false,
    brake: "none",
    budgetLeft: 20,
    budget: 20,
    pendingIntroductions: [],
    members: sessions.map((session) => ({
      session,
      name: `m${String(session)}`,
      role: "member",
    })),
  };
}

describe("pulling members together", () => {
  it("names groups that are new or gained a member, not those that shrank or stayed", () => {
    const before = linkGroupSnapshot([group(1, [1, 2, 3]), group(2, [4, 5])]);
    const now = [group(1, [1, 2]), group(2, [4, 5, 6]), group(3, [7, 8])];
    expect(grownLinkGroups(before, now).map((g) => g.id)).toEqual([2, 3]);
    expect(grownLinkGroups(before, [group(1, [1, 2, 3])])).toEqual([]);
  });

  it("only remembers the first state it reads, then gathers what forms or grows", () => {
    const first = membersToGather(null, [group(1, [3, 1])]);
    expect(first.gather).toEqual([]);
    expect(first.seen.get(1)).toEqual(new Set([1, 3]));
    const grown = membersToGather(first.seen, [group(1, [3, 1, 5]), group(2, [6, 7])]);
    expect(grown.gather).toEqual([
      [3, 1, 5],
      [6, 7],
    ]);
    expect(membersToGather(grown.seen, [group(1, [3, 1])]).gather).toEqual([]);
  });
});

describe("foldedMembers", () => {
  it("names the members of every group whose boxes are folded", () => {
    const marks = new Map([
      [1, mark(7, 2, "app")],
      [2, mark(7, 2, "web")],
      [3, mark(8, 1, "api")],
      [4, mark(8, 1, "ui")],
    ]);
    const closed = linkBoxKey(["app", "web"]);
    expect(foldedMembers(marks, (key) => key !== closed)).toEqual(new Set([1, 2]));
    expect(foldedMembers(marks, () => true).size).toBe(0);
  });
});

describe("linkRuns", () => {
  it("puts members that follow each other in one box, the other rows on their own", () => {
    const marks = new Map([
      [2, mark(7, 2, "app")],
      [3, mark(7, 2, "web")],
      [4, mark(7, 2, "docs")],
    ]);
    const runs = linkRuns([row(1), row(2), row(3), row(4), row(5)], marks);
    expect(runs).toEqual([
      { kind: "row", row: row(1) },
      {
        kind: "box",
        group: 7,
        color: 2,
        braked: false,
        members: 3,
        key: linkBoxKey(["app", "web", "docs"]),
        rows: [row(2), row(3), row(4)],
      },
      { kind: "row", row: row(5) },
    ]);
  });

  it("gives every run of a group split by another row a box of its own, the list's order kept", () => {
    const marks = new Map([
      [1, mark(7, 2, "app")],
      [3, mark(7, 2, "web")],
    ]);
    const runs = linkRuns([row(1), row(2), row(3)], marks);
    expect(runs.map((run) => run.kind)).toEqual(["box", "row", "box"]);
    // Both boxes name the whole group and fold together.
    const [first, , last] = runs;
    expect(first).toMatchObject({ members: 2, rows: [row(1)] });
    expect(last).toMatchObject({ members: 2, rows: [row(3)] });
    expect(first?.kind === "box" && last?.kind === "box" && first.key === last.key).toBe(true);
  });

  it("starts a new box where the next member belongs to another group", () => {
    const marks = new Map([
      [1, mark(7, 2, "app")],
      [2, mark(8, 4, "api", true)],
      [3, mark(8, 4, "ui", true)],
    ]);
    const runs = linkRuns([row(1), row(2), row(3)], marks);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ kind: "box", group: 8, color: 4, braked: true });
    expect(runs[1]?.kind === "box" ? runs[1].rows : []).toEqual([row(2), row(3)]);
  });

  it("counts members that this sidebar group does not show", () => {
    const marks = new Map([
      [1, mark(7, 2, "app")],
      [9, mark(7, 2, "web")],
    ]);
    expect(linkRuns([row(1)], marks)[0]).toMatchObject({ kind: "box", members: 2 });
  });

  it("leaves every row on its own without groups", () => {
    expect(linkRuns([row(1), row(2)], new Map())).toEqual([
      { kind: "row", row: row(1) },
      { kind: "row", row: row(2) },
    ]);
  });
});

describe("runRowsShown", () => {
  it("drops the rows of a folded box and keeps the rest in order", () => {
    const marks = new Map([
      [2, mark(7, 2, "app")],
      [3, mark(7, 2, "web")],
    ]);
    const runs = linkRuns([row(1), row(2), row(3), row(4)], marks);
    const key = linkBoxKey(["app", "web"]);
    expect(runRowsShown(runs, () => true)).toEqual([row(1), row(2), row(3), row(4)]);
    expect(runRowsShown(runs, (other) => other !== key)).toEqual([row(1), row(4)]);
  });
});

describe("treeEndRow", () => {
  const marks = new Map([
    [2, mark(7, 2, "app")],
    [3, mark(7, 2, "web")],
  ]);
  const key = linkBoxKey(["app", "web"]);

  it("ends the guide at the last row, also inside an open box", () => {
    expect(treeEndRow(linkRuns([row(1), row(2), row(3), row(4)], marks), () => true)).toBe(4);
    expect(treeEndRow(linkRuns([row(1), row(2), row(3)], marks), () => true)).toBe(3);
  });

  it("ends it at no row when a folded box comes last, and past a folded box in the middle", () => {
    const open = (other: string) => other !== key;
    expect(treeEndRow(linkRuns([row(1), row(2), row(3)], marks), open)).toBeNull();
    expect(treeEndRow(linkRuns([row(2), row(3), row(4)], marks), open)).toBe(4);
    expect(treeEndRow([], open)).toBeNull();
  });
});

describe("linkBoxKey", () => {
  it("names the group by its members, in any order, short and apart from the sidebar groups", () => {
    const key = linkBoxKey(["web", "app"]);
    expect(key).toBe(linkBoxKey(["app", "web"]));
    expect(key).toMatch(new RegExp(`^${LINK_BOX_PREFIX}[0-9a-f]{8}$`));
    expect(linkBoxKey(["app", "web", "docs"])).not.toBe(key);
    // Names are joined with a character no member name holds.
    expect(linkBoxKey(["a", "bc"])).not.toBe(linkBoxKey(["ab", "c"]));
  });
});

describe("linkBoxSummary", () => {
  it("counts waiting and working sessions, waiting messages and the session on screen", () => {
    const facts = new Map([
      [1, { waiting: true, working: false, messages: 2 }],
      [2, { waiting: false, working: true, messages: 0 }],
      [3, { waiting: false, working: true, messages: 1 }],
      [4, { waiting: false, working: false, messages: 0 }],
    ]);
    const of = (id: number) => facts.get(id) ?? { waiting: false, working: false, messages: 0 };
    expect(linkBoxSummary([1, 2, 3, 4], of, 4)).toEqual({
      waiting: 1,
      working: 2,
      messages: 3,
      holdsActive: true,
    });
    expect(linkBoxSummary([1, 2], of, 4).holdsActive).toBe(false);
    expect(linkBoxSummary([], of, null)).toEqual({
      waiting: 0,
      working: 0,
      messages: 0,
      holdsActive: false,
    });
  });

  it("counts a session that waits once, as waiting", () => {
    const both = () => ({ waiting: true, working: true, messages: 0 });
    expect(linkBoxSummary([1], both, null)).toMatchObject({ waiting: 1, working: 0 });
  });
});

describe("linkRailEdges", () => {
  function rows(...entries: [number, string][]): RailRow[] {
    return entries.map(([id, section]) => ({ id, section }));
  }

  it("joins members that follow each other into one edge", () => {
    const marks = new Map([
      [1, mark(7, 2, "a")],
      [2, mark(7, 2, "b")],
      [3, mark(7, 2, "c")],
    ]);
    const edges = linkRailEdges(rows([1, "x"], [2, "x"], [3, "x"], [4, "x"]), marks);
    expect(edges.get(1)).toEqual({ color: 2, braked: false, first: true, last: false });
    expect(edges.get(2)).toMatchObject({ first: false, last: false });
    expect(edges.get(3)).toMatchObject({ first: false, last: true });
    expect(edges.has(4)).toBe(false);
  });

  it("splits at a row that is no member and at a sidebar group's end", () => {
    const marks = new Map([
      [1, mark(7, 2, "a")],
      [3, mark(7, 2, "b")],
      [4, mark(7, 2, "c", true)],
    ]);
    const edges = linkRailEdges(rows([1, "x"], [2, "x"], [3, "x"], [4, "y"]), marks);
    expect(edges.get(1)).toMatchObject({ first: true, last: true });
    expect(edges.get(3)).toMatchObject({ first: true, last: true });
    expect(edges.get(4)).toMatchObject({ first: true, last: true, braked: true });
  });

  it("marks nothing without groups", () => {
    expect(linkRailEdges(rows([1, "x"]), new Map()).size).toBe(0);
  });
});
