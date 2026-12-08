import { describe, expect, it } from "vitest";

import {
  BRAIN_HEIGHT,
  clampFontSize,
  CLOSED_AGENT_GROUPS_MAX,
  CLOSED_SUB_AGENT_TREES_MAX,
  dragGroupHeights,
  clampNotesWidth,
  clampSidebarWidth,
  DEFAULT_LAYOUT,
  fitGroupHeights,
  FOOTER_HEIGHT,
  forgetSubAgentTree,
  GROUP_FLOOR,
  groupHeights,
  groupLimits,
  isGroupOpen,
  isSubAgentTreeOpen,
  openGroup,
  NOTES_WIDTH,
  OVERLAY_BELOW,
  OVERLAY_GAP,
  parseLayout,
  placeNotes,
  RECENT_HEIGHT,
  SIDEBAR_WIDTH,
  TERMINAL_MIN_WIDTH,
  toggleAgentGroup,
  toggleGroup,
  toggleSubAgentTree,
  withGroupHeights,
} from "./layout";
import { linkBoxKey } from "./linkBoxes";

describe("limits", () => {
  it("sidebar width stays within the allowed range", () => {
    expect(SIDEBAR_WIDTH.min).toBe(305);
    expect(SIDEBAR_WIDTH.max).toBe(505);
    expect(clampSidebarWidth(50)).toBe(305);
    expect(clampSidebarWidth(304)).toBe(305);
    expect(clampSidebarWidth(5000)).toBe(505);
    expect(clampSidebarWidth(320.6)).toBe(321);
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_WIDTH.min);
  });

  it("font size stays within the allowed range", () => {
    expect(clampFontSize(2)).toBe(9);
    expect(clampFontSize(99)).toBe(28);
    expect(clampFontSize(15)).toBe(15);
  });

  it("notes panel leaves room for the terminal", () => {
    expect(NOTES_WIDTH.min).toBe(305);
    expect(NOTES_WIDTH.max).toBe(505);
    expect(clampNotesWidth(100)).toBe(305);
    expect(clampNotesWidth(5000)).toBe(505);
    expect(clampNotesWidth(600, 800)).toBe(480);
    // Very narrow window: the minimum wins.
    expect(clampNotesWidth(600, 300)).toBe(NOTES_WIDTH.min);
  });
});

describe("fitGroupHeights", () => {
  const wanted = { secondBrain: 172, recentlyOpened: 200, newSession: 330 };

  it("keeps the remembered heights while they fit", () => {
    expect(fitGroupHeights(wanted, 1000)).toEqual(wanted);
    expect(fitGroupHeights(wanted, 702)).toEqual(wanted);
    // Not measured yet: only each group's own limits apply.
    expect(fitGroupHeights({ newSession: 5000, recentlyOpened: 1 }, Infinity)).toEqual({
      newSession: FOOTER_HEIGHT.max,
      recentlyOpened: RECENT_HEIGHT.min,
    });
  });

  it("leaves out groups that are closed or not shown", () => {
    expect(fitGroupHeights({}, 500)).toEqual({});
    expect(fitGroupHeights({ newSession: 330 }, 500)).toEqual({ newSession: 330 });
  });

  it("lets Recently opened give way first, then Second Brain, then New session", () => {
    expect(fitGroupHeights(wanted, 650)).toEqual({ ...wanted, recentlyOpened: 148 });
    expect(fitGroupHeights(wanted, 550)).toEqual({
      secondBrain: 550 - RECENT_HEIGHT.min - 330,
      recentlyOpened: RECENT_HEIGHT.min,
      newSession: 330,
    });
    expect(fitGroupHeights(wanted, 400)).toEqual({
      secondBrain: BRAIN_HEIGHT.min,
      recentlyOpened: RECENT_HEIGHT.min,
      newSession: 400 - BRAIN_HEIGHT.min - RECENT_HEIGHT.min,
    });
  });

  it("never lets the sum overflow while the groups' floors fit", () => {
    for (const room of [700, 520, 380, 300, 240, 160, 120]) {
      const fitted = fitGroupHeights(wanted, room);
      const sum = Object.values(fitted).reduce((a, b) => a + b, 0);
      expect(sum).toBeLessThanOrEqual(room);
      for (const height of Object.values(fitted))
        expect(height).toBeGreaterThanOrEqual(GROUP_FLOOR);
    }
  });

  it("goes below the minimums down to the floor in a very small window", () => {
    const tiny = fitGroupHeights(wanted, 200);
    // New session keeps its minimum until the others reach their floor.
    expect(tiny).toEqual({
      secondBrain: 200 - GROUP_FLOOR - FOOTER_HEIGHT.min,
      recentlyOpened: GROUP_FLOOR,
      newSession: FOOTER_HEIGHT.min,
    });
    expect(fitGroupHeights(wanted, 150)).toEqual({
      secondBrain: GROUP_FLOOR,
      recentlyOpened: GROUP_FLOOR,
      newSession: 150 - 2 * GROUP_FLOOR,
    });
    // Not even the floors fit: they stay, the rest overflows.
    expect(fitGroupHeights(wanted, 50)).toEqual({
      secondBrain: GROUP_FLOOR,
      recentlyOpened: GROUP_FLOOR,
      newSession: GROUP_FLOOR,
    });
    expect(fitGroupHeights(wanted, -10)).toEqual(fitGroupHeights(wanted, 0));
    expect(fitGroupHeights(wanted, Number.NaN)).toEqual(fitGroupHeights(wanted, 0));
  });

  it("keeps Recently opened within its content", () => {
    const caps = { recentlyOpened: 120 };
    expect(fitGroupHeights(wanted, 1000, caps).recentlyOpened).toBe(120);
    // A content shorter than the minimum is the minimum as well: no space below the last row.
    expect(fitGroupHeights(wanted, 1000, { recentlyOpened: 60 }).recentlyOpened).toBe(60);
    expect(groupLimits("recentlyOpened", { recentlyOpened: 60 })).toEqual({ min: 60, max: 60 });
    expect(groupLimits("recentlyOpened", { recentlyOpened: 9999 })).toEqual({
      min: RECENT_HEIGHT.min,
      max: RECENT_HEIGHT.max,
    });
    expect(groupLimits("newSession")).toEqual({ min: FOOTER_HEIGHT.min, max: FOOTER_HEIGHT.max });
  });
});

describe("dragGroupHeights", () => {
  // At 912 px with every group open, the session list stands at its minimum.
  const full = { secondBrain: 172, recentlyOpened: 131, newSession: 330 };
  const room = 633;

  it("takes the session list's free room first", () => {
    const start = { secondBrain: 172, recentlyOpened: 120, newSession: 330 };
    expect(dragGroupHeights("secondBrain", start, 40, 700)).toEqual({ ...start, secondBrain: 212 });
    expect(dragGroupHeights("newSession", start, 40, 700)).toEqual({ ...start, newSession: 370 });
    // The free room runs out after 78 px; then the group right above gives way.
    expect(dragGroupHeights("newSession", start, 100, 700)).toEqual({
      ...start,
      recentlyOpened: 98,
      newSession: 430,
    });
  });

  it("lets the open group right above give way while the list is at its minimum", () => {
    expect(dragGroupHeights("recentlyOpened", full, 50, room)).toEqual({
      ...full,
      secondBrain: 122,
      recentlyOpened: 181,
    });
    expect(dragGroupHeights("newSession", full, 30, room)).toEqual({
      ...full,
      recentlyOpened: 101,
      newSession: 360,
    });
    // Down to the minimum only, then the line stops.
    expect(dragGroupHeights("newSession", full, 500, room)).toEqual({
      ...full,
      recentlyOpened: RECENT_HEIGHT.min,
      newSession: 330 + 131 - RECENT_HEIGHT.min,
    });
    // A closed group in between does not count: the next open one above gives way.
    const noRecent = { secondBrain: 172, newSession: 330 };
    expect(dragGroupHeights("newSession", noRecent, 20, 502)).toEqual({
      secondBrain: 152,
      newSession: 350,
    });
  });

  it("stops the top group when the list has no room left", () => {
    expect(dragGroupHeights("secondBrain", full, 80, room)).toBe(full);
    expect(
      dragGroupHeights("recentlyOpened", { recentlyOpened: 131, newSession: 330 }, 80, 461),
    ).toEqual({
      recentlyOpened: 131,
      newSession: 330,
    });
  });

  it("never changes the groups below the line", () => {
    for (const delta of [-200, -30, 0, 30, 200]) {
      const brain = dragGroupHeights("secondBrain", full, delta, room);
      expect(brain.recentlyOpened).toBe(full.recentlyOpened);
      expect(brain.newSession).toBe(full.newSession);
      const recent = dragGroupHeights("recentlyOpened", full, delta, room);
      expect(recent.newSession).toBe(full.newSession);
    }
  });

  it("shrinks down to the minimum and gives the room to the list", () => {
    expect(dragGroupHeights("newSession", full, -50, room)).toEqual({ ...full, newSession: 280 });
    expect(dragGroupHeights("newSession", full, -900, room)).toEqual({
      ...full,
      newSession: FOOTER_HEIGHT.min,
    });
    expect(dragGroupHeights("secondBrain", full, 0, room)).toBe(full);
    expect(dragGroupHeights("secondBrain", full, Number.NaN, room)).toBe(full);
  });

  it("keeps each group within its limits and the sum within the room", () => {
    expect(dragGroupHeights("newSession", { newSession: 330 }, 5000, Infinity)).toEqual({
      newSession: FOOTER_HEIGHT.max,
    });
    const caps = { recentlyOpened: 140 };
    expect(dragGroupHeights("recentlyOpened", full, 60, 700, caps).recentlyOpened).toBe(140);
    for (const group of ["secondBrain", "recentlyOpened", "newSession"] as const) {
      for (const delta of [-300, -40, 15, 90, 400]) {
        const next = dragGroupHeights(group, full, delta, room);
        expect(Object.values(next).reduce((x, y) => x + y, 0)).toBeLessThanOrEqual(room);
        // What a drag shows, a window change keeps.
        expect(fitGroupHeights(next, room)).toEqual(next);
      }
    }
  });
});

describe("group heights in the layout", () => {
  it("reads and writes each group's own field", () => {
    expect(groupHeights(DEFAULT_LAYOUT)).toEqual({
      secondBrain: BRAIN_HEIGHT.default,
      recentlyOpened: RECENT_HEIGHT.default,
      newSession: FOOTER_HEIGHT.default,
    });
    const taller = withGroupHeights(DEFAULT_LAYOUT, { recentlyOpened: 260 });
    expect(taller.recentHeight).toBe(260);
    expect(groupHeights(taller).recentlyOpened).toBe(260);
    expect(withGroupHeights(taller, { recentlyOpened: 260 })).toBe(taller);
    expect(withGroupHeights(DEFAULT_LAYOUT, {})).toBe(DEFAULT_LAYOUT);
    const both = withGroupHeights(DEFAULT_LAYOUT, { secondBrain: 220, newSession: 280 });
    expect(both.brainHeight).toBe(220);
    expect(both.footerHeight).toBe(280);
    expect(both.recentHeight).toBe(RECENT_HEIGHT.default);
  });
});

describe("placeNotes", () => {
  it("docks next to the terminal while both minimum widths fit", () => {
    expect(placeNotes(380, 1200, 1472)).toEqual({ mode: "docked", width: 380 });
    // Preferred width too wide: the terminal keeps 320 px.
    expect(placeNotes(900, 800, 1072)).toEqual({ mode: "docked", width: 800 - TERMINAL_MIN_WIDTH });
    expect(placeNotes(380, TERMINAL_MIN_WIDTH + NOTES_WIDTH.min, 1000)).toEqual({
      mode: "docked",
      width: NOTES_WIDTH.min,
    });
  });

  it("lies over the window below 900 px or when both do not fit", () => {
    expect(placeNotes(380, 628, OVERLAY_BELOW - 1)).toEqual({ mode: "overlay", width: 380 });
    const tight = TERMINAL_MIN_WIDTH + NOTES_WIDTH.min - 1;
    expect(placeNotes(380, tight, 1200)).toEqual({ mode: "overlay", width: 380 });
    expect(placeNotes(380, 200, 400)).toEqual({ mode: "overlay", width: 400 - OVERLAY_GAP });
    expect(placeNotes(100, 500, 720)).toEqual({ mode: "overlay", width: NOTES_WIDTH.min });
  });

  it("tolerates nonsensical widths", () => {
    expect(placeNotes(380, -50, 0)).toEqual({ mode: "overlay", width: 0 });
    expect(placeNotes(Number.NaN, 1000, 1300).mode).toBe("docked");
  });
});

describe("parseLayout", () => {
  it("returns defaults for missing or broken storage", () => {
    expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout("{broken")).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout("42")).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout("null")).toEqual(DEFAULT_LAYOUT);
  });

  it("takes valid values and clamps them", () => {
    const layout = parseLayout(
      JSON.stringify({ sidebarWidth: 9999, footerHeight: 250, collapsed: true, fontSize: 16 }),
    );
    expect(layout).toEqual({
      sidebarWidth: SIDEBAR_WIDTH.max,
      footerHeight: 250,
      brainHeight: BRAIN_HEIGHT.default,
      recentHeight: RECENT_HEIGHT.default,
      collapsed: true,
      closedGroups: [],
      closedAgentGroups: [],
      closedSubAgentTrees: [],
      crewFolded: false,
      fontSize: 16,
      sideOpen: false,
      sideTab: "notes",
      notesWidth: NOTES_WIDTH.default,
      snapLayout: "single",
      paneRatios: {},
      paneViews: {},
      subAgentRatios: null,
      brain: { docked: false, folder: null },
    });
  });

  it("clamps remembered widths from before the 305 to 505 px range", () => {
    const narrow = parseLayout(JSON.stringify({ sidebarWidth: 220, notesWidth: 240 }));
    expect(narrow.sidebarWidth).toBe(305);
    expect(narrow.notesWidth).toBe(305);
    const wide = parseLayout(JSON.stringify({ sidebarWidth: 560, notesWidth: 900 }));
    expect(wide.sidebarWidth).toBe(505);
    expect(wide.notesWidth).toBe(505);
  });

  it("replaces wrong types individually", () => {
    const layout = parseLayout(
      JSON.stringify({ sidebarWidth: "wide", collapsed: "yes", sideOpen: 1, notesWidth: "x" }),
    );
    expect(layout.sidebarWidth).toBe(DEFAULT_LAYOUT.sidebarWidth);
    expect(layout.collapsed).toBe(false);
    expect(layout.sideOpen).toBe(false);
    expect(layout.notesWidth).toBe(NOTES_WIDTH.default);
  });

  it("reads the groups' heights within their limits, and older layouts without them", () => {
    const old = parseLayout(JSON.stringify({ footerHeight: 250 }));
    expect(old.footerHeight).toBe(250);
    expect(old.brainHeight).toBe(BRAIN_HEIGHT.default);
    expect(old.recentHeight).toBe(RECENT_HEIGHT.default);
    const stored = parseLayout(JSON.stringify({ brainHeight: 240, recentHeight: 120.4 }));
    expect(stored.brainHeight).toBe(240);
    expect(stored.recentHeight).toBe(120);
    const wild = parseLayout(
      JSON.stringify({ footerHeight: 99999, brainHeight: 3, recentHeight: "tall" }),
    );
    expect(wild.footerHeight).toBe(FOOTER_HEIGHT.max);
    expect(wild.brainHeight).toBe(BRAIN_HEIGHT.min);
    expect(wild.recentHeight).toBe(RECENT_HEIGHT.default);
  });

  it("remembers the right panel and reads the older notes flag", () => {
    const layout = parseLayout(JSON.stringify({ notesOpen: true, notesWidth: 420 }));
    expect(layout.sideOpen).toBe(true);
    expect(layout.sideTab).toBe("notes");
    expect(layout.notesWidth).toBe(420);
    const changes = parseLayout(JSON.stringify({ sideOpen: true, sideTab: "changes" }));
    expect(changes.sideTab).toBe("changes");
    expect(parseLayout(JSON.stringify({ sideTab: "files" })).sideTab).toBe("files");
    expect(parseLayout(JSON.stringify({ sideTab: "tree" })).sideTab).toBe("notes");
  });

  it("remembers the snap layout and ignores unknown ones", () => {
    expect(parseLayout(JSON.stringify({ snapLayout: "mainStack" })).snapLayout).toBe("mainStack");
    expect(parseLayout(JSON.stringify({ snapLayout: "triple" })).snapLayout).toBe("triple");
    expect(parseLayout(JSON.stringify({ snapLayout: "columns3" })).snapLayout).toBe("single");
    expect(parseLayout(JSON.stringify({ snapLayout: 2 })).snapLayout).toBe("single");
    expect(parseLayout(JSON.stringify({})).snapLayout).toBe("single");
  });

  it("remembers the pane sizes per snap layout and drops invalid ones", () => {
    const layout = parseLayout(
      JSON.stringify({
        snapLayout: "pair",
        paneRatios: { pair: [0.7], quad: [0.4, "x"], triple: [0.6, 0.5], mainStack: [0.5, 0.3] },
      }),
    );
    expect(layout.paneRatios).toEqual({ pair: [0.7], mainStack: [0.5, 0.3] });
    expect(parseLayout(JSON.stringify({ paneRatios: "wide" })).paneRatios).toEqual({});
    expect(parseLayout(JSON.stringify({})).paneRatios).toEqual({});
  });

  it("remembers what each pane shows per snap layout and drops invalid views", () => {
    const layout = parseLayout(
      JSON.stringify({ paneViews: { quad: { brain: 3, subAgents: 1 }, pair: { brain: 2 } } }),
    );
    expect(layout.paneViews).toEqual({ quad: { brain: 3, subAgents: 1 } });
    expect(parseLayout(JSON.stringify({ paneViews: "brain" })).paneViews).toEqual({});
    // Layouts saved before panes could show a view: sessions in every pane.
    expect(parseLayout(JSON.stringify({})).paneViews).toEqual({});
  });

  it("remembers the sub-agent view's width apart from the split view", () => {
    const layout = parseLayout(
      JSON.stringify({ paneRatios: { pair: [0.4] }, subAgentRatios: [0.62] }),
    );
    expect(layout.subAgentRatios).toEqual([0.62]);
    expect(layout.paneRatios).toEqual({ pair: [0.4] });
    expect(parseLayout(JSON.stringify({ subAgentRatios: [1.2] })).subAgentRatios).toBeNull();
    expect(parseLayout(JSON.stringify({})).subAgentRatios).toBeNull();
  });

  it("migrates the split mode stored before 0.3", () => {
    expect(parseLayout(JSON.stringify({ splitMode: "single" })).snapLayout).toBe("single");
    expect(parseLayout(JSON.stringify({ splitMode: "columns" })).snapLayout).toBe("pair");
    expect(parseLayout(JSON.stringify({ splitMode: "grid" })).snapLayout).toBe("quad");
    expect(parseLayout(JSON.stringify({ splitMode: "quad" })).snapLayout).toBe("quad");
    expect(parseLayout(JSON.stringify({ splitMode: "stack" })).snapLayout).toBe("single");
    // A stored layout wins over the old field.
    expect(
      parseLayout(JSON.stringify({ splitMode: "grid", snapLayout: "triple" })).snapLayout,
    ).toBe("triple");
    expect("splitMode" in parseLayout(JSON.stringify({ splitMode: "grid" }))).toBe(false);
  });
});

describe("sidebar groups", () => {
  it("are all open initially", () => {
    expect(isGroupOpen(DEFAULT_LAYOUT, "newSession")).toBe(true);
    expect(DEFAULT_LAYOUT.closedAgentGroups).toEqual([]);
  });

  it("expand and collapse", () => {
    const one = toggleGroup(DEFAULT_LAYOUT, "newSession");
    expect(isGroupOpen(one, "newSession")).toBe(false);
    expect(one.closedGroups).toEqual(["newSession"]);
    expect(toggleGroup(one, "newSession").closedGroups).toEqual([]);
  });

  it("are read robustly: unknown and duplicate entries are dropped", () => {
    const read = (closedGroups: unknown) =>
      parseLayout(JSON.stringify({ closedGroups })).closedGroups;
    expect(read(["newSession", "memos", "newSession", 3])).toEqual(["newSession"]);
    // The notes group of 0.2 is gone: the right panel is the one place for notes.
    expect(read(["newSession", "notes"])).toEqual(["newSession"]);
    // The team group of 0.3 moved into the Team window.
    expect(read(["team", "newSession"])).toEqual(["newSession"]);
    expect(read("newSession")).toEqual([]);
    expect(read(null)).toEqual([]);
    expect(parseLayout(JSON.stringify({ fontSize: 12 })).closedGroups).toEqual([]);
  });

  it("load a layout from the time of the Sessions and Worktrees groups", () => {
    // Both made way for one group per program: their folds are dropped, the programs start open.
    const old = parseLayout(
      JSON.stringify({ sidebarWidth: 330, closedGroups: ["sessions", "worktrees", "newSession"] }),
    );
    expect(old.sidebarWidth).toBe(330);
    expect(old.closedGroups).toEqual(["newSession"]);
    expect(old.closedAgentGroups).toEqual([]);
  });

  it("fold program groups by key and remember them", () => {
    const one = toggleAgentGroup(DEFAULT_LAYOUT, "program:claude");
    const two = toggleAgentGroup(one, "program:pwsh");
    expect(two.closedAgentGroups).toEqual(["program:claude", "program:pwsh"]);
    expect(toggleAgentGroup(two, "program:claude").closedAgentGroups).toEqual(["program:pwsh"]);
    expect(parseLayout(JSON.stringify(two)).closedAgentGroups).toEqual([
      "program:claude",
      "program:pwsh",
    ]);
  });

  it("migrate folds of the agent groups nested in Sessions and Worktrees", () => {
    const read = (closedAgentGroups: unknown) =>
      parseLayout(JSON.stringify({ closedAgentGroups })).closedAgentGroups;
    // Folded among the ordinary sessions: stays folded.
    expect(read(["sessions:claude"])).toEqual(["program:claude"]);
    // A worktree fold alone does not fold the whole program now.
    expect(read(["worktrees:claude"])).toEqual([]);
    expect(read(["worktrees:codex", "sessions:codex", "program:codex"])).toEqual(["program:codex"]);
    // A profile id may hold a colon itself.
    expect(read(["sessions:a:b"])).toEqual(["program:a:b"]);
    expect(read(["sessions:", "program:", "claude", "team:x"])).toEqual([]);
    // Migrating twice changes nothing.
    expect(read(read(["sessions:claude", "program:pwsh"]))).toEqual([
      "program:claude",
      "program:pwsh",
    ]);
  });

  it("keep folds of project groups next to those of program groups", () => {
    const read = (closedAgentGroups: unknown) =>
      parseLayout(JSON.stringify({ closedAgentGroups })).closedAgentGroups;
    expect(read(["project:c:\\src\\hangar", "program:claude", "project:/home/ada/x"])).toEqual([
      "project:c:\\src\\hangar",
      "program:claude",
      "project:/home/ada/x",
    ]);
    expect(read(["project:"])).toEqual([]);
  });

  it("keep folded link group boxes across a restart", () => {
    const read = (closedAgentGroups: unknown) =>
      parseLayout(JSON.stringify({ closedAgentGroups })).closedAgentGroups;
    const box = linkBoxKey(["app", "web"]);
    const folded = toggleAgentGroup(DEFAULT_LAYOUT, box);
    expect(folded.closedAgentGroups).toEqual([box]);
    expect(read(folded.closedAgentGroups)).toEqual([box]);
    expect(read(["program:claude", box])).toEqual(["program:claude", box]);
    expect(read(["link:"])).toEqual([]);
  });

  it("read folded program groups robustly and keep at most the newest ones", () => {
    const read = (closedAgentGroups: unknown) =>
      parseLayout(JSON.stringify({ closedAgentGroups })).closedAgentGroups;
    // Layouts saved before program groups existed start with every group open.
    expect(parseLayout(JSON.stringify({ sidebarWidth: 300 })).closedAgentGroups).toEqual([]);
    expect(read("program:claude")).toEqual([]);
    expect(read(["program:a", 3, null, "", "program:a", "program:" + "x".repeat(201)])).toEqual([
      "program:a",
    ]);
    const many = Array.from(
      { length: CLOSED_AGENT_GROUPS_MAX + 5 },
      (_, i) => `program:${String(i)}`,
    );
    const kept = read(many);
    expect(kept).toHaveLength(CLOSED_AGENT_GROUPS_MAX);
    expect(kept[0]).toBe("program:5");
    let layout = DEFAULT_LAYOUT;
    for (const key of many) layout = toggleAgentGroup(layout, key);
    expect(layout.closedAgentGroups).toHaveLength(CLOSED_AGENT_GROUPS_MAX);
  });
});

describe("crew column fold", () => {
  it("is open by default, also in layouts saved before it could fold", () => {
    expect(DEFAULT_LAYOUT.crewFolded).toBe(false);
    expect(parseLayout(JSON.stringify({ sidebarWidth: 320 })).crewFolded).toBe(false);
  });

  it("stays folded across a restart and ignores other values", () => {
    expect(parseLayout(JSON.stringify({ crewFolded: true })).crewFolded).toBe(true);
    expect(parseLayout(JSON.stringify({ crewFolded: "yes" })).crewFolded).toBe(false);
  });
});

describe("sub-agent trees", () => {
  const read = (closedSubAgentTrees: unknown) =>
    parseLayout(JSON.stringify({ closedSubAgentTrees })).closedSubAgentTrees;

  it("are open by default, also in layouts saved before they could fold", () => {
    expect(DEFAULT_LAYOUT.closedSubAgentTrees).toEqual([]);
    expect(isSubAgentTreeOpen(DEFAULT_LAYOUT, "s-1")).toBe(true);
    expect(parseLayout(JSON.stringify({ sidebarWidth: 320 })).closedSubAgentTrees).toEqual([]);
  });

  it("fold per session by its workspace key and stay folded across a restart", () => {
    const one = toggleSubAgentTree(DEFAULT_LAYOUT, "s-1");
    const two = toggleSubAgentTree(one, "s-2");
    expect(isSubAgentTreeOpen(two, "s-1")).toBe(false);
    expect(isSubAgentTreeOpen(two, "s-3")).toBe(true);
    const restarted = parseLayout(JSON.stringify(two));
    expect(restarted.closedSubAgentTrees).toEqual(["s-1", "s-2"]);
    expect(isSubAgentTreeOpen(restarted, "s-2")).toBe(false);
    const unfolded = toggleSubAgentTree(restarted, "s-1");
    expect(unfolded.closedSubAgentTrees).toEqual(["s-2"]);
    // Nothing else of the layout changes.
    expect({ ...unfolded, closedSubAgentTrees: [] }).toEqual(DEFAULT_LAYOUT);
  });

  it("forget a closed session's fold and leave the layout alone without one", () => {
    const folded = toggleSubAgentTree(toggleSubAgentTree(DEFAULT_LAYOUT, "s-1"), "s-2");
    expect(forgetSubAgentTree(folded, "s-1").closedSubAgentTrees).toEqual(["s-2"]);
    expect(forgetSubAgentTree(folded, "s-9")).toBe(folded);
  });

  it("are read robustly and keep at most the newest folds", () => {
    expect(read("s-1")).toEqual([]);
    expect(read(null)).toEqual([]);
    expect(read(["s-1", 3, null, "", "s-1", "x".repeat(201), "s-2"])).toEqual(["s-1", "s-2"]);
    const many = Array.from({ length: CLOSED_SUB_AGENT_TREES_MAX + 3 }, (_, i) => `s-${String(i)}`);
    const kept = read(many);
    expect(kept).toHaveLength(CLOSED_SUB_AGENT_TREES_MAX);
    expect(kept[0]).toBe("s-3");
    let layout = DEFAULT_LAYOUT;
    for (const key of many) layout = toggleSubAgentTree(layout, key);
    expect(layout.closedSubAgentTrees).toHaveLength(CLOSED_SUB_AGENT_TREES_MAX);
    expect(isSubAgentTreeOpen(layout, "s-0")).toBe(true);
  });
});

describe("openGroup", () => {
  it("opens a closed group and leaves an open one as it is", () => {
    const closed = toggleGroup(DEFAULT_LAYOUT, "newSession");
    expect(openGroup(closed, "newSession").closedGroups).toEqual([]);
    expect(openGroup(DEFAULT_LAYOUT, "newSession")).toBe(DEFAULT_LAYOUT);
  });
});
