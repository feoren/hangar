import { describe, expect, it } from "vitest";

import {
  AUTO_POLL_MS,
  autoReadiness,
  afterDelivery,
  deliverAutomatically,
  followPrompts,
  promptWaits,
  releasePrompt,
  takePrompt,
  deliveryPatience,
  emptyInputCounts,
  EMPTY_LINKS,
  INTRO_PATIENCE_MS,
  MESSAGE_PATIENCE_MS,
  TYPING_PATIENCE_MS,
  TYPING_PAUSE_MS,
  canLink,
  groupOf,
  groupsWithRoom,
  heldBySession,
  MAX_LINK_MEMBERS,
  selectableForLink,
  selectionPlan,
  linkCandidates,
  ownLineKey,
  linkColor,
  linkMarks,
  linkOffer,
  nameProblem,
  newlyBraked,
  nextDeliveries,
  parseBrake,
  parseLinkState,
  mergeTargets,
  selectedForLink,
  selectionVerdict,
  toggleSelection,
  uniqueMemberName,
  validMemberName,
  type AutoDeliveryDeps,
  type LinkGroup,
  type LinkMessage,
  type LinkState,
  type TakenPrompts,
  type TargetFacts,
} from "./links";

const group: LinkGroup = {
  id: 1,
  color: 2,
  askFirst: false,
  braked: false,
  brake: "none",
  budgetLeft: 20,
  budget: 20,
  pendingIntroductions: [],
  members: [
    { session: 1, name: "app", role: "member" },
    { session: 2, name: "web", role: "member" },
  ],
};

function message(
  id: number,
  to: number,
  auto: boolean,
  fromName: string | null = "app",
): LinkMessage {
  return { id, group: 1, fromName, to, text: "go on", at: id, auto, claimed: false, braked: false };
}

function state(overrides: Partial<LinkState> = {}): LinkState {
  return {
    groups: [group],
    sendable: new Set([1, 2, 3, 4]),
    unattended: new Set(),
    messages: [],
    ...overrides,
  };
}

const sessions = [
  { id: 1, status: "running" },
  { id: 2, status: "running" },
  { id: 3, status: "running" },
  { id: 4, status: "exited" },
  { id: 5, status: "running" },
  { id: 6, status: "running", kind: "update" },
];

describe("parseLinkState", () => {
  it("reads the backend's snapshot", () => {
    const parsed = parseLinkState({
      groups: [
        {
          id: 1,
          color: 2,
          askFirst: true,
          braked: false,
          brake: "none",
          budgetLeft: 20,
          budget: 20,
          pendingIntroductions: [],
          members: [
            { session: 1, name: "app" },
            { session: 2, name: "web" },
          ],
        },
      ],
      sendable: [1, 2],
      unattended: [2],
      messages: [
        { id: 3, group: 1, fromName: null, to: 1, text: "hi", at: 5, auto: true, claimed: false },
      ],
    });
    expect(parsed.groups[0]?.askFirst).toBe(true);
    expect([...parsed.sendable]).toEqual([1, 2]);
    expect(parsed.messages[0]?.fromName).toBeNull();
    expect([...parsed.unattended]).toEqual([2]);
  });

  it("reads which part of the brake holds, the budget and the owed introductions", () => {
    const raw = {
      id: 1,
      color: 0,
      askFirst: false,
      braked: true,
      brake: "budget",
      budgetLeft: 0,
      budget: 40,
      pendingIntroductions: [2, 9, "x"],
      members: [
        { session: 1, name: "app" },
        { session: 2, name: "web" },
      ],
    };
    const held = { id: 4, group: 1, fromName: "app", to: 2, text: "x", at: 1, claimed: false };
    const parsed = parseLinkState({
      groups: [raw],
      messages: [
        { ...held, auto: false, braked: true },
        { ...held, id: 5, auto: true, braked: true },
      ],
    });
    const found = parsed.groups[0];
    expect(found?.brake).toBe("budget");
    expect([found?.budgetLeft, found?.budget]).toEqual([0, 40]);
    // Only members can be owed an introduction.
    expect(found?.pendingIntroductions).toEqual([2]);
    // A message that goes on its own is held by nothing.
    expect(parsed.messages.map((m) => m.braked)).toEqual([true, false]);
    // A budget left above the budget reads as the budget; an unknown kind as the hint's state.
    const odd = parseLinkState({
      groups: [{ ...raw, brake: "loud", budgetLeft: 99, pendingIntroductions: null }],
    }).groups[0];
    expect([odd?.brake, odd?.budgetLeft, odd?.pendingIntroductions]).toEqual(["rate", 40, []]);
    expect(parseBrake(undefined, false)).toBe("none");
  });

  it("leaves out what is malformed", () => {
    const parsed = parseLinkState({
      groups: [
        { ...group, color: 9 },
        { ...group, members: [{ session: 1, name: "app" }] },
        {
          ...group,
          members: [
            { session: 1, name: "App" },
            { session: 2, name: "web" },
          ],
        },
        group,
      ],
      sendable: [1, -1, "2", 1.5],
      messages: [
        { ...message(1, 2, true), text: " " },
        { ...message(2, 2, true), fromName: "Bad Name" },
        { ...message(0, 2, true) },
        message(3, 2, true),
      ],
    });
    expect(parsed.groups).toEqual([group]);
    expect([...parsed.sendable]).toEqual([1]);
    expect(parsed.messages.map((entry) => entry.id)).toEqual([3]);
    expect(parseLinkState(null)).toBe(EMPTY_LINKS);
    expect(parseLinkState({ groups: "x" }).groups).toEqual([]);
  });
});

describe("linking", () => {
  it("offers only running agent sessions with the client that are in no group", () => {
    const current = state();
    expect(canLink(current, { id: 3, status: "running" })).toBe(true);
    // A member, an ended one, one started before linking existed, an update.
    expect(canLink(current, { id: 1, status: "running" })).toBe(false);
    expect(canLink(current, { id: 4, status: "exited" })).toBe(false);
    expect(canLink(current, { id: 5, status: "running" })).toBe(false);
    expect(
      canLink(state({ sendable: new Set([6]) }), { id: 6, status: "running", kind: "update" }),
    ).toBe(false);
    expect(linkCandidates(current, sessions).map((s) => s.id)).toEqual([3]);
  });

  it("offers the menu entry only where another session or a group could take this one", () => {
    // Session 3 is the only one left, but the group has room for it.
    const lone = state();
    expect(linkOffer(lone, { id: 3, status: "running" }, sessions)).toBe("link");
    const eight = Array.from({ length: MAX_LINK_MEMBERS }, (_, index) => ({
      session: 10 + index,
      name: `m${String(index)}`,
      role: "member" as const,
    }));
    const full = state({ groups: [{ ...group, members: eight }] });
    expect(groupsWithRoom(full)).toEqual([]);
    expect(linkOffer(full, { id: 3, status: "running" }, sessions)).toBe("link");
    expect(
      linkOffer(full, { id: 3, status: "running" }, [{ id: 3, status: "running" }]),
    ).toBeNull();
    const two = state({ groups: [] });
    expect(linkOffer(two, { id: 3, status: "running" }, sessions)).toBe("link");
    expect(linkOffer(lone, { id: 1, status: "running" }, sessions)).toBe("grow");
    expect(linkOffer(two, { id: 5, status: "running" }, sessions)).toBeNull();
    expect(groupOf(lone, 2)?.id).toBe(1);
    expect(groupOf(lone, 3)).toBeUndefined();
  });

  it("selects with a modifier click only what can be linked", () => {
    const empty: ReadonlySet<number> = new Set();
    const one = toggleSelection(empty, 3, true);
    expect(one === null ? null : [...one]).toEqual([3]);
    expect(toggleSelection(empty, 1, false)).toBeNull();
    const none = one === null ? empty : toggleSelection(one, 3, true);
    expect(none === null ? null : [...none]).toEqual([]);
    const current = state({ groups: [] });
    expect(selectedForLink(current, sessions, new Set([2, 4, 1])).map((s) => s.id)).toEqual([1, 2]);
  });

  it("lets the selection form a new group or join the one group among it", () => {
    const current = state();
    // Members can be selected too, so the others join their group.
    expect([...selectableForLink(current, sessions)]).toEqual([1, 2, 3]);
    const plan = (ids: number[], links: LinkState = current) =>
      selectionPlan(links, sessions, new Set(ids));
    expect(plan([1, 3])).toEqual({ kind: "add", group, ids: [3] });
    expect(plan([3, 1, 2])).toEqual({ kind: "add", group, ids: [3] });
    // Nobody to add, or an ended session only.
    expect(plan([1, 2])).toBeNull();
    expect(plan([1, 4])).toBeNull();
    const free = state({ groups: [] });
    expect(plan([1, 3], free)).toEqual({ kind: "new", ids: [1, 3] });
    expect(plan([3], free)).toBeNull();
    // Two groups among the selection: "Link" would not know which.
    const other: LinkGroup = {
      ...group,
      id: 2,
      members: [
        { session: 3, name: "relay", role: "member" },
        { session: 5, name: "pi", role: "member" },
      ],
    };
    const both = state({ groups: [group, other], sendable: new Set([1, 2, 3, 5, 7]) });
    const wide = [...sessions, { id: 7, status: "running" }];
    // Two groups among the selection merge (see "merging groups").
    expect(selectionPlan(both, wide, new Set([1, 3, 7]))?.kind).toBe("merge");
    expect(selectionPlan(both, wide, new Set([3, 7]))).toEqual({
      kind: "add",
      group: other,
      ids: [7],
    });
    // A group that would grow beyond the limit.
    const eight = Array.from({ length: MAX_LINK_MEMBERS }, (_, index) => ({
      session: 10 + index,
      name: `m${String(index)}`,
      role: "member" as const,
    }));
    const full = state({ groups: [{ ...group, members: eight }], sendable: new Set([3, 10]) });
    expect(
      selectionPlan(
        full,
        [
          { id: 10, status: "running" },
          { id: 3, status: "running" },
        ],
        new Set([10, 3]),
      ),
    ).toBeNull();
  });

  it("checks member names as the backend does", () => {
    expect(validMemberName("web-2")).toBe(true);
    for (const bad of ["", "Web", "all", "a b", "x".repeat(33)]) {
      expect(validMemberName(bad), bad).toBe(false);
    }
    expect(nameProblem(["app", " web "])).toBeNull();
    expect(nameProblem(["app", "App"])).toBe("invalid");
    expect(nameProblem(["app", "all"])).toBe("reserved");
    expect(nameProblem(["app", "app "])).toBe("twice");
  });
});

describe("merging groups", () => {
  const other: LinkGroup = {
    id: 2,
    color: 4,
    askFirst: false,
    braked: false,
    brake: "none",
    budgetLeft: 20,
    budget: 20,
    pendingIntroductions: [],
    members: [
      { session: 3, name: "relay", role: "member" },
      { session: 5, name: "web", role: "lead" },
    ],
  };
  const wide = [
    { id: 1, status: "running" },
    { id: 2, status: "running" },
    { id: 3, status: "running" },
    { id: 5, status: "running" },
    { id: 7, status: "running" },
    { id: 8, status: "running" },
  ];
  const both = state({ groups: [group, other], sendable: new Set([1, 2, 3, 5, 7, 8]) });

  it("merges two groups into the one whose row comes first on a tie, names made unique", () => {
    expect(selectionPlan(both, wide, new Set([2, 3]))).toEqual({
      kind: "merge",
      group,
      absorbed: [other],
      // "web" is taken in the group that stays, so the newcomer steps aside.
      members: [
        { session: 3, name: "relay" },
        { session: 5, name: "web-2" },
      ],
      ids: [],
    });
  });

  it("keeps the larger group", () => {
    const larger: LinkGroup = {
      ...other,
      members: [
        { session: 3, name: "relay", role: "member" },
        { session: 5, name: "pi", role: "member" },
        { session: 7, name: "docs", role: "lead" },
      ],
    };
    const led: LinkGroup = {
      ...group,
      members: [
        { session: 1, name: "app", role: "lead" },
        { session: 2, name: "web", role: "member" },
      ],
    };
    const current = state({ groups: [led, larger], sendable: new Set([1, 2, 3, 5, 7, 8]) });
    const plan = selectionPlan(current, wide, new Set([1, 3]));
    expect(plan?.kind === "merge" ? plan.group.id : null).toBe(2);
    expect(plan?.kind === "merge" ? plan.members.map((m) => m.name) : []).toEqual(["app", "web"]);
  });

  it("adds single sessions along with a merge", () => {
    const asking = { ...other, askFirst: true };
    const current = state({ groups: [group, asking], sendable: new Set([1, 2, 3, 5, 7, 8]) });
    const plan = selectionPlan(current, wide, new Set([8, 5, 1]));
    expect(plan?.kind).toBe("merge");
    expect(plan?.kind === "merge" ? plan.ids : null).toEqual([8]);
  });

  it("refuses a merge beyond the limit and says why", () => {
    const six = Array.from({ length: 6 }, (_, index) => ({
      session: 10 + index,
      name: `m${String(index)}`,
      role: "member" as const,
    }));
    const big: LinkGroup = { ...group, members: six };
    const rows = [...wide, ...six.map((m) => ({ id: m.session, status: "running" }))];
    const current = state({
      groups: [big, other],
      sendable: new Set([1, 2, 3, 5, 7, 8, ...six.map((m) => m.session)]),
    });
    // 6 + 2 fits exactly; one more does not.
    expect(selectionPlan(current, rows, new Set([10, 3]))?.kind).toBe("merge");
    expect(selectionVerdict(current, rows, new Set([10, 3, 8]))).toEqual({ problem: "tooMany" });
    expect(selectionPlan(current, rows, new Set([10, 3, 8]))).toBeNull();
  });

  it("asks for one more session where Link has nothing to do", () => {
    const free = state({ groups: [] });
    expect(selectionVerdict(free, wide, new Set([3]))).toEqual({ problem: "more" });
    expect(selectionVerdict(both, wide, new Set([1, 2]))).toEqual({ problem: "more" });
    expect(selectionVerdict(both, wide, new Set([1, 7]))).toEqual({
      plan: { kind: "add", group, ids: [7] },
    });
  });

  it("makes a name unique within 32 characters", () => {
    expect(uniqueMemberName("web", new Set(["app"]))).toBe("web");
    expect(uniqueMemberName("web", new Set(["web", "web-2"]))).toBe("web-3");
    const long = "x".repeat(32);
    const unique = uniqueMemberName(long, new Set([long]));
    expect(unique).toBe(`${"x".repeat(30)}-2`);
    expect(validMemberName(unique)).toBe(true);
  });

  it("offers a member Link with … while its group has room and someone could join", () => {
    // Session 7 is in no group and could join; the other group could merge.
    expect(linkOffer(both, { id: 1, status: "running" }, wide)).toBe("grow");
    expect(mergeTargets(both, group).map((entry) => entry.id)).toEqual([2]);
    // Nobody else at all: only editing and unlinking.
    expect(linkOffer(state(), { id: 1, status: "running" }, sessions.slice(0, 2))).toBe("member");
    const eight = Array.from({ length: MAX_LINK_MEMBERS }, (_, index) => ({
      session: 10 + index,
      name: `m${String(index)}`,
      role: "member" as const,
    }));
    const full = state({ groups: [{ ...group, members: eight }], sendable: new Set([3, 10]) });
    expect(linkOffer(full, { id: 10, status: "running" }, wide)).toBe("member");
  });
});

describe("marks", () => {
  it("marks every member with its group's color and name", () => {
    const marks = linkMarks(state({ groups: [{ ...group, braked: true }] }));
    expect(marks.get(2)).toEqual({ group: 1, color: 2, name: "web", braked: true, lead: false });
    expect(marks.has(3)).toBe(false);
    expect(linkColor(2)).toBe("var(--link-2)");
    expect(linkColor(8)).toBe("var(--link-2)");
    expect(linkColor(-1)).toBe("var(--link-0)");
  });

  it("names a group once when its brake turns on", () => {
    const braked = { ...group, braked: true };
    expect(newlyBraked([group], [braked])).toEqual([braked]);
    expect(newlyBraked([braked], [braked])).toEqual([]);
    expect(newlyBraked([braked], [group])).toEqual([]);
  });
});

describe("delivery", () => {
  it("delivers one message at a time per target, oldest first", () => {
    const messages = [
      message(1, 2, true),
      message(2, 2, true),
      message(3, 1, false),
      message(4, 1, true),
      message(5, 3, true),
    ];
    expect(nextDeliveries(messages, new Set()).map((m) => m.id)).toEqual([1, 4, 5]);
    expect(nextDeliveries(messages, new Set([2, 3])).map((m) => m.id)).toEqual([4]);
  });

  it("shows the held messages below their target's row", () => {
    const rows = heldBySession([
      message(1, 2, false),
      message(2, 2, true),
      message(3, 2, false, null),
    ]);
    expect(rows.get(2)?.map((m) => m.id)).toEqual([1, 3]);
    expect(rows.has(1)).toBe(false);
  });

  it("shows a message that waits for the person's draft as a card, in its place", () => {
    const waiting = message(2, 2, true);
    const rows = heldBySession(
      [message(1, 2, false), waiting, message(3, 2, false)],
      new Set([2]),
      new Set([2]),
    );
    expect(rows.get(2)?.map((m) => m.id)).toEqual([1, 2, 3]);
    // Once its paste began, the backend claimed it: no card offers a second paste.
    expect(heldBySession([{ ...waiting, claimed: true }], new Set([2]), new Set([2])).size).toBe(0);
  });
});

describe("claimed messages", () => {
  it("are neither delivered again nor shown as a card", () => {
    const claimed = { ...message(1, 2, true), claimed: true };
    const held = { ...message(2, 3, false), claimed: true };
    expect(nextDeliveries([claimed, message(3, 2, true)], new Set()).map((m) => m.id)).toEqual([3]);
    expect(heldBySession([held]).size).toBe(0);
  });

  it("get no card while their automatic delivery still runs, even once the claim ran out", () => {
    // A slow paste can outlast the backend's claim: the message then reads as a held one, and
    // a card's "Send" would paste it a second time.
    const ranOut = message(4, 2, false);
    expect(heldBySession([ranOut], new Set([4])).size).toBe(0);
    expect(
      heldBySession([ranOut], new Set([9]))
        .get(2)
        ?.map((m) => m.id),
    ).toEqual([4]);
    // Once the delivery ended, it is a card again.
    expect(
      heldBySession([ranOut], new Set())
        .get(2)
        ?.map((m) => m.id),
    ).toEqual([4]);
  });
});

const QUIET: TargetFacts = {
  state: "attention",
  reason: "quiet",
  endedBy: "quiet",
  asks: false,
  gatePending: false,
  typedAgoMs: null,
  draft: false,
};

describe("autoReadiness", () => {
  it("is ready only once the target went quiet after working", () => {
    expect(autoReadiness(QUIET)).toBe("ready");
    // On screen, the quiet end turns the state idle and keeps its reason.
    expect(autoReadiness({ ...QUIET, state: "idle", reason: null })).toBe("ready");
    // Never worked, working, a bell, an exit, a gate decision or a question: wait.
    expect(autoReadiness({ ...QUIET, state: "idle", reason: null, endedBy: null })).toBe("wait");
    expect(autoReadiness({ ...QUIET, state: "working", reason: null })).toBe("wait");
    expect(autoReadiness({ ...QUIET, reason: "bell", endedBy: "bell" })).toBe("wait");
    expect(autoReadiness({ ...QUIET, state: "idle", endedBy: "bell" })).toBe("wait");
    expect(autoReadiness({ ...QUIET, reason: "gate" })).toBe("wait");
    expect(autoReadiness({ ...QUIET, gatePending: true })).toBe("wait");
    expect(autoReadiness({ ...QUIET, asks: true })).toBe("wait");
  });

  it("never sends Enter while the agent's hooks report a dialog, whatever the screen says", () => {
    // A quiet end with an empty-looking screen would be ready; the hook signal decides.
    expect(autoReadiness({ ...QUIET, permissionPending: true })).toBe("wait");
    expect(autoReadiness({ ...QUIET, reason: "permission" })).toBe("wait");
    expect(autoReadiness({ ...QUIET, permissionPending: false })).toBe("ready");
  });

  it("is ready when the agent's hooks report its prompt waiting, whatever the output does", () => {
    // A background sub-agent's progress line keeps the state working while the prompt waits.
    const busy = { ...QUIET, state: "working" as const, reason: null, endedBy: null };
    expect(autoReadiness({ ...busy, atPrompt: true })).toBe("ready");
    expect(
      autoReadiness({ ...QUIET, state: "idle", reason: null, endedBy: null, atPrompt: true }),
    ).toBe("ready");
    // Without the signal, or with it off, the attention state decides as before.
    expect(autoReadiness(busy)).toBe("wait");
    expect(autoReadiness({ ...busy, atPrompt: false })).toBe("wait");
    // A draft, typing, a question, a gate decision or a reported dialog still win.
    expect(autoReadiness({ ...busy, atPrompt: true, draft: true })).toBe("draft");
    expect(autoReadiness({ ...busy, atPrompt: true, typedAgoMs: 0 })).toBe("typing");
    expect(autoReadiness({ ...busy, atPrompt: true, asks: true })).toBe("wait");
    expect(autoReadiness({ ...busy, atPrompt: true, gatePending: true })).toBe("wait");
    expect(autoReadiness({ ...busy, atPrompt: true, permissionPending: true })).toBe("wait");
    expect(
      autoReadiness({ ...QUIET, state: "attention", reason: "permission", atPrompt: true }),
    ).toBe("wait");
  });

  it("is ready at an empty input line although the session has not worked yet", () => {
    const resumed = { ...QUIET, state: "idle" as const, reason: null, endedBy: null };
    expect(autoReadiness(resumed)).toBe("wait");
    expect(autoReadiness({ ...resumed, emptyInput: true })).toBe("ready");
    // Whatever would take the Enter still wins, and so does work under way.
    expect(autoReadiness({ ...resumed, emptyInput: true, state: "working" })).toBe("wait");
    expect(autoReadiness({ ...resumed, emptyInput: true, draft: true })).toBe("draft");
    expect(autoReadiness({ ...resumed, emptyInput: true, typedAgoMs: 0 })).toBe("typing");
    expect(autoReadiness({ ...resumed, emptyInput: true, asks: true })).toBe("wait");
    expect(autoReadiness({ ...resumed, emptyInput: true, gatePending: true })).toBe("wait");
    expect(autoReadiness({ ...resumed, emptyInput: true, permissionPending: true })).toBe("wait");
    expect(
      autoReadiness({ ...resumed, emptyInput: true, state: "attention", reason: "bell" }),
    ).toBe("wait");
  });

  it("waits while the person types", () => {
    expect(autoReadiness({ ...QUIET, typedAgoMs: TYPING_PAUSE_MS - 1 })).toBe("typing");
    expect(autoReadiness({ ...QUIET, typedAgoMs: TYPING_PAUSE_MS })).toBe("ready");
  });

  it("waits for a draft the person has not sent, however long ago they typed it", () => {
    expect(autoReadiness({ ...QUIET, draft: true })).toBe("draft");
    expect(autoReadiness({ ...QUIET, draft: true, typedAgoMs: 60_000 })).toBe("draft");
    expect(autoReadiness({ ...QUIET, draft: true, typedAgoMs: 0 })).toBe("draft");
    // Whatever else holds the target, the draft is what the card names.
    expect(autoReadiness({ ...QUIET, draft: true, asks: true })).toBe("draft");
  });
});

interface Fake {
  deps: AutoDeliveryDeps;
  log: string[];
  facts: { current: TargetFacts };
  waited: () => number;
}

function fake(overrides: Partial<AutoDeliveryDeps> = {}, start: TargetFacts = QUIET): Fake {
  const log: string[] = [];
  const facts = { current: start };
  let waited = 0;
  const deps: AutoDeliveryDeps = {
    facts: () => facts.current,
    gone: () => false,
    bracketedPaste: () => true,
    quietFor: () => 5000,
    take: () => {
      log.push("take");
      return Promise.resolve("[Message]\n| hi");
    },
    paste: (text) => {
      log.push(`paste:${text}`);
      return Promise.resolve();
    },
    submit: () => {
      log.push("enter");
    },
    close: () => {
      log.push("close");
      return Promise.resolve();
    },
    wait: (ms) => {
      waited += ms;
      return Promise.resolve();
    },
    ...overrides,
  };
  return { deps, log, facts, waited: () => waited };
}

const PATIENT = { waitWhileWorking: true, patienceMs: 1000, typingPatienceMs: 2000 };

describe("deliverAutomatically", () => {
  it("claims, pastes, presses Enter as its own write and closes", async () => {
    const { deps, log } = fake();
    expect(await deliverAutomatically(deps, PATIENT, 10)).toBe("pasted");
    expect(log).toEqual(["take", "paste:[Message]\n| hi", "enter", "close"]);
  });

  it("waits for a working target without a limit, then delivers", async () => {
    const working = { ...QUIET, state: "working" as const, reason: null, endedBy: null };
    const box = fake({}, working);
    let polls = 0;
    box.deps.wait = () => {
      polls += 1;
      if (polls === 40) box.facts.current = QUIET;
      return Promise.resolve();
    };
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("pasted");
    expect(polls * AUTO_POLL_MS).toBeGreaterThan(PATIENT.patienceMs);
  });

  it("gives up on a target that rests without having worked", async () => {
    const fresh = { ...QUIET, state: "idle" as const, reason: null, endedBy: null };
    const box = fake({}, fresh);
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("timeout");
    expect(box.log).toEqual([]);
    expect(box.waited()).toBeGreaterThanOrEqual(PATIENT.patienceMs - AUTO_POLL_MS);
    // The introduction does not wait for a working target either.
    const busy = fake({}, { ...fresh, state: "working" });
    expect(await deliverAutomatically(busy.deps, { ...PATIENT, waitWhileWorking: false }, 10)).toBe(
      "timeout",
    );
  });

  it("gives up while the person keeps typing without a draft (arrows, a dialog)", async () => {
    const box = fake({}, { ...QUIET, typedAgoMs: 0 });
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("typing");
    expect(box.log).toEqual([]);
  });

  it("never pastes into a draft: waits without a limit and goes once it is sent", async () => {
    const shown: boolean[] = [];
    const box = fake(
      {
        draftWait: (waiting) => {
          shown.push(waiting);
        },
      },
      { ...QUIET, draft: true },
    );
    let polls = 0;
    box.deps.wait = () => {
      polls += 1;
      // Far past every patience: the person's Enter, then the agent's work, then quiet again.
      if (polls === 400) box.facts.current = { ...QUIET, state: "working", reason: null };
      if (polls === 420) box.facts.current = QUIET;
      return Promise.resolve();
    };
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("pasted");
    expect(polls * AUTO_POLL_MS).toBeGreaterThan(PATIENT.typingPatienceMs * 10);
    expect(box.log).toEqual(["take", "paste:[Message]\n| hi", "enter", "close"]);
    // The card says why it waits while the draft stands, and goes with it.
    expect(shown).toEqual([true, false]);
  });

  it("does not count the time a draft stood against the other patience", async () => {
    const fresh = { ...QUIET, state: "idle" as const, reason: null, endedBy: null };
    const box = fake({}, { ...fresh, draft: true });
    let polls = 0;
    box.deps.wait = () => {
      polls += 1;
      if (polls === 100) box.facts.current = fresh;
      if (polls === 102) box.facts.current = QUIET;
      return Promise.resolve();
    };
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("pasted");
  });

  it("pastes nothing when the person begins a draft during the backend's round trip", async () => {
    const box = fake();
    box.deps.take = () => {
      box.facts.current = { ...QUIET, draft: true };
      return Promise.resolve("x");
    };
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("failed");
    expect(box.log).toEqual([]);
  });

  it("never presses Enter over keys the person typed between the paste and the Enter", async () => {
    const box = fake();
    box.deps.paste = (text) => {
      box.log.push(`paste:${text}`);
      box.facts.current = { ...QUIET, draft: true, typedAgoMs: 0 };
      return Promise.resolve();
    };
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("pasted");
    expect(box.log).toEqual(["take", "paste:[Message]\n| hi", "close"]);
  });

  it("stops without pasting once the person sends it by hand or discards it", async () => {
    let stop = false;
    const box = fake({ cancelled: () => stop }, { ...QUIET, draft: true });
    let polls = 0;
    box.deps.wait = () => {
      polls += 1;
      if (polls === 3) stop = true;
      return Promise.resolve();
    };
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("cancelled");
    expect(box.log).toEqual([]);
  });

  it("turns a message into a card while a dialog waits, without pasting", async () => {
    const asked = fake();
    asked.facts.current = { ...QUIET, permissionPending: true };
    expect(await deliverAutomatically(asked.deps, PATIENT, 10)).toBe("timeout");
    expect(asked.log).toEqual([]);
  });

  it("pastes nothing when the backend holds it or the target changed after the claim", async () => {
    const refused = fake({ take: () => Promise.reject(new Error("[link_held] waits")) });
    expect(await deliverAutomatically(refused.deps, PATIENT, 10)).toBe("refused");
    expect(refused.log).toEqual([]);
    const changed = fake();
    changed.deps.take = () => {
      changed.facts.current = { ...QUIET, asks: true };
      return Promise.resolve("x");
    };
    expect(await deliverAutomatically(changed.deps, PATIENT, 10)).toBe("failed");
    expect(changed.log).toEqual([]);
    const lost = fake({ paste: () => Promise.reject(new Error("stalled")) });
    expect(await deliverAutomatically(lost.deps, PATIENT, 10)).toBe("failed");
    expect(lost.log).toEqual(["take"]);
  });

  it("pastes into a target at its prompt whose output never goes quiet", async () => {
    // Measured: a background agent redraws its progress line while the prompt waits.
    const redrawing = { ...QUIET, state: "working" as const, reason: null, endedBy: null };
    const box = fake({ quietFor: () => 0 }, { ...redrawing, atPrompt: true });
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("pasted");
    expect(box.log).toEqual(["take", "paste:[Message]\n| hi", "enter", "close"]);
    // Bracketed paste is still needed.
    const noPaste = fake(
      { quietFor: () => 0, bracketedPaste: () => false },
      { ...redrawing, atPrompt: true },
    );
    expect(
      await deliverAutomatically(noPaste.deps, { ...PATIENT, waitWhileWorking: false }, 10),
    ).toBe("timeout");
    expect(noPaste.log).toEqual([]);
  });

  it("pastes nothing at the prompt while a draft, typing, a dialog or a question holds it", async () => {
    const redrawing = { ...QUIET, state: "working" as const, reason: null, endedBy: null };
    for (const held of [
      { draft: true },
      { typedAgoMs: 0 },
      { permissionPending: true },
      { asks: true },
      { gatePending: true },
    ]) {
      const box = fake({ quietFor: () => 0 }, { ...redrawing, atPrompt: true, ...held });
      let polls = 0;
      box.deps.wait = () => {
        polls += 1;
        return Promise.resolve();
      };
      // A draft, and anything else while the state says working, waits without a limit.
      box.deps.cancelled = () => polls > 100;
      expect(await deliverAutomatically(box.deps, PATIENT, 10)).not.toBe("pasted");
      expect(box.log).toEqual([]);
    }
  });

  it("without the hook signal keeps waiting for a quiet output as before", async () => {
    const redrawing = { ...QUIET, state: "working" as const, reason: null, endedBy: null };
    const box = fake({ quietFor: () => 0 }, redrawing);
    let polls = 0;
    box.deps.wait = () => {
      polls += 1;
      return Promise.resolve();
    };
    box.deps.cancelled = () => polls > 400;
    expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("cancelled");
    expect(box.log).toEqual([]);
    // Ready but never quiet: nothing goes either.
    const loud = fake({ quietFor: () => 0 });
    expect(await deliverAutomatically(loud.deps, PATIENT, 10)).toBe("timeout");
    expect(loud.log).toEqual([]);
  });

  it("keeps the Enter back when a dialog came up between the paste and the Enter", async () => {
    for (const held of [
      { permissionPending: true },
      { gatePending: true },
      { asks: true },
      { state: "attention" as const, reason: "permission" as const },
      { state: "attention" as const, reason: "gate" as const },
    ]) {
      const box = fake(
        {
          keptAsDraft: () => {
            box.log.push("draft");
          },
        },
        { ...QUIET, atPrompt: true },
      );
      box.deps.paste = (text) => {
        box.log.push(`paste:${text}`);
        box.facts.current = { ...QUIET, atPrompt: true, ...held };
        return Promise.resolve();
      };
      expect(await deliverAutomatically(box.deps, PATIENT, 10)).toBe("held");
      // No Enter and no close: the message becomes a card, and the pasted text stands as a
      // draft that no later Enter sends along.
      expect(box.log).toEqual(["take", "paste:[Message]\n| hi", "draft"]);
    }
  });

  it("needs bracketed paste and a quiet output, and stops for a gone target", async () => {
    const noPaste = fake({ bracketedPaste: () => false });
    expect(await deliverAutomatically(noPaste.deps, PATIENT, 10)).toBe("timeout");
    const gone = fake({ gone: () => true });
    expect(await deliverAutomatically(gone.deps, PATIENT, 10)).toBe("gone");
    expect(gone.log).toEqual([]);
    // A failed close leaves the message claimed; the delivery still counts as pasted.
    const stuck = fake({ close: () => Promise.reject(new Error("gone")) });
    expect(await deliverAutomatically(stuck.deps, PATIENT, 10)).toBe("pasted");
  });
});

describe("taken prompts", () => {
  it("frees a taken prompt only after the set dropped it and held it again", () => {
    let taken = takePrompt(new Map(), 2, 10);
    // The delivery that took it keeps it for its own checks; another one does not.
    expect(promptWaits(2, 10, new Set([2]), taken)).toBe(true);
    expect(promptWaits(2, 11, new Set([2]), taken)).toBe(false);
    // A read from before the claim still holds the target: nothing frees it.
    taken = followPrompts(taken, new Set([2]));
    expect(promptWaits(2, 11, new Set([2]), taken)).toBe(false);
    taken = followPrompts(taken, new Set());
    expect(promptWaits(2, 11, new Set(), taken)).toBe(false);
    // The agent's next Stop.
    taken = followPrompts(taken, new Set([2]));
    expect(taken.size).toBe(0);
    expect(promptWaits(2, 11, new Set([2]), taken)).toBe(true);
    // Other targets are untouched.
    expect(promptWaits(3, 11, new Set([3]), takePrompt(new Map(), 2, 10))).toBe(true);
  });

  it("gives a refused claim's prompt back, and only that one's", () => {
    const taken = takePrompt(new Map(), 2, 10);
    expect(releasePrompt(taken, 2, 11)).toBe(taken);
    expect(releasePrompt(taken, 2, 10).size).toBe(0);
  });

  it("counts the prompt as waiting again after a claim that sent no Enter", () => {
    for (const result of ["failed", "held"] as const) {
      const taken = afterDelivery(takePrompt(new Map(), 2, 10), 2, 10, result);
      expect(promptWaits(2, 11, new Set([2]), taken)).toBe(true);
    }
    // After an Enter the next Stop decides.
    const sent = afterDelivery(takePrompt(new Map(), 2, 10), 2, 10, "pasted");
    expect(promptWaits(2, 11, new Set([2]), sent)).toBe(false);
  });

  it("delivers the second message at the prompt only after the agent's next Stop", async () => {
    // Background work keeps the output and the state busy the whole time.
    const redrawing = { ...QUIET, state: "working" as const, reason: null, endedBy: null };
    let atPrompt: ReadonlySet<number> = new Set([2]);
    let taken: TakenPrompts = new Map();
    const run = (id: number, onPoll: (poll: number) => void) => {
      const box = fake({
        quietFor: () => 0,
        facts: () => ({ ...redrawing, atPrompt: promptWaits(2, id, atPrompt, taken) }),
        take: () => {
          taken = takePrompt(taken, 2, id);
          box.log.push("take");
          return Promise.resolve(`m${String(id)}`);
        },
      });
      let polls = 0;
      box.deps.wait = () => {
        polls += 1;
        onPoll(polls);
        return Promise.resolve();
      };
      return box;
    };
    const first = run(10, () => undefined);
    expect(await deliverAutomatically(first.deps, PATIENT, 10)).toBe("pasted");
    expect(first.log).toEqual(["take", "paste:m10", "enter", "close"]);
    // The window still holds the old set: the second message waits.
    let lastPoll = 0;
    const second = run(11, (poll) => {
      lastPoll = poll;
      // The claim's signal: the backend dropped the target.
      if (poll === 20) {
        atPrompt = new Set();
        taken = followPrompts(taken, atPrompt);
      }
      // The first message's turn ended.
      if (poll === 40) {
        atPrompt = new Set([2]);
        taken = followPrompts(taken, atPrompt);
      }
    });
    let pastedAt = 0;
    second.deps.paste = (text) => {
      second.log.push(`paste:${text}`);
      pastedAt = lastPoll;
      return Promise.resolve();
    };
    expect(await deliverAutomatically(second.deps, PATIENT, 10)).toBe("pasted");
    expect(second.log).toEqual(["take", "paste:m11", "enter", "close"]);
    // It went only after the Stop, and took the prompt in its turn.
    expect(pastedAt).toBe(40);
    expect(taken.get(2)?.by).toBe(11);
  });
});

describe("ownLineKey", () => {
  const keys = (sequence: string[]): boolean[] => {
    let line = false;
    return sequence.map((key) => {
      const step = ownLineKey(line, key);
      line = step.line;
      return step.sent;
    });
  };

  it("counts an Enter that sends a line the person typed", () => {
    expect(keys(["f", "i", "x", "\r"])).toEqual([false, false, false, true]);
    expect(keys(["café 👋", "\r"])).toEqual([false, true]);
  });

  it("does not count a bare Enter or arrows and Enter on a dialog", () => {
    expect(keys(["\r"])).toEqual([false]);
    expect(keys(["\x1b[B", "\x1b[B", "\r"])).toEqual([false, false, false]);
    expect(keys(["\x1b", "\t", "\x7f", "\r"])).toEqual([false, false, false, false]);
  });

  it("starts over after Enter or Ctrl+C", () => {
    expect(keys(["a", "\r", "\r"])).toEqual([false, true, false]);
    expect(keys(["a", "\x03", "\r"])).toEqual([false, false, false]);
  });
});

describe("emptyInputCounts", () => {
  const untouched = { resumed: true, undisturbed: true };

  it("counts for the introduction to a resumed session nobody used yet", () => {
    expect(emptyInputCounts({ fromName: null }, untouched)).toBe(true);
  });

  it("never counts for a member's message, an interrupted or a new session", () => {
    expect(emptyInputCounts({ fromName: "app" }, untouched)).toBe(false);
    expect(emptyInputCounts({ fromName: null }, { ...untouched, undisturbed: false })).toBe(false);
    expect(emptyInputCounts({ fromName: null }, { ...untouched, resumed: false })).toBe(false);
  });
});

describe("deliveryPatience", () => {
  it("lets a member's message wait for a working target", () => {
    for (const worked of [false, true]) {
      expect(deliveryPatience({ fromName: "app" }, worked)).toEqual({
        waitWhileWorking: true,
        patienceMs: MESSAGE_PATIENCE_MS,
        typingPatienceMs: TYPING_PATIENCE_MS,
      });
    }
  });

  it("gives the first introduction a few seconds only: a trust dialog may wait for Enter", () => {
    expect(deliveryPatience({ fromName: null }, false)).toEqual({
      waitWhileWorking: false,
      patienceMs: INTRO_PATIENCE_MS,
      typingPatienceMs: TYPING_PATIENCE_MS,
    });
  });

  it("lets a later introduction to a session that worked wait like a message", () => {
    expect(deliveryPatience({ fromName: null }, true)).toEqual(
      deliveryPatience({ fromName: "app" }, true),
    );
  });

  it("gives a resumed session time to load its conversation", async () => {
    const patience = deliveryPatience({ fromName: null }, false, true);
    expect(patience).toEqual({
      waitWhileWorking: false,
      patienceMs: MESSAGE_PATIENCE_MS,
      typingPatienceMs: TYPING_PATIENCE_MS,
    });
    // Linked again right after the restart: nothing on screen yet, then the empty input line.
    const loading = { ...QUIET, state: "idle" as const, reason: null, endedBy: null };
    const box = fake({}, loading);
    let polls = 0;
    box.deps.wait = () => {
      polls += 1;
      if (polls === (INTRO_PATIENCE_MS * 2) / AUTO_POLL_MS)
        box.facts.current = { ...loading, emptyInput: true };
      return Promise.resolve();
    };
    expect(await deliverAutomatically(box.deps, patience, 10)).toBe("pasted");
    expect(box.log).toEqual(["take", "paste:[Message]\n| hi", "enter", "close"]);
    // A dialog instead of the input line gets no Enter; the message becomes a card.
    const dialog = fake({}, { ...loading, asks: true });
    expect(await deliverAutomatically(dialog.deps, patience, 10)).toBe("timeout");
    expect(dialog.log).toEqual([]);
  });

  it("delivers a follow-up introduction after the target's work instead of a card", async () => {
    const working = { ...QUIET, state: "working" as const, reason: null, endedBy: null };
    const box = fake({}, working);
    let polls = 0;
    box.deps.wait = () => {
      polls += 1;
      // Far longer than the first introduction's patience.
      if (polls === (INTRO_PATIENCE_MS * 3) / AUTO_POLL_MS) box.facts.current = QUIET;
      return Promise.resolve();
    };
    const patience = deliveryPatience({ fromName: null }, true);
    expect(await deliverAutomatically(box.deps, patience, 10)).toBe("pasted");
    // The first one, to a session that never finished a task, becomes a card.
    const fresh = fake({}, working);
    const first = deliveryPatience({ fromName: null }, false);
    expect(await deliverAutomatically(fresh.deps, first, 10)).toBe("timeout");
  });
});
