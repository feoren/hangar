import { describe, expect, it } from "vitest";

import { createTranslator } from "./i18n";
import {
  EMPTY_RECAP,
  parseStoredRecap,
  RECAP_TASK_MAX,
  recapNotes,
  recapTask,
  restoredRecap,
  storeRecap,
  testSummary,
  withAttention,
  withTask,
  withTests,
  type SessionRecap,
} from "./sessionRecap";
import type { TestRun } from "./testRuns";

const english = createTranslator("en");
const german = createTranslator("de");
const AT = new Date(2026, 10, 29, 14, 32).getTime();
const RUN: TestRun = { tool: "cargo", verdict: "failed", failed: 2, passed: 40, at: AT };
/** A made-up token in a shape the secret guard knows, joined at run time like its shared vectors. */
const FAKE_KEY = ["ghp", "_", "MarkerFakeTokenForTestsOnly0123456789"].join("");

describe("the last task", () => {
  it("keeps a prompt cleaned and cut by characters, never in the middle of an emoji", () => {
    expect(recapTask("  fix\tthe \u0007marker\n\nnow ")).toEqual({
      kind: "shown",
      text: "fix the marker now",
    });
    const long = recapTask("\u{1F680}".repeat(RECAP_TASK_MAX + 5));
    expect(long?.kind).toBe("shown");
    const text = long?.kind === "shown" ? long.text : "";
    expect(Array.from(text)).toHaveLength(RECAP_TASK_MAX);
    expect(text.endsWith("\u{1F680}…")).toBe(true);
    expect(recapTask(" \n ")).toBeNull();
  });

  it("hides a prompt that looks like it holds a secret, wherever the key stands", () => {
    expect(recapTask(`use ${FAKE_KEY} for the release`)).toEqual({ kind: "hidden" });
    // Past the cut: the whole prompt is checked before anything of it is kept.
    expect(recapTask(`${"word ".repeat(60)}${FAKE_KEY}`)).toEqual({ kind: "hidden" });
  });

  it("ignores a message Hangar delivered, also one an older version stored", () => {
    const own = "[Message from Hangar (link group)] You are linked with other agents";
    const before = withTask(EMPTY_RECAP, "commit the pages");
    expect(withTask(before, own)).toBe(before);
    expect(parseStoredRecap({ task: { kind: "shown", text: own } })).toBeNull();
  });

  it("drops the test run of the work before", () => {
    const tested = withTests(withTask(EMPTY_RECAP, "fix the marker"), RUN);
    expect(tested.tests).toEqual(RUN);
    expect(withTask(tested, "now the next one").tests).toBeNull();
  });

  it("replaces the last task and answers an open question", () => {
    const asked = withAttention(EMPTY_RECAP, "attention", "bell");
    const next = withTask(asked, "run the tests");
    expect(next).toEqual({ ...EMPTY_RECAP, task: { kind: "shown", text: "run the tests" } });
    expect(withTask(next, "   ")).toBe(next);
  });
});

describe("an open question", () => {
  it("opens with a question, a permission dialog or a gate decision, not when only done", () => {
    expect(withAttention(EMPTY_RECAP, "attention", "bell").question).toEqual({
      kind: "question",
      restored: false,
    });
    expect(withAttention(EMPTY_RECAP, "attention", "permission").question?.kind).toBe("permission");
    expect(withAttention(EMPTY_RECAP, "attention", "gate").question?.kind).toBe("decision");
    expect(withAttention(EMPTY_RECAP, "attention", "quiet")).toBe(EMPTY_RECAP);
  });

  it("closes once the session works again or is done, and an idle state changes nothing", () => {
    const asked = withAttention(EMPTY_RECAP, "attention", "bell");
    expect(withAttention(asked, "working", null).question).toBeNull();
    expect(withAttention(asked, "attention", "quiet").question).toBeNull();
    expect(withAttention(asked, "idle", null)).toBe(asked);
    expect(withAttention(asked, "attention", "bell")).toBe(asked);
  });

  it("stays when read back from the workspace, while the program that started again works", () => {
    const restored = restoredRecap({ question: "permission" });
    expect(restored.question).toEqual({ kind: "permission", restored: true });
    expect(withAttention(restored, "working", null)).toBe(restored);
    expect(withAttention(restored, "attention", "quiet")).toBe(restored);
    expect(withTask(restored, "go on").question).toBeNull();
    expect(withAttention(restored, "attention", "bell").question).toEqual({
      kind: "question",
      restored: false,
    });
  });
});

describe("a recap read back after a restart", () => {
  it("counts as restored until the first new task", () => {
    const restored = restoredRecap({ tests: { ...RUN, passed: 40 } });
    expect(restored.restored).toBe(true);
    expect(withTests(restored, RUN).restored).toBe(true);
    expect(withTask(restored, "go on").restored).toBe(false);
    expect(EMPTY_RECAP.restored).toBe(false);
  });
});

describe("the stored recap", () => {
  const full: SessionRecap = {
    task: { kind: "shown", text: "fix the marker" },
    question: { kind: "decision", restored: false },
    tests: RUN,
    restored: false,
  };

  it("round-trips and comes back with the question marked as from before", () => {
    const stored = storeRecap(full);
    expect(stored).toEqual({
      task: { kind: "shown", text: "fix the marker" },
      question: "decision",
      tests: { tool: "cargo", verdict: "failed", failed: 2, passed: 40, at: AT },
    });
    const read = parseStoredRecap(JSON.parse(JSON.stringify(stored)));
    expect(restoredRecap(read)).toEqual({
      ...full,
      question: { kind: "decision", restored: true },
      restored: true,
    });
  });

  it("leaves out what is not there, and stores nothing for an empty recap", () => {
    expect(storeRecap(EMPTY_RECAP)).toBeNull();
    expect(storeRecap(null)).toBeNull();
    expect(storeRecap(withTests(EMPTY_RECAP, { ...RUN, passed: null }))).toEqual({
      tests: { tool: "cargo", verdict: "failed", failed: 2, at: AT },
    });
    expect(restoredRecap(null)).toBe(EMPTY_RECAP);
  });

  it("drops a broken part and keeps the others", () => {
    const tests = { tool: "cargo", verdict: "failed", failed: 2, passed: 40, at: AT };
    expect(parseStoredRecap({ task: { kind: "shown", text: 3 }, tests })).toEqual({
      tests: { ...tests },
    });
    for (const broken of [
      { ...tests, tool: "mocha" },
      { ...tests, verdict: "passed" },
      { ...tests, failed: -1 },
      { ...tests, failed: 1.5 },
      { ...tests, passed: "40" },
      { ...tests, at: 0 },
    ]) {
      expect(
        parseStoredRecap({ question: "question", tests: broken }),
        JSON.stringify(broken),
      ).toEqual({
        question: "question",
      });
    }
    expect(parseStoredRecap({ question: "maybe" })).toBeNull();
    expect(parseStoredRecap("recap")).toBeNull();
    expect(parseStoredRecap([])).toBeNull();
  });

  it("checks a stored task for secrets again and hides it", () => {
    expect(parseStoredRecap({ task: { kind: "shown", text: `key ${FAKE_KEY}` } })).toEqual({
      task: { kind: "hidden" },
    });
    expect(parseStoredRecap({ task: { kind: "hidden" } })).toEqual({ task: { kind: "hidden" } });
  });
});

describe("what the peek and screen readers read", () => {
  it("sums up a run with its runner and time, with or without the passed count", () => {
    expect(testSummary(RUN, "en", english)).toBe(
      "Tests failed: 2 of 42 · cargo test · 11/29, 02:32 PM",
    );
    expect(testSummary({ ...RUN, tool: "go", passed: null }, "de", german)).toBe(
      "Tests fehlgeschlagen: 2 · go test · 29.11., 14:32",
    );
    expect(
      testSummary(
        { tool: "pytest", verdict: "passed", failed: 0, passed: 5, at: AT },
        "de",
        german,
      ),
    ).toBe("Tests bestanden: 5 · pytest · 29.11., 14:32");
    expect(
      testSummary(
        { tool: "go", verdict: "passed", failed: 0, passed: null, at: AT },
        "en",
        english,
      ),
    ).toBe("Tests passed · go test · 11/29, 02:32 PM");
  });

  it("names only a question from before Hangar quit; the status says a live one", () => {
    const live = recapNotes(withAttention(EMPTY_RECAP, "attention", "bell"), "en", english);
    expect(live.question).toBeNull();
    const before = recapNotes(restoredRecap({ question: "question" }), "en", english);
    expect(before.question).toBe("A question was open when Hangar quit");
    expect(recapNotes(null, "en", english)).toEqual({ question: null, tests: null, task: null });
    expect(recapNotes(restoredRecap({ task: { kind: "hidden" } }), "de", german).task).toBe(
      "Letzte Aufgabe ausgeblendet, sie sieht nach einem Schlüssel aus",
    );
  });
});
