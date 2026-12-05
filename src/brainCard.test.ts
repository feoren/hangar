import { describe, expect, it } from "vitest";

import type { Core } from "./brainActivity";
import {
  CARD_GAP,
  CARD_MARGIN,
  contextTargets,
  newSessionProgram,
  placeCard,
  workersOn,
  type TargetSession,
} from "./brainCard";

const STAGE = { width: 800, height: 500 };
const CARD = { width: 260, height: 150 };

/** The card lies wholly inside the stage, with the margin to spare. */
function inside(placement: { left: number; top: number }, card = CARD, stage = STAGE): boolean {
  return (
    placement.left >= CARD_MARGIN &&
    placement.top >= CARD_MARGIN &&
    placement.left + card.width <= stage.width - CARD_MARGIN &&
    placement.top + card.height <= stage.height - CARD_MARGIN
  );
}

describe("placeCard", () => {
  it("sits above the neuron, centered, its arrow on the neuron", () => {
    const placed = placeCard({ x: 400, y: 300 }, CARD, STAGE);
    expect(placed.side).toBe("above");
    expect(placed.top).toBe(300 - CARD_GAP - CARD.height);
    expect(placed.left).toBe(400 - CARD.width / 2);
    expect(placed.arrow).toBe(CARD.width / 2);
  });

  it("goes below a neuron near the top", () => {
    const placed = placeCard({ x: 400, y: 60 }, CARD, STAGE);
    expect(placed.side).toBe("below");
    expect(placed.top).toBe(60 + CARD_GAP);
    expect(inside(placed)).toBe(true);
  });

  it("stays in the stage at the edges, the arrow still on the neuron", () => {
    const left = placeCard({ x: 20, y: 300 }, CARD, STAGE);
    expect(left.left).toBe(CARD_MARGIN);
    expect(inside(left)).toBe(true);
    // The arrow keeps clear of the rounded corner.
    expect(left.arrow).toBe(16);
    const right = placeCard({ x: 790, y: 300 }, CARD, STAGE);
    expect(inside(right)).toBe(true);
    expect((right.arrow ?? 0) + right.left).toBeLessThanOrEqual(790);
  });

  it("takes the side with more room when neither fits, and still stays in", () => {
    const low = { width: 800, height: 200 };
    const placed = placeCard({ x: 400, y: 150 }, CARD, low);
    expect(placed.side).toBe("above");
    expect(placed.top).toBe(CARD_MARGIN);
    const high = placeCard({ x: 400, y: 40 }, CARD, low);
    expect(high.side).toBe("below");
    expect(high.top + CARD.height).toBeLessThanOrEqual(low.height - CARD_MARGIN);
  });

  it("drops the arrow for a neuron out of view and keeps the card at the edge", () => {
    const placed = placeCard({ x: -40, y: 900 }, CARD, STAGE);
    expect(placed.arrow).toBeNull();
    expect(inside(placed)).toBe(true);
  });

  it("starts a card larger than the stage at the margin", () => {
    const tiny = { width: 200, height: 120 };
    const placed = placeCard({ x: 100, y: 60 }, CARD, tiny);
    expect(placed.left).toBe(CARD_MARGIN);
    expect(placed.top).toBe(CARD_MARGIN);
  });
});

describe("contextTargets", () => {
  const session = (id: number, cwd: string, agent = true, running = true): TargetSession => ({
    id,
    title: `S${String(id)}`,
    cwd,
    agent,
    running,
  });

  it("offers running agents in the project's folder, the active one first", () => {
    const sessions = [
      session(1, "C:\\work\\shop"),
      session(2, "C:\\work\\shop", false),
      session(3, "C:\\work\\other"),
      session(4, "c:/work/shop/"),
      session(5, "C:\\work\\shop", true, false),
    ];
    expect(contextTargets(sessions, "C:\\work\\shop", 4).map((s) => s.id)).toEqual([4, 1]);
    expect(contextTargets(sessions, "C:\\work\\shop", 3).map((s) => s.id)).toEqual([1, 4]);
    expect(contextTargets(sessions, "C:\\work\\shop", null).map((s) => s.id)).toEqual([1, 4]);
  });

  it("is empty without a fitting session, so the card offers a new one", () => {
    expect(contextTargets([session(2, "C:\\work\\shop", false)], "C:\\work\\shop", 2)).toEqual([]);
    expect(contextTargets([], "C:\\work\\shop", null)).toEqual([]);
  });
});

describe("newSessionProgram", () => {
  const programs = [
    { id: "pwsh", command: "pwsh.exe" },
    { id: "claude", command: "claude" },
    { id: "codex", command: "codex" },
  ];

  it("starts the program started last when it is an agent", () => {
    expect(newSessionProgram(programs, "codex")?.id).toBe("codex");
  });

  it("falls back to the first agent, never to a shell", () => {
    expect(newSessionProgram(programs, "pwsh")?.id).toBe("claude");
    expect(newSessionProgram(programs, null)?.id).toBe("claude");
    expect(newSessionProgram([{ id: "pwsh", command: "pwsh.exe" }], "pwsh")).toBeUndefined();
  });
});

describe("workersOn", () => {
  it("names the sessions whose agent changed the file", () => {
    const core = (id: number, held: number[]): Core => ({
      id,
      title: `S${String(id)}`,
      look: "working",
      subAgents: 0,
      held,
    });
    const cores = [core(1, [4, 7]), core(2, [9]), core(3, [7])];
    expect(workersOn(cores, 7).map((c) => c.id)).toEqual([1, 3]);
    expect(workersOn(cores, 5)).toEqual([]);
  });
});
