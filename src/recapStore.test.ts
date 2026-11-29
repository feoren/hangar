import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bindRecap,
  forgetRecap,
  noteAttention,
  noteTask,
  noteTestRun,
  recapOf,
  resetRecaps,
  seedRecap,
  subscribeRecaps,
} from "./recapStore";
import { EMPTY_RECAP, restoredRecap } from "./sessionRecap";

const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";

afterEach(() => {
  resetRecaps();
});

describe("the recap store", () => {
  it("keeps a session's task, question and test run by its terminal's key", () => {
    bindRecap(3, KEY);
    noteTask(KEY, "fix the marker");
    noteAttention(KEY, "attention", "permission");
    noteTestRun(KEY, { tool: "jest", verdict: "passed", failed: 0, passed: 4, at: 1 });
    expect(recapOf(KEY)).toEqual({
      task: { kind: "shown", text: "fix the marker" },
      question: { kind: "permission", restored: false },
      tests: { tool: "jest", verdict: "passed", failed: 0, passed: 4, at: 1 },
      restored: false,
    });
  });

  it("reports changes only, for saving the workspace", () => {
    const changed = vi.fn();
    const stop = subscribeRecaps(changed);
    noteAttention(KEY, "idle", null);
    noteAttention(KEY, "working", null);
    expect(changed).not.toHaveBeenCalled();
    noteTask(KEY, "go on");
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    noteTask(KEY, "and again");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("holds a recap read back from the workspace before the session has an id", () => {
    seedRecap(KEY, restoredRecap({ question: "question" }));
    bindRecap(-1, KEY);
    // The placeholder started its process: the same terminal, a new id.
    bindRecap(7, KEY);
    expect(recapOf(KEY)?.question).toEqual({ kind: "question", restored: true });
    seedRecap(KEY, EMPTY_RECAP);
    expect(recapOf(KEY)).not.toBeNull();
  });

  it("forgets a closed session's recap", () => {
    bindRecap(3, KEY);
    noteTask(KEY, "fix the marker");
    forgetRecap(3);
    expect(recapOf(KEY)).toBeNull();
    forgetRecap(3);
  });
});
