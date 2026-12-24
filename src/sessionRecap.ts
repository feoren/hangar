// "Where was I?" (ADR 0030): what a session row recalls about its session, also after Hangar
// started again. The last task (the user's last prompt worth showing, lastPrompt.ts), whether a
// question was open, and the newest test run (testRuns.ts). Pure: the states, their transitions,
// the stored form in the workspace and the sentences the peek and screen readers read.
//
// A prompt may hold a secret: the whole prompt is checked by the secret guard (secretScan.ts)
// before anything of it is kept, and one that looks like a key is kept only as "hidden". The
// backend checks the stored text again (persist.rs `SavedRecap`).

import type { AttentionReason, AttentionState } from "./attention";
import { formatShortTime } from "./format";
import type { Translate } from "./i18n";
import { isDeliveredMessage } from "./lastPrompt";
import { scanSecrets } from "./secretScan";
import {
  isTestTool,
  TEST_TOOL_NAMES,
  type TestRun,
  type TestTool,
  type TestVerdict,
} from "./testRuns";

/** Characters (code points) of the last task that are kept; the row cuts it to its width. */
export const RECAP_TASK_MAX = 200;
/** Largest count of tests that is stored; more is no real run. */
const MAX_COUNT = 1_000_000_000;

/** The last task: its text, or only that there was one that looked like a secret. */
export type RecapTask = { kind: "shown"; text: string } | { kind: "hidden" };

/** What the program asked: a question (it rang), a permission dialog, a gate decision. */
export const OPEN_QUESTIONS = ["question", "permission", "decision"] as const;
export type OpenQuestion = (typeof OPEN_QUESTIONS)[number];

export interface RecapQuestion {
  kind: OpenQuestion;
  /**
   * Open when Hangar quit, read back from the workspace. The program started again since and no
   * longer asks; the note stays until the user sends a new task.
   */
  restored: boolean;
}

export interface SessionRecap {
  task: RecapTask | null;
  question: RecapQuestion | null;
  tests: TestRun | null;
  /**
   * Read back from the workspace and no new task since: the row shows the recap even while the
   * program that started again works, so it is there right after Hangar starts.
   */
  restored: boolean;
}

export const EMPTY_RECAP: SessionRecap = {
  task: null,
  question: null,
  tests: null,
  restored: false,
};

export function isEmptyRecap(recap: SessionRecap): boolean {
  return recap.task === null && recap.question === null && recap.tests === null;
}

// eslint-disable-next-line no-control-regex -- control characters are exactly the target here.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** At most `max` code points, so no emoji is cut in half; a cut text ends with "…". */
function cutText(text: string, max: number): string {
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, max - 1).join("")}…` : text;
}

/**
 * The task kept from a prompt: without control characters and cut, or hidden when the whole
 * prompt looks like it holds a secret. `null` for a blank prompt and for a message Hangar delivered
 * (lastPrompt.ts), also one an older version stored.
 */
export function recapTask(prompt: string): RecapTask | null {
  const text = prompt.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (text === "" || isDeliveredMessage(text)) return null;
  if (scanSecrets(text).length > 0) return { kind: "hidden" };
  return { kind: "shown", text: cutText(text, RECAP_TASK_MAX) };
}

/**
 * A new task replaces the last one; whatever was asked before it is answered by it. The test run
 * goes with it: it says how the work before stood, and agents fold up the output of later runs, so
 * an old result could otherwise stand on the row for days.
 */
export function withTask(recap: SessionRecap, prompt: string): SessionRecap {
  const task = recapTask(prompt);
  if (task === null) return recap;
  return { ...recap, task, question: null, tests: null, restored: false };
}

export function withTests(recap: SessionRecap, run: TestRun): SessionRecap {
  return { ...recap, tests: run };
}

/** The question a waiting state stands for, `null` for a session that is only done. */
export function questionOf(reason: AttentionReason | null): OpenQuestion | null {
  switch (reason) {
    case "bell":
      return "question";
    case "permission":
      return "permission";
    case "gate":
      return "decision";
    case "quiet":
    case "exit":
    case null:
      return null;
  }
}

/**
 * The recap after an attention change. Waiting with a question opens it; working again or done
 * closes a question asked in this run. One read back from the workspace stays: the program that
 * started again works for a moment without having been answered.
 */
export function withAttention(
  recap: SessionRecap,
  state: AttentionState,
  reason: AttentionReason | null,
): SessionRecap {
  if (state === "idle") return recap;
  const kind = state === "attention" ? questionOf(reason) : null;
  if (kind !== null) {
    if (recap.question?.kind === kind && !recap.question.restored) return recap;
    return { ...recap, question: { kind, restored: false } };
  }
  if (recap.question === null || recap.question.restored) return recap;
  return { ...recap, question: null };
}

/** The recap as `workspace.json` holds it (persist.rs `SavedRecap`); parts without a value left out. */
export interface StoredRecap {
  task?: RecapTask;
  question?: OpenQuestion;
  tests?: StoredTestRun;
}

export interface StoredTestRun {
  tool: TestTool;
  verdict: TestVerdict;
  failed: number;
  /** Left out when the runner did not say. */
  passed?: number;
  at: number;
}

/** The stored form; `null` when there is nothing to recall. */
export function storeRecap(recap: SessionRecap | null): StoredRecap | null {
  if (recap === null || isEmptyRecap(recap)) return null;
  const stored: StoredRecap = {};
  if (recap.task !== null) stored.task = recap.task;
  if (recap.question !== null) stored.question = recap.question.kind;
  if (recap.tests !== null) {
    const { tool, verdict, failed, passed, at } = recap.tests;
    stored.tests = { tool, verdict, failed, ...(passed === null ? {} : { passed }), at };
  }
  return stored;
}

function field(value: object, key: string): unknown {
  return key in value ? Reflect.get(value, key) : undefined;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT
    ? value
    : null;
}

function parseTask(value: unknown): RecapTask | null {
  if (typeof value !== "object" || value === null) return null;
  const kind = field(value, "kind");
  if (kind === "hidden") return { kind: "hidden" };
  const text = field(value, "text");
  if (kind !== "shown" || typeof text !== "string") return null;
  // Cleaned, cut and checked for secrets again, like a prompt that just arrived.
  return recapTask(text);
}

function isOpenQuestion(value: unknown): value is OpenQuestion {
  return OPEN_QUESTIONS.some((kind) => kind === value);
}

function parseTests(value: unknown): StoredTestRun | null {
  if (typeof value !== "object" || value === null) return null;
  const tool = field(value, "tool");
  const verdict = field(value, "verdict");
  const failed = count(field(value, "failed"));
  const rawPassed = field(value, "passed");
  const passed = rawPassed === undefined || rawPassed === null ? undefined : count(rawPassed);
  const at = field(value, "at");
  if (!isTestTool(tool) || failed === null || passed === null) return null;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0) return null;
  // The verdict must agree with the count, so a red dot always has a number.
  const expected: TestVerdict = failed > 0 ? "failed" : "passed";
  if (verdict !== expected) return null;
  return { tool, verdict: expected, failed, ...(passed === undefined ? {} : { passed }), at };
}

/**
 * The stored recap, checked part by part: a broken part is dropped, the others and the session
 * stay. A task is checked by the secret guard again. `null` when nothing is left.
 */
export function parseStoredRecap(value: unknown): StoredRecap | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const task = parseTask(field(value, "task"));
  const question = field(value, "question");
  const tests = parseTests(field(value, "tests"));
  const stored: StoredRecap = {};
  if (task !== null) stored.task = task;
  if (isOpenQuestion(question)) stored.question = question;
  if (tests !== null) stored.tests = tests;
  return Object.keys(stored).length === 0 ? null : stored;
}

/** The recap read back after a restart: an open question was open when Hangar quit. */
export function restoredRecap(stored: StoredRecap | null | undefined): SessionRecap {
  if (stored === null || stored === undefined) return EMPTY_RECAP;
  return {
    task: stored.task ?? null,
    question: stored.question === undefined ? null : { kind: stored.question, restored: true },
    restored: true,
    tests:
      stored.tests === undefined
        ? null
        : {
            tool: stored.tests.tool,
            verdict: stored.tests.verdict,
            failed: stored.tests.failed,
            passed: stored.tests.passed ?? null,
            at: stored.tests.at,
          },
  };
}

/** The test run in one line: "Tests failed: 2 of 42 · cargo test · 29.11., 14:32". */
export function testSummary(run: TestRun, language: string, t: Translate): string {
  const tool = TEST_TOOL_NAMES[run.tool];
  const time = formatShortTime(new Date(run.at), language);
  if (run.verdict === "failed") {
    return run.passed === null
      ? t("tests.failedCount", { failed: String(run.failed), tool, time })
      : t("tests.failed", {
          failed: String(run.failed),
          total: String(run.failed + run.passed),
          tool,
          time,
        });
  }
  return run.passed === null
    ? t("tests.passedPlain", { tool, time })
    : t("tests.passed", { passed: String(run.passed), tool, time });
}

/** The task as the row and the peek say it. */
export function taskText(task: RecapTask, t: Translate): string {
  return task.kind === "shown" ? t("recap.task", { text: task.text }) : t("recap.taskHidden");
}

const QUESTION_KEYS = {
  question: "recap.question",
  permission: "recap.permission",
  decision: "recap.decision",
} as const;

/** What the session asked, live or when Hangar quit. */
export function questionText(question: RecapQuestion, t: Translate): string {
  return question.restored ? t("recap.questionBefore") : t(QUESTION_KEYS[question.kind]);
}

/**
 * The peek's lines: a question open when Hangar quit (a live one the peek's status already says),
 * the test run, the last task.
 */
export function recapNotes(
  recap: SessionRecap | null,
  language: string,
  t: Translate,
): { question: string | null; tests: string | null; task: string | null } {
  if (recap === null) return { question: null, tests: null, task: null };
  return {
    question: recap.question?.restored === true ? questionText(recap.question, t) : null,
    tests: recap.tests === null ? null : testSummary(recap.tests, language, t),
    task: recap.task === null ? null : taskText(recap.task, t),
  };
}
