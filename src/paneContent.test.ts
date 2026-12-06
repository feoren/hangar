import { describe, expect, it } from "vitest";

import {
  availableViews,
  blockedZones,
  freeZone,
  NO_VIEWS,
  parsePaneViews,
  setPaneView,
  validViews,
  viewAt,
  viewsFor,
  viewsOfferedIn,
  viewsOnScreen,
  withViews,
  type OfferedViews,
} from "./paneContent";

const ALL: OfferedViews = { brain: true, subAgents: true };

describe("setPaneView", () => {
  it("shows a view in a pane and back a session for null", () => {
    const views = setPaneView(NO_VIEWS, "quad", 3, "brain");
    expect(views).toEqual({ brain: 3 });
    expect(setPaneView(views, "quad", 3, null)).toEqual({});
  });

  it("moves a view shown elsewhere instead of showing it twice", () => {
    expect(setPaneView({ brain: 1 }, "quad", 2, "brain")).toEqual({ brain: 2 });
  });

  it("lets the view already in the pane give way to the new one", () => {
    expect(setPaneView({ brain: 1, subAgents: 2 }, "quad", 1, "subAgents")).toEqual({
      subAgents: 1,
    });
  });

  it("keeps one pane for the sessions", () => {
    const views = { brain: 1 } as const;
    expect(setPaneView(views, "pair", 0, "subAgents")).toBe(views);
    const three = { brain: 0, subAgents: 1 } as const;
    expect(setPaneView(three, "triple", 2, "brain")).toEqual({ brain: 2, subAgents: 1 });
  });

  it("changes nothing outside the layout, in the single view or when it is already so", () => {
    const views = { brain: 1 } as const;
    expect(setPaneView(views, "pair", 2, "subAgents")).toBe(views);
    expect(setPaneView(views, "pair", -1, "subAgents")).toBe(views);
    expect(setPaneView(views, "single", 0, "subAgents")).toBe(views);
    expect(setPaneView(views, "pair", 1, "brain")).toBe(views);
    expect(setPaneView(views, "pair", 0, null)).toBe(views);
  });
});

describe("viewAt and blockedZones", () => {
  it("name the view of a pane and the panes the sessions leave out", () => {
    const views = { brain: 2, subAgents: 0 } as const;
    expect(viewAt(views, 2)).toBe("brain");
    expect(viewAt(views, 0)).toBe("subAgents");
    expect(viewAt(views, 1)).toBeNull();
    expect([...blockedZones(views)].sort()).toEqual([0, 2]);
    expect(blockedZones(NO_VIEWS).size).toBe(0);
  });
});

describe("availableViews", () => {
  it("leaves the pane of a view that cannot show to the sessions", () => {
    const views = { brain: 1, subAgents: 2 } as const;
    expect(availableViews(views, ALL)).toBe(views);
    expect(availableViews(views, { brain: false, subAgents: true })).toEqual({ subAgents: 2 });
    expect(availableViews(views, { brain: false, subAgents: false })).toEqual({});
  });
});

describe("viewsOfferedIn", () => {
  it("lists only views that are offered and can show in the pane", () => {
    expect(viewsOfferedIn(NO_VIEWS, "pair", 1, ALL)).toEqual(["subAgents", "brain"]);
    expect(viewsOfferedIn(NO_VIEWS, "pair", 1, { brain: false, subAgents: true })).toEqual([
      "subAgents",
    ]);
  });

  it("keeps the view already in the pane and leaves out one that takes the last session pane", () => {
    // Pair with the brain on the right: the left pane is the last one with a session, so the
    // sub-agents cannot go there; the brain can move there (the session moves right).
    expect(viewsOfferedIn({ brain: 1 }, "pair", 1, ALL)).toEqual(["subAgents", "brain"]);
    expect(viewsOfferedIn({ brain: 1 }, "pair", 0, ALL)).toEqual(["brain"]);
  });
});

describe("freeZone", () => {
  it("takes the last pane beside the focused one and the views", () => {
    expect(freeZone(NO_VIEWS, "quad", 0)).toBe(3);
    expect(freeZone(NO_VIEWS, "quad", 3)).toBe(2);
    expect(freeZone({ brain: 3 }, "quad", 0)).toBe(2);
    expect(freeZone({ brain: 1 }, "pair", 0)).toBeNull();
    expect(freeZone(NO_VIEWS, "single", 0)).toBeNull();
  });
});

describe("viewsFor and withViews", () => {
  it("keep the views per layout and drop a layout without views", () => {
    const stored = withViews({}, "quad", { brain: 3 });
    expect(stored).toEqual({ quad: { brain: 3 } });
    expect(viewsFor(stored, "quad")).toEqual({ brain: 3 });
    expect(viewsFor(stored, "pair")).toBe(NO_VIEWS);
    expect(viewsFor({ single: { brain: 0 } }, "single")).toBe(NO_VIEWS);
    const both = withViews(stored, "pair", { subAgents: 1 });
    expect(both).toEqual({ quad: { brain: 3 }, pair: { subAgents: 1 } });
    expect(withViews(both, "quad", {})).toEqual({ pair: { subAgents: 1 } });
  });
});

describe("parsePaneViews", () => {
  it("reads valid views per layout", () => {
    expect(parsePaneViews({ quad: { brain: 3, subAgents: 1 }, pair: { subAgents: 1 } })).toEqual({
      quad: { brain: 3, subAgents: 1 },
      pair: { subAgents: 1 },
    });
  });

  it("drops anything broken, out of range or without a session pane", () => {
    expect(parsePaneViews(null)).toEqual({});
    expect(parsePaneViews("quad")).toEqual({});
    expect(parsePaneViews([1, 2])).toEqual({});
    expect(
      parsePaneViews({
        single: { brain: 0 },
        pair: { brain: 0, subAgents: 1 },
        triple: { brain: 1, subAgents: 1 },
        quad: { brain: 4 },
        rows: { brain: 0.5 },
        mainStack: { brain: "1", unknown: 2 },
      }),
    ).toEqual({});
  });
});

describe("validViews", () => {
  it("needs distinct panes inside the layout and one left for the sessions", () => {
    expect(validViews("quad", { brain: 0, subAgents: 1 })).toBe(true);
    expect(validViews("pair", { brain: 0, subAgents: 1 })).toBe(false);
    expect(validViews("quad", { brain: 1, subAgents: 1 })).toBe(false);
    expect(validViews("single", { brain: 0 })).toBe(false);
    expect(validViews("single", NO_VIEWS)).toBe(true);
  });
});

describe("viewsOnScreen", () => {
  const views = { subAgents: 1, brain: 2 } as const;
  const screen = { sessions: true, subAgentView: false, active: true, brainPlace: true };

  it("shows the views in their panes while the split view lays out the sessions", () => {
    expect(viewsOnScreen(views, screen)).toEqual({ subAgents: 1, brain: 2 });
    expect(viewsOnScreen(NO_VIEWS, screen)).toEqual({ subAgents: null, brain: null });
  });

  it("never shows the brain in a pane while the big view, the home view or no project is there", () => {
    // The big view and the home view replace the sessions: one WebGL context at a time.
    expect(viewsOnScreen(views, { ...screen, sessions: false })).toEqual({
      subAgents: null,
      brain: null,
    });
    expect(viewsOnScreen(views, { ...screen, brainPlace: false })).toEqual({
      subAgents: 1,
      brain: null,
    });
  });

  it("shows no view while the sub-agent view lays out the panes or no session is active", () => {
    const none = { subAgents: null, brain: null };
    expect(viewsOnScreen(views, { ...screen, subAgentView: true })).toEqual(none);
    expect(viewsOnScreen(views, { ...screen, active: false })).toEqual(none);
  });
});
