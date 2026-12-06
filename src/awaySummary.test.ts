import { describe, expect, it } from "vitest";

import {
  AWAY_AFTER_MS,
  awayNote,
  awayPhase,
  awayText,
  leave,
  returned,
  type AwayFacts,
} from "./awaySummary";
import { createTranslator } from "./i18n";

const MIN = 60_000;

function facts(
  phase: AwayFacts["phase"],
  files: string[] = [],
  workingSince: number | null = null,
) {
  return { phase, files: new Set(files), workingSince } satisfies AwayFacts;
}

describe("awayPhase", () => {
  it("sorts the chips into coarse phases", () => {
    expect(awayPhase("working")).toBe("working");
    expect(awayPhase("done")).toBe("waiting");
    expect(awayPhase("asks")).toBe("asks");
    expect(awayPhase("paused")).toBe("resting");
    expect(awayPhase("failed")).toBe("ended");
    expect(awayPhase("ended")).toBe("ended");
    expect(awayPhase(null)).toBe("other");
  });
});

describe("awayNote", () => {
  it("is silent for a session that did not change", () => {
    expect(awayNote(facts("working", ["a"]), facts("working", ["a"], 0), 5 * MIN)).toBeNull();
    expect(awayNote(facts("resting"), facts("resting"), 5 * MIN)).toBeNull();
  });

  it("is silent for a session that was not there when the window left", () => {
    expect(awayNote(undefined, facts("waiting", ["a"]), 0)).toBeNull();
  });

  it("counts only the files that came in since", () => {
    const note = awayNote(facts("working", ["a", "b"]), facts("waiting", ["a", "b", "c", "d"]), 0);
    expect(note).toEqual({ phase: "waiting", files: 2, workingMs: null });
  });

  it("does not count files that left, such as committed ones", () => {
    const note = awayNote(facts("working", ["a", "b"]), facts("waiting", ["a"]), 0);
    expect(note?.files).toBe(0);
  });

  it("gives the working time of a session that works now", () => {
    const note = awayNote(facts("resting"), facts("working", [], 100), 100 + 12 * MIN);
    expect(note).toEqual({ phase: "working", files: 0, workingMs: 12 * MIN });
  });

  it("reports new files of a session whose state stayed", () => {
    const note = awayNote(facts("working"), facts("working", ["x"], 0), MIN);
    expect(note?.files).toBe(1);
  });

  it("says nothing of a plain session that only left the known states", () => {
    expect(awayNote(facts("working"), facts("other"), 0)).toBeNull();
  });
});

describe("leave and returned", () => {
  const before = new Map([[1, facts("working")]]);
  const after = new Map([[1, facts("waiting", ["a"])]]);

  it("keeps the first moment the window left", () => {
    const first = leave(null, 100, before);
    expect(leave(first, 900, new Map())).toBe(first);
  });

  it("says nothing before the threshold", () => {
    const state = leave(null, 0, before);
    expect(returned(state, AWAY_AFTER_MS - 1, after, new Set()).size).toBe(0);
  });

  it("says what changed once the threshold is reached", () => {
    const state = leave(null, 0, before);
    const notes = returned(state, AWAY_AFTER_MS, after, new Set());
    expect(notes.get(1)).toEqual({ phase: "waiting", files: 1, workingMs: null });
  });

  it("leaves out the sessions the person looks at", () => {
    const state = leave(null, 0, before);
    expect(returned(state, AWAY_AFTER_MS, after, new Set([1])).size).toBe(0);
  });

  it("says nothing without a departure", () => {
    expect(returned(null, AWAY_AFTER_MS * 5, after, new Set()).size).toBe(0);
  });
});

describe("awayText", () => {
  const en = createTranslator("en");
  const de = createTranslator("de");

  it("tells a finished session with its files and that it waits", () => {
    const note = { phase: "waiting", files: 3, workingMs: null } as const;
    expect(awayText(note, "en", en)).toBe("Done · Files changed: 3 · Waiting for you");
    expect(awayText(note, "de", de)).toBe("Fertig · Dateien geändert: 3 · Wartet auf dich");
  });

  it("tells how long a session works", () => {
    expect(awayText({ phase: "working", files: 0, workingMs: 12 * MIN }, "en", en)).toBe(
      "Working for 12 min",
    );
    expect(awayText({ phase: "working", files: 0, workingMs: 20_000 }, "en", en)).toBe("Working");
  });

  it("asks for the answer without calling the session done", () => {
    expect(awayText({ phase: "asks", files: 0, workingMs: null }, "en", en)).toBe(
      "Needs your answer",
    );
  });

  it("names an ended session and leaves out a zero file count", () => {
    expect(awayText({ phase: "ended", files: 0, workingMs: null }, "en", en)).toBe("Ended");
  });
});
