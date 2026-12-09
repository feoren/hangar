import { describe, expect, it, vi } from "vitest";

import { EMPTY_LINKS, type LinkState } from "./links";
import { loadStoredWorkStates, saveStoredWorkStates, type WorkStateBackend } from "./mainStore";
import {
  AUTO_LIMIT,
  captureWorkState,
  KEEP_LIMIT,
  linkMembersOf,
  MANUAL_LIMIT,
  MAX_SESSIONS,
  parseWorkStates,
  planLink,
  planRestore,
  rememberable,
  rememberWorkState,
  removeWorkState,
  renameWorkState,
  restoredArrangement,
  SHOW_LIMIT,
  shownWorkStates,
  workStateName,
  type CaptureSession,
  type WorkState,
} from "./workStates";

const ID_A = "0f8fad5b-d9cb-469f-a165-70867728950e";
const ID_B = "1f8fad5b-d9cb-469f-a165-70867728950e";

function open(id: number, cwd: string, extra: Partial<CaptureSession> = {}): CaptureSession {
  return { id, profileId: "claude", cwd, title: `Claude ${String(id)}`, ...extra };
}

function capture(
  sessions: CaptureSession[],
  extra: Partial<Parameters<typeof captureWorkState>[0]> = {},
) {
  return captureWorkState({
    sessions,
    group: null,
    arrangement: null,
    origin: "manual",
    at: 1000,
    ...extra,
  });
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("missing value");
  return value;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("not a record");
  }
  return Object.fromEntries(Object.entries(value));
}

function state(id: string, folders: string[], extra: Partial<WorkState> = {}): WorkState {
  return {
    id,
    origin: "manual",
    savedAt: 1000,
    sessions: folders.map((cwd) => ({
      profileId: "claude",
      cwd,
      title: cwd,
      color: null,
      emoji: null,
      cliSessionId: null,
    })),
    ...extra,
  };
}

describe("captureWorkState", () => {
  it("keeps program, folder, title, marker, model and conversation per session, in tab order", () => {
    const made = capture([
      open(1, "/a", {
        cliSessionId: ID_A,
        marker: { color: "#FF0000", emoji: "x", icon: "rocket" },
        model: { source: "provider", id: "opus", effort: "high" },
      }),
      open(2, "/b"),
    ]);
    expect(made?.sessions.map((s) => s.cwd)).toEqual(["/a", "/b"]);
    expect(made?.sessions[0]).toMatchObject({
      profileId: "claude",
      title: "Claude 1",
      color: "#ff0000",
      emoji: "x",
      icon: "rocket",
      cliSessionId: ID_A,
    });
    expect(made?.sessions[0]?.model).toBeDefined();
    expect(made?.origin).toBe("manual");
    expect(made?.link).toBeUndefined();
  });

  it("leaves out sessions that would not come back, and needs two", () => {
    const sessions = [
      open(1, "/a"),
      open(2, "/b", { kind: "update" }),
      open(3, "/c", { mode: "team" }),
      open(4, "/d", { worktree: {} }),
      open(5, "/e", { subAgent: "backend" }),
    ];
    expect(capture(sessions)).toBeNull();
    expect(rememberable(sessions)).toBe(false);
    expect(capture([...sessions, open(6, "/f")])?.sessions.map((s) => s.cwd)).toEqual(["/a", "/f"]);
  });

  it("keeps at most MAX_SESSIONS and no conversation twice", () => {
    const many = Array.from({ length: MAX_SESSIONS + 3 }, (_, n) => open(n + 1, `/p${String(n)}`));
    expect(capture(many)?.sessions).toHaveLength(MAX_SESSIONS);
    const twice = capture([
      open(1, "/a", { cliSessionId: ID_A }),
      open(2, "/b", { cliSessionId: ID_A }),
    ]);
    expect(twice?.sessions.map((s) => s.cliSessionId)).toEqual([ID_A, null]);
  });

  it("keeps the link group of the sessions it holds, with names, lead and the toggle", () => {
    const group = {
      askFirst: true,
      members: [
        { session: 1, name: "boss", role: "lead" as const },
        { session: 2, name: "web", role: "member" as const },
        { session: 9, name: "gone", role: "member" as const },
      ],
    };
    const made = capture([open(1, "/a"), open(2, "/b"), open(3, "/c")], { group });
    expect(made?.link).toBe(true);
    expect(made?.askFirst).toBe(true);
    expect(made?.sessions.map((s) => s.memberName)).toEqual(["boss", "web", undefined]);
    expect(made?.sessions[0]?.lead).toBe(true);
    // With fewer than two members left there is no group to keep.
    const lone = capture([open(1, "/a"), open(3, "/c")], { group });
    expect(lone?.link).toBeUndefined();
    expect(lone?.sessions.every((s) => s.memberName === undefined)).toBe(true);
  });

  it("keeps the panes by the index of the session in them", () => {
    const made = capture([open(10, "/a"), open(20, "/b"), open(30, "/c")], {
      arrangement: { layout: "pair", slots: [30, 10], focus: 1 },
    });
    expect(made?.arrangement).toEqual({ layout: "pair", zones: [2, 0], focus: 1 });
    // A pane that shows a view or a session that is not kept is empty; the focus moves to a
    // pane with a session.
    const gap = capture([open(10, "/a"), open(20, "/b")], {
      arrangement: { layout: "triple", slots: [null, 99, 20], focus: 0 },
    });
    expect(gap?.arrangement).toEqual({ layout: "triple", zones: [null, null, 1], focus: 2 });
    // Slots that do not fit the layout are not kept.
    const odd = capture([open(10, "/a"), open(20, "/b")], {
      arrangement: { layout: "quad", slots: [10, 20], focus: 0 },
    });
    expect(odd?.arrangement).toBeUndefined();
  });
});

describe("rememberWorkState", () => {
  const draft = (folders: string[], origin: "auto" | "manual" = "manual", at = 2000) => {
    const made = capture(
      folders.map((cwd, n) => open(n + 1, cwd)),
      { origin, at },
    );
    if (made === null) throw new Error("draft");
    return made;
  };

  it("puts the new one first and gives it an id", () => {
    const { list, full } = rememberWorkState([state("state-1", ["/x", "/y"])], draft(["/a", "/b"]));
    expect(full).toBe(false);
    expect(list.map((s) => s.sessions[0]?.cwd)).toEqual(["/a", "/x"]);
    expect(new Set(list.map((s) => s.id)).size).toBe(2);
  });

  it("keeps one entry for the same sessions, with its id and name, and the newer content", () => {
    const old = state("state-7", ["/a", "/b"], { name: "Mine", savedAt: 1 });
    const { list } = rememberWorkState([old], draft(["/b", "/a"], "auto"));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "state-7", name: "Mine", origin: "manual", savedAt: 2000 });
  });

  it("does not keep an automatic entry that an entry holds already, and drops the parts it holds", () => {
    const whole = state("state-1", ["/a", "/b", "/c"], { origin: "auto" });
    expect(rememberWorkState([whole], draft(["/a", "/b"], "auto")).list).toEqual([whole]);
    const part = state("state-2", ["/a", "/b"], { origin: "auto" });
    const mine = state("state-3", ["/a", "/b"], { origin: "manual", name: "x" });
    const { list } = rememberWorkState([part, mine], draft(["/a", "/b", "/c"], "manual"));
    // The automatic part goes, the person's own stays.
    expect(list.map((s) => s.id)).toEqual(["state-4", "state-3"]);
  });

  it("holds at most AUTO_LIMIT automatic entries, the oldest go", () => {
    let list: WorkState[] = [];
    for (let n = 0; n < AUTO_LIMIT + 2; n += 1) {
      list = rememberWorkState(list, draft([`/a${String(n)}`, `/b${String(n)}`], "auto", n)).list;
    }
    expect(list).toHaveLength(AUTO_LIMIT);
    expect(list[0]?.sessions[0]?.cwd).toBe(`/a${String(AUTO_LIMIT + 1)}`);
  });

  it("refuses a new entry of the person when MANUAL_LIMIT are kept, but updates one", () => {
    const manual = Array.from({ length: MANUAL_LIMIT }, (_, n) =>
      state(`state-${String(n + 1)}`, [`/a${String(n)}`, `/b${String(n)}`]),
    );
    const refused = rememberWorkState(manual, draft(["/new1", "/new2"]));
    expect(refused.full).toBe(true);
    expect(refused.list).toEqual(manual);
    const updated = rememberWorkState(manual, draft(["/a3", "/b3"]));
    expect(updated.full).toBe(false);
    expect(updated.list).toHaveLength(MANUAL_LIMIT);
    // An automatic one is still kept next to them.
    expect(rememberWorkState(manual, draft(["/n1", "/n2"], "auto")).list).toHaveLength(
      MANUAL_LIMIT + 1,
    );
  });
});

describe("rename, remove and name", () => {
  const list = [
    state("state-1", ["/work/app", "/work/web", "/work/api"]),
    state("state-2", ["/w/x", "/w/y"]),
  ];

  it("names an entry after its folders until the person names it", () => {
    expect(workStateName(must(list[0]))).toBe("app + web + 1");
    expect(workStateName(must(list[1]))).toBe("x + y");
    const renamed = renameWorkState(list, "state-1", "  Release   week ");
    expect(renamed[0]?.name).toBe("Release week");
    expect(workStateName(must(renamed[0]))).toBe("Release week");
    // A blank name gives the folder names back.
    expect(renameWorkState(renamed, "state-1", "  ")[0]?.name).toBeUndefined();
    expect(renameWorkState(list, "state-9", "x")).toEqual(list);
  });

  it("removes one entry", () => {
    expect(removeWorkState(list, "state-1").map((s) => s.id)).toEqual(["state-2"]);
  });
});

describe("planRestore and shownWorkStates", () => {
  const linked = state("state-1", ["/a", "/b"], { link: true });

  it("uses a session that runs the same conversation or the same program and folder", () => {
    const withConversation = state("state-1", ["/a", "/b"]);
    withConversation.sessions[0] = { ...must(withConversation.sessions[0]), cliSessionId: ID_A };
    const steps = planRestore(withConversation, [
      { id: 7, profileId: "claude", cwd: "/elsewhere", cliSessionId: ID_A },
      { id: 8, profileId: "claude", cwd: "/b/" },
    ]);
    expect(steps.map((step) => step.reuse)).toEqual([7, 8]);
    // One open session is used once.
    expect(
      planRestore(state("state-2", ["/a", "/a"]), [{ id: 1, profileId: "claude", cwd: "/a" }]).map(
        (step) => step.reuse,
      ),
    ).toEqual([1, null]);
  });

  it("resumes the named conversation, the last one where one session runs, else starts afresh", () => {
    const sessions = state("state-1", ["/a", "/b", "/b"]);
    sessions.sessions[0] = { ...must(sessions.sessions[0]), cliSessionId: ID_B };
    const steps = planRestore(sessions, []);
    expect(steps.map((step) => step.resume)).toEqual([{ cliSessionId: ID_B }, null, null]);
    expect(planRestore(state("state-2", ["/a"]), [])[0]?.resume).toEqual({ cliSessionId: null });
  });

  it("gives each conversation its own session before any match by program and folder", () => {
    const entry = state("state-1", ["/a", "/a"]);
    entry.sessions[1] = { ...must(entry.sessions[1]), cliSessionId: ID_A };
    const steps = planRestore(entry, [
      { id: 5, profileId: "claude", cwd: "/a", cliSessionId: ID_A },
    ]);
    // The step with the conversation gets the session that holds it; the other one starts.
    expect(steps.map((step) => step.reuse)).toEqual([null, 5]);
  });

  it("does not take a session that holds another conversation for a step with one", () => {
    const entry = state("state-1", ["/a", "/a"]);
    entry.sessions[0] = { ...must(entry.sessions[0]), cliSessionId: ID_A };
    const open = [
      { id: 5, profileId: "claude", cwd: "/a", cliSessionId: ID_B },
      { id: 6, profileId: "claude", cwd: "/a", cliSessionId: null },
    ];
    expect(planRestore(entry, open).map((step) => step.reuse)).toEqual([6, 5]);
    // The entry is still offered: its conversation does not run.
    expect(shownWorkStates([entry], [must(open[0])])).toEqual([entry]);
  });

  it("offers entries that are not open and at most SHOW_LIMIT", () => {
    const entries = Array.from({ length: SHOW_LIMIT + 2 }, (_, n) =>
      state(`state-${String(n + 1)}`, [`/a${String(n)}`, `/b${String(n)}`]),
    );
    expect(shownWorkStates(entries, [])).toHaveLength(SHOW_LIMIT);
    const running = [
      { id: 1, profileId: "claude", cwd: "/a0" },
      { id: 2, profileId: "claude", cwd: "/b0" },
    ];
    expect(shownWorkStates(entries, running).map((s) => s.id)[0]).toBe("state-2");
    // Part of it open: still offered, the rest is started.
    expect(shownWorkStates([linked], [{ id: 1, profileId: "claude", cwd: "/a" }])).toEqual([
      linked,
    ]);
  });
});

function withoutArrangement(entry: WorkState): WorkState {
  const copy: WorkState = { ...entry };
  delete copy.arrangement;
  return copy;
}

function withoutLink(entry: WorkState): WorkState {
  const copy: WorkState = { ...entry };
  delete copy.link;
  return copy;
}

describe("planLink", () => {
  const members = [
    { id: 1, memberName: "boss", role: "lead" as const },
    { id: 2, memberName: "web", role: "member" as const },
    { id: 3, memberName: "api", role: "member" as const },
  ];
  const group = (ids: [number, string, "lead" | "member"][]): LinkState => ({
    groups: [
      {
        id: 9,
        color: 0,
        askFirst: false,
        braked: false,
        brake: "none",
        budgetLeft: 10,
        budget: 10,
        members: ids.map(([session, name, role]) => ({ session, name, role })),
        pendingIntroductions: [],
      },
    ],
    sendable: new Set([1, 2, 3]),
    unattended: new Set(),
    messages: [],
  });

  it("forms a new group of the sessions that can be linked, and says when too few can", () => {
    expect(planLink(members, { ...EMPTY_LINKS, sendable: new Set([1, 2, 3]) })).toMatchObject({
      kind: "new",
      ids: [1, 2, 3],
      lead: 1,
    });
    expect(planLink(members, { ...EMPTY_LINKS, sendable: new Set([1]) })).toEqual({
      kind: "failed",
    });
    expect(planLink([], EMPTY_LINKS)).toEqual({ kind: "none" });
  });

  it("lets the new sessions join the old group that still runs in part", () => {
    const live = group([
      [2, "web", "member"],
      [7, "other", "lead"],
    ]);
    const plan = planLink(members, live);
    expect(plan).toEqual({
      kind: "join",
      group: 9,
      ids: [1, 3],
      names: [
        { session: 1, name: "boss" },
        { session: 3, name: "api" },
      ],
      // The group keeps the lead it has.
      lead: 7,
    });
  });

  it("drops a name the group has, and fails instead of forming a second group when full", () => {
    const named = planLink(
      members,
      group([
        [2, "boss", "member"],
        [8, "x", "member"],
      ]),
    );
    expect(named).toMatchObject({ kind: "join", names: [{ session: 3, name: "api" }] });
    const full = group(
      Array.from({ length: 8 }, (_, n): [number, string, "member"] => [
        n === 0 ? 2 : 20 + n,
        `m${String(n)}`,
        "member",
      ]),
    );
    expect(planLink(members, full)).toEqual({ kind: "failed" });
    // Everything is in a group already: nothing to do.
    expect(
      planLink(
        members.slice(0, 2),
        group([
          [1, "boss", "lead"],
          [2, "web", "member"],
        ]),
      ),
    ).toEqual({ kind: "none" });
  });
});

describe("restoredArrangement and linkMembersOf", () => {
  const made = capture([open(1, "/a"), open(2, "/b"), open(3, "/c")], {
    arrangement: { layout: "triple", slots: [3, 1, 2], focus: 2 },
    group: {
      askFirst: false,
      members: [
        { session: 1, name: "boss", role: "lead" },
        { session: 3, name: "web", role: "member" },
      ],
    },
  });
  const entry: WorkState = { ...must(made), id: "state-1" };

  it("puts the sessions that run now in their panes", () => {
    expect(restoredArrangement(entry, [11, 12, 13])).toEqual({
      layout: "triple",
      slots: [13, 11, 12],
      focus: 2,
    });
    // A session that did not start leaves its pane empty, the focus goes to another.
    expect(restoredArrangement(entry, [11, null, 13])).toEqual({
      layout: "triple",
      slots: [13, 11, null],
      focus: 0,
    });
    expect(restoredArrangement(withoutArrangement(entry), [1, 2, 3])).toBeNull();
  });

  it("names the members that run now for the link request", () => {
    expect(linkMembersOf(entry, [11, 12, 13])).toEqual([
      { id: 11, memberName: "boss", role: "lead" },
      { id: 13, memberName: "web", role: "member" },
    ]);
    expect(linkMembersOf(entry, [11, 12, null])).toHaveLength(1);
    expect(linkMembersOf(withoutLink(entry), [11, 12, 13])).toEqual([]);
  });
});

describe("parseWorkStates", () => {
  const stored = (): unknown =>
    JSON.parse(
      JSON.stringify(
        rememberWorkState(
          [],
          must(
            capture([open(1, "/a", { cliSessionId: ID_A }), open(2, "/b")], {
              arrangement: { layout: "pair", slots: [2, 1], focus: 0 },
              group: {
                askFirst: true,
                members: [
                  { session: 1, name: "boss", role: "lead" },
                  { session: 2, name: "web", role: "member" },
                ],
              },
            }),
          ),
        ).list,
      ),
    );

  it("reads what it wrote", () => {
    const list = parseWorkStates(stored());
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ link: true, askFirst: true });
    expect(list[0]?.sessions[0]).toMatchObject({ memberName: "boss", lead: true });
    expect(parseWorkStates(JSON.parse(JSON.stringify(list)))).toEqual(list);
  });

  it("reads an older or empty file as nothing and keeps nothing it cannot trust", () => {
    expect(parseWorkStates(null)).toEqual([]);
    expect(parseWorkStates({})).toEqual([]);
    expect(parseWorkStates([])).toEqual([]);
    const mutate = (change: (entry: Record<string, unknown>) => void): unknown => {
      const list = stored();
      const entry = record(Array.isArray(list) ? list[0] : null);
      change(entry);
      return [entry];
    };
    const sessionsOf = (entry: Record<string, unknown>): unknown[] =>
      Array.isArray(entry.sessions) ? entry.sessions : [];
    const broken: unknown[] = [
      mutate((e) => (e.id = "Bad Id")),
      mutate((e) => (e.origin = "other")),
      mutate((e) => (e.sessions = [sessionsOf(e)[0]])),
      mutate((e) => (e.link = false)),
      mutate((e) => (e.arrangement = { layout: "pair", zones: [0, 5], focus: 0 })),
      mutate((e) => (e.arrangement = { layout: "nowhere", zones: [0], focus: 0 })),
      mutate((e) => (e.arrangement = { layout: "pair", zones: [0, 0], focus: 0 })),
      mutate(
        (e) =>
          (e.sessions = sessionsOf(e).map((x, i) =>
            i === 1 ? { ...record(x), memberName: "boss" } : x,
          )),
      ),
      mutate(
        (e) =>
          (e.sessions = sessionsOf(e).map((x, i) => (i === 1 ? { ...record(x), cwd: "" } : x))),
      ),
      mutate((e) => (e.name = "  ")),
    ];
    for (const value of broken) expect(parseWorkStates(value)).toEqual([]);
    const twice: unknown[] = [];
    const written = stored();
    if (Array.isArray(written)) for (const item of written) twice.push(item);
    expect(parseWorkStates([...twice, ...twice])).toEqual([]);
    expect(parseWorkStates(Array.from({ length: KEEP_LIMIT + 1 }, () => twice[0]))).toEqual([]);
  });
});

describe("loadStoredWorkStates and saveStoredWorkStates", () => {
  function backend(answer: Promise<unknown>): WorkStateBackend & { saved: unknown[] } {
    const saved: unknown[] = [];
    return {
      saved,
      loadWorkStates: () => answer,
      saveWorkStates: vi.fn((entries: readonly WorkState[]) => {
        saved.push(entries);
        return Promise.resolve(null);
      }),
    };
  }

  it("loads the checked list, and none on an error or for a planted one", async () => {
    const list = [state("state-1", ["/a", "/b"])];
    expect(await loadStoredWorkStates(backend(Promise.resolve(list)))).toEqual(list);
    expect(await loadStoredWorkStates(backend(Promise.reject(new Error("no backend"))))).toEqual(
      [],
    );
    expect(await loadStoredWorkStates(backend(Promise.resolve([{ id: "x" }])))).toEqual([]);
  });

  it("saves the list as the backend takes it", async () => {
    const fake = backend(Promise.resolve([]));
    const list = [state("state-1", ["/a", "/b"])];
    await saveStoredWorkStates(list, fake);
    expect(fake.saved).toEqual([list]);
  });
});
