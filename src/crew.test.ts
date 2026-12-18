/// <reference types="node" />
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  BUBBLE_MIN_MS,
  BubbleThrottle,
  CREW_COLUMN_MIN_PANE,
  crewCalmLook,
  crewForm,
  crewLimit,
  crewSizeShown,
  DEFAULT_CREW_SIDE,
  DEFAULT_CREW_SIZE,
  mainAgentState,
  MAX_FILES,
  parseCrewSide,
  parseCrewSize,
  RecentFiles,
  crewOf,
  crewShown,
  crewState,
  crewWatchWanted,
  waitingSubAgents,
  DONE_LINGER_MS,
  MAX_CREW,
  QUIET_SHOWN_MS,
  waitsForDecision,
} from "./crew";
import type { SubAgent } from "./subAgents";

const NOW = 1_000_000_000;

/** No pending decision names a sub-agent. */
const NOBODY: ReadonlySet<string> = new Set();

function agent(id: string, over: Partial<SubAgent> = {}): SubAgent {
  return {
    id,
    description: null,
    agentType: "tester",
    spawnDepth: 1,
    status: "running",
    startedAt: NOW - 60_000,
    lastActivity: NOW - 1000,
    tool: "Read",
    target: "C:\\src\\terminal.ts",
    note: null,
    tokens: null,
    excerpt: null,
    cost: null,
    ...over,
  };
}

describe("state of a crew member", () => {
  it("maps the backend status", () => {
    expect(crewState(agent("a"), NOW, false)).toBe("working");
    expect(crewState(agent("a", { status: "finished" }), NOW, false)).toBe("done");
    expect(crewState(agent("a", { status: "stale" }), NOW, false)).toBe("quiet");
  });

  it("marks the awaited unfinished one as waiting, never a finished one", () => {
    expect(crewState(agent("a"), NOW, true)).toBe("waiting");
    expect(crewState(agent("a", { status: "stale" }), NOW, true)).toBe("waiting");
    expect(crewState(agent("a", { status: "finished" }), NOW, true)).toBe("done");
  });

  it("lets a finished one go after its linger and drops old quiet ones", () => {
    const fresh = agent("a", { status: "finished", lastActivity: NOW - DONE_LINGER_MS });
    const old = agent("a", { status: "finished", lastActivity: NOW - DONE_LINGER_MS - 1 });
    expect(crewState(fresh, NOW, false)).toBe("done");
    expect(crewState(old, NOW, false)).toBeNull();
    // One that finished without a time (seen only after a restart) is history right away.
    expect(crewState(agent("a", { status: "finished", lastActivity: null }), NOW, false)).toBe(
      null,
    );
    const history = agent("a", { status: "stale", lastActivity: NOW - QUIET_SHOWN_MS - 1 });
    expect(crewState(history, NOW, false)).toBeNull();
    // A quiet one without a time would never age, so it is history as well.
    const timeless = agent("a", { status: "stale", lastActivity: null });
    expect(crewState(timeless, NOW, false)).toBeNull();
    expect(crewState(timeless, NOW, true)).toBe("waiting");
  });

  it("waits for a decision only for a gate while the session needs you, never for a bell", () => {
    expect(waitsForDecision("attention", "gate")).toBe(true);
    expect(waitsForDecision("attention", "bell")).toBe(false);
    expect(waitsForDecision("attention", "quiet")).toBe(false);
    expect(waitsForDecision("working", "gate")).toBe(false);
    expect(waitsForDecision(undefined, null)).toBe(false);
  });
});

describe("the crew of a session", () => {
  it("puts the one a decision names first and marks only it", () => {
    const list = [agent("a"), agent("b", { lastActivity: NOW - 10 })];
    expect(crewOf(list, NOW, NOBODY).entries.map((e) => e.state)).toEqual(["working", "working"]);
    const crew = crewOf(list, NOW, new Set(["b"]));
    expect(crew.entries.map((e) => [e.agent.id, e.state])).toEqual([
      ["b", "waiting"],
      ["a", "working"],
    ]);
  });

  it("orders waiting, working, quiet, done and keeps start order within each", () => {
    const list = [
      agent("done1", { status: "finished", lastActivity: NOW - 100 }),
      agent("work1"),
      agent("quiet1", { status: "stale", lastActivity: NOW - 90_000 }),
      agent("work2"),
      agent("wait1"),
      agent("done2", { status: "finished", lastActivity: NOW - 50 }),
      agent("work3", { lastActivity: NOW - 5 }),
    ];
    const ids = crewOf(list, NOW, new Set(["wait1"]), 10).entries.map((e) => e.agent.id);
    expect(ids).toEqual(["wait1", "work1", "work2", "work3", "quiet1", "done1", "done2"]);
    // A newer write does not move anybody within its group.
    const later = list.map((a) => (a.id === "work3" ? { ...a, lastActivity: NOW } : a));
    expect(crewOf(later, NOW, new Set(["wait1"]), 10).entries.map((e) => e.agent.id)).toEqual(ids);
  });

  it("collects the sub-agents the session's decisions name", () => {
    const pending = [
      { sessionId: 1, agents: [] },
      { sessionId: 1, agents: [{ id: "b" }, { id: "c" }] },
      { sessionId: 2, agents: [{ id: "x" }] },
    ];
    expect(waitingSubAgents(pending, 1)).toEqual(new Set(["b", "c"]));
    expect(waitingSubAgents(pending, 3)).toEqual(new Set());
  });

  it("marks nobody for a decision that names nobody, not even the sub-agent quiet since", () => {
    // "a" wrote last before the decision and has been quiet since: once guessed as the awaited
    // one, now the main agent's decision, which no figure stands for.
    const list = [
      agent("a", { lastActivity: NOW - 20_000 }),
      agent("b", { lastActivity: NOW - 500 }),
      agent("c", { status: "stale", lastActivity: NOW - 90_000 }),
    ];
    const pending = [{ sessionId: 1, agents: [] }];
    expect(crewOf(list, NOW, waitingSubAgents(pending, 1)).entries.map((e) => e.state)).toEqual([
      "working",
      "working",
      "quiet",
    ]);
  });

  it("marks exactly the named sub-agents, however they wrote", () => {
    const list = [
      agent("a", { lastActivity: NOW - 20_000 }),
      agent("b", { lastActivity: NOW - 100 }),
      agent("c", { status: "stale", lastActivity: NOW - 90_000 }),
      agent("d", { status: "finished", lastActivity: NOW - 100 }),
    ];
    const pending = [{ sessionId: 1, agents: [{ id: "b" }, { id: "c" }, { id: "d" }] }];
    // Several can wait at once and stand first; a finished one stays done.
    expect(crewOf(list, NOW, waitingSubAgents(pending, 1)).entries.map((e) => e.state)).toEqual([
      "waiting",
      "waiting",
      "working",
      "done",
    ]);
    // A name the watch does not know marks nobody.
    expect(crewOf(list, NOW, new Set(["gone"])).entries.some((e) => e.state === "waiting")).toBe(
      false,
    );
  });

  it("shows a finished one for a minute, then leaves it out", () => {
    const minute = agent("b", { status: "finished", lastActivity: NOW - DONE_LINGER_MS });
    const older = agent("c", { status: "finished", lastActivity: NOW - DONE_LINGER_MS - 1 });
    expect(DONE_LINGER_MS).toBe(60_000);
    expect(crewOf([agent("a"), minute, older], NOW, NOBODY).entries.map((e) => e.agent.id)).toEqual(
      ["a", "b"],
    );
  });

  it("caps the crew, keeps the waiting and working ones and counts the rest", () => {
    const list = Array.from({ length: MAX_CREW + 3 }, (_, i) =>
      agent(`a${String(i)}`, i < 3 ? { status: "finished", lastActivity: NOW - 100 } : {}),
    );
    const crew = crewOf(list, NOW, NOBODY);
    expect(crew.entries).toHaveLength(MAX_CREW);
    expect(crew.more).toBe(3);
    expect(crew.entries.every((e) => e.state === "working")).toBe(true);
    // In start order within their group.
    const ids = crew.entries.map((e) => e.agent.id);
    expect(ids).toEqual([...ids].sort());
  });
});

describe("visibility", () => {
  it("shows only when wanted and somebody stands in it", () => {
    const some = crewOf([agent("a")], NOW, NOBODY);
    const none = crewOf([], NOW, NOBODY);
    expect(crewShown(true, some)).toBe(true);
    expect(crewShown(true, none)).toBe(false);
    expect(crewShown(false, some)).toBe(false);
  });

  it("watches only for a session with sub-agents and the switch on", () => {
    expect(crewWatchWanted(true, true)).toBe(true);
    expect(crewWatchWanted(false, true)).toBe(false);
    expect(crewWatchWanted(true, false)).toBe(false);
  });

  it("uses the strip below the column's minimum width for its size and the column from it", () => {
    for (const size of ["figures", "cards", "rows"] as const) {
      expect(crewForm(CREW_COLUMN_MIN_PANE[size] - 1, size)).toBe("strip");
      expect(crewForm(CREW_COLUMN_MIN_PANE[size], size)).toBe("column");
      expect(crewForm(null, size)).toBe("column");
    }
    expect(crewForm(320)).toBe("strip");
    // Cards are the widest column, so they give way to the strip first.
    expect(CREW_COLUMN_MIN_PANE.cards).toBeGreaterThan(CREW_COLUMN_MIN_PANE.figures);
    expect(crewForm(600, "figures")).toBe("column");
    expect(crewForm(600, "cards")).toBe("strip");
  });
});

describe("bubble throttle", () => {
  const want = (text: string, state: "working" | "waiting" | "done" = "working") =>
    new Map([["a", { text, state }]]);

  it("shows the first text at once and holds back changes inside the minimum gap", () => {
    const throttle = new BubbleThrottle();
    expect(throttle.update(want("one"), 0).get("a")).toBe("one");
    expect(throttle.update(want("two"), 400).get("a")).toBe("one");
    expect(throttle.update(want("three"), BUBBLE_MIN_MS - 1).get("a")).toBe("one");
  });

  it("then shows the newest wanted text, not an intermediate one", () => {
    const throttle = new BubbleThrottle();
    throttle.update(want("one"), 0);
    throttle.update(want("two"), 300);
    throttle.update(want("three"), 600);
    expect(throttle.update(want("three"), BUBBLE_MIN_MS).get("a")).toBe("three");
  });

  it("restarts the gap after a change", () => {
    const throttle = new BubbleThrottle();
    throttle.update(want("one"), 0);
    throttle.update(want("two"), BUBBLE_MIN_MS);
    expect(throttle.update(want("three"), BUBBLE_MIN_MS + 100).get("a")).toBe("two");
    expect(throttle.update(want("three"), 2 * BUBBLE_MIN_MS).get("a")).toBe("three");
  });

  it("shows a change of state at once", () => {
    const throttle = new BubbleThrottle();
    throttle.update(want("Reading x"), 0);
    expect(throttle.update(want("I need your OK", "waiting"), 100).get("a")).toBe("I need your OK");
    expect(throttle.update(want("Done", "done"), 150).get("a")).toBe("Done");
  });

  it("is idempotent for the same time and forgets figures that left", () => {
    const throttle = new BubbleThrottle();
    const later = BUBBLE_MIN_MS + 500;
    throttle.update(want("one"), 0);
    expect(throttle.update(want("two"), later).get("a")).toBe("two");
    expect(throttle.update(want("two"), later).get("a")).toBe("two");
    expect(throttle.update(new Map(), later + 100).size).toBe(0);
    expect(throttle.update(want("fresh"), later + 200).get("a")).toBe("fresh");
  });
});

describe("colors of the stages", () => {
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

  it("come from tokens that both themes define", () => {
    for (const token of ["--accent", "--warn", "--ok", "--muted"]) {
      expect(css).toContain(`${token}:`);
      expect(css).toContain(`.crew-item`);
    }
    expect(css).toMatch(/\.crew-item\.state-waiting \{[^}]*--warn/);
    expect(css).toMatch(/\.crew-item\.state-done \{[^}]*--ok/);
    expect(css).toMatch(/\.crew-item\.state-quiet \{[^}]*--muted/);
    // The theme blocks define these tokens for light and dark.
    const light = css.slice(css.indexOf(':root[data-theme="light"]'));
    expect(light).toMatch(/--ok:/);
    expect(light).toMatch(/--warn:/);
    expect(light).toMatch(/--accent:/);
  });

  it("change only colors, with a transition", () => {
    const stage = /\.crew-stage \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(stage).toMatch(/transition:\s*background-color[^;]*,\s*border-color/);
    expect(stage).not.toMatch(/animation|transform/);
  });
});

describe("settings of the crew", () => {
  it("reads size and side backwards compatibly", () => {
    expect(parseCrewSize(undefined)).toBe(DEFAULT_CREW_SIZE);
    expect(DEFAULT_CREW_SIZE).toBe("cards");
    expect(parseCrewSize("rows")).toBe("rows");
    expect(parseCrewSize("figures")).toBe("figures");
    expect(parseCrewSize("huge")).toBe("cards");
    expect(parseCrewSide(undefined)).toBe(DEFAULT_CREW_SIDE);
    expect(DEFAULT_CREW_SIDE).toBe("right");
    expect(parseCrewSide("left")).toBe("left");
    expect(parseCrewSide(3)).toBe("right");
  });

  it("holds more sub-agents in the smaller sizes, the strip keeps the old limit", () => {
    expect(crewLimit("column", "figures")).toBe(MAX_CREW);
    expect(crewLimit("column", "cards")).toBe(8);
    expect(crewLimit("column", "rows")).toBe(10);
    for (const size of ["figures", "cards", "rows"] as const) {
      expect(crewLimit("strip", size)).toBe(MAX_CREW);
    }
  });

  it("uses the calm look when chosen and always in calm mode", () => {
    expect(crewCalmLook(false, false)).toBe(false);
    expect(crewCalmLook(true, false)).toBe(true);
    expect(crewCalmLook(false, true)).toBe(true);
  });

  it("turns figures into cards in calm mode, which takes the figures away", () => {
    expect(crewSizeShown("figures", true)).toBe("cards");
    expect(crewSizeShown("figures", false)).toBe("figures");
    expect(crewSizeShown("rows", true)).toBe("rows");
  });

  it("tells the main agent's state from its session", () => {
    expect(mainAgentState("working")).toBe("working");
    expect(mainAgentState("attention")).toBe("waiting");
    expect(mainAgentState("idle")).toBe("idle");
    expect(mainAgentState(undefined)).toBe("idle");
  });
});

describe("files a sub-agent touched lately", () => {
  const at = (tool: string | null, target: string | null) => [agent("a", { tool, target })];

  it("collects file targets newest first, without repeats, at most three", () => {
    const files = new RecentFiles();
    files.update(at("Read", "C:\\src\\a.ts"));
    files.update(at("Grep", "parseLayout"));
    files.update(at("Edit", "C:\\src\\b.ts"));
    files.update(at("Write", "C:\\src\\c.ts"));
    files.update(at("Read", "C:\\src\\a.ts"));
    const list = files.update(at("MultiEdit", "C:\\src\\d.ts")).get("a");
    expect(list).toEqual(["C:\\src\\d.ts", "C:\\src\\a.ts", "C:\\src\\c.ts"]);
    expect(list).toHaveLength(MAX_FILES);
  });

  it("keeps the same list while nothing new comes and forgets sub-agents that left", () => {
    const files = new RecentFiles();
    const first = files.update(at("Read", "a.ts")).get("a");
    expect(files.update(at("Read", "a.ts")).get("a")).toBe(first);
    expect(files.update(at("Bash", "cargo test")).get("a")).toBe(first);
    expect(files.update([]).size).toBe(0);
    expect(files.update(at(null, null)).get("a")).toEqual([]);
  });

  it("has nothing without targets (excerpts off)", () => {
    const files = new RecentFiles();
    expect(files.update(at("Read", null)).get("a")).toEqual([]);
  });
});
