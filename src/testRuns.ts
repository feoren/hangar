// The test light (ADR 0030): finds the summary of the last test run in a session's output, so the
// row can show a green or red dot with the number of failures. Pure, so it can be tested with
// real sample output and without xterm.
//
// The summaries every runner prints are data (`TEST_PATTERNS`), one entry per line shape: a new
// runner is one more entry, not code elsewhere. Robust against colors (the escapes are stripped
// per line), against output in pieces (the unfinished line waits for the next chunk) and against
// ConPTY, which moves the cursor instead of printing line breaks and spaces. Cheap per chunk: one
// search for the patterns' fixed anchors decides whether a chunk is looked at at all, so the
// output's path to xterm, and with it the backpressure to the backend, stays as fast as before.

import { stripAnsi } from "./devServer";

/** The runners Hangar recognizes. */
export const TEST_TOOLS = ["cargo", "nextest", "vitest", "jest", "pytest", "go"] as const;
export type TestTool = (typeof TEST_TOOLS)[number];

export function isTestTool(value: unknown): value is TestTool {
  return typeof value === "string" && TEST_TOOLS.some((tool) => tool === value);
}

/** How the runner is called, as people type it; product names, never translated. */
export const TEST_TOOL_NAMES: Record<TestTool, string> = {
  cargo: "cargo test",
  nextest: "cargo nextest",
  vitest: "Vitest",
  jest: "Jest",
  pytest: "pytest",
  go: "go test",
};

export type TestVerdict = "passed" | "failed";

/** The newest test run of a session. */
export interface TestRun {
  tool: TestTool;
  verdict: TestVerdict;
  /** Failed tests (errors count as failures); at least 1 when the verdict is "failed". */
  failed: number;
  /** Passed tests; `null` when the runner does not say (`go test` without `-v`). */
  passed: number | null;
  /** When the run's last summary line arrived (ms since the epoch). */
  at: number;
}

/** What one line adds to a run. */
interface Counts {
  passed: number | null;
  failed: number;
}

type TestScope = "summary" | "part" | "start";

interface TestLinePattern {
  tool: TestTool;
  /**
   * Fixed texts of which every such line holds at least one as printed, before its escapes are
   * stripped. A chunk without any anchor of any pattern is not looked at.
   */
  anchors: readonly string[];
  /** The line without escapes; with `counts: "read"`, group 1 holds the counts' text. */
  line: RegExp;
  /**
   * `summary`: the line sums up the whole run. `part`: it adds to the runner's run that is still
   * open (cargo prints one result per test binary, go one line per package and failed test).
   * `start`: the runner begins a new run, so the parts that follow count on their own.
   */
  scope: TestScope;
  /** Read from the line ("4 passed; 1 failed"), or the same for every such line. */
  counts: "read" | Counts;
  /** The line alone means the run failed, also when no failure was counted. */
  failing?: true;
}

/**
 * Every line shape Hangar reads, in no particular order. Each allows a prefix of non-word
 * characters, since agent CLIs indent tool output and draw a gutter before it ("  ⎿  ").
 */
export const TEST_PATTERNS: readonly TestLinePattern[] = [
  //     Finished `test` profile [unoptimized + debuginfo] target(s) in 1.02s
  {
    tool: "cargo",
    anchors: ["Finished"],
    line: /^\W*Finished `test` profile /,
    scope: "start",
    counts: { passed: null, failed: 0 },
  },
  //  RUN  v5.1.0 C:/work/app
  {
    tool: "vitest",
    anchors: ["RUN "],
    line: /^\W*RUN\s+v\d+\.\d+/,
    scope: "start",
    counts: { passed: null, failed: 0 },
  },
  // ============================= test session starts ==============================
  {
    tool: "pytest",
    anchors: ["test session starts"],
    line: /^=+ test session starts =+$/,
    scope: "start",
    counts: { passed: null, failed: 0 },
  },
  // test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s
  {
    tool: "cargo",
    anchors: ["test result:"],
    line: /^\W*test result: (?:ok|FAILED)\. (\d+ passed; \d+ failed;.*)$/,
    scope: "part",
    counts: "read",
  },
  //      Summary [   0.512s] 10 tests run: 9 passed, 1 failed, 0 skipped
  {
    tool: "nextest",
    anchors: ["Summary ["],
    line: /^\W*Summary \[\s*[\d.]+s\]\s+\d+ tests? run: (.*)$/,
    scope: "summary",
    counts: "read",
  },
  //       Tests  1 failed | 4 passed (5)
  {
    tool: "vitest",
    anchors: ["Tests"],
    line: /^\W*Tests\s+(\d+ [a-z]+(?: \| \d+ [a-z]+)*)\s*\(\d+\)$/,
    scope: "summary",
    counts: "read",
  },
  // Tests:       1 failed, 4 passed, 5 total
  {
    tool: "jest",
    anchors: ["Tests:"],
    line: /^\W*Tests:\s+((?:\d+ [a-z]+, )*\d+ total)$/,
    scope: "summary",
    counts: "read",
  },
  // ========================= 1 failed, 4 passed in 0.12s ==========================
  // and the same without the rules under `pytest -q`. A list marker or an agent's reply bullet
  // ("- 3 passed in 0.5s", "● 3 passed in 0.5s") is prose about a run, not the run's output.
  {
    tool: "pytest",
    anchors: ["passed", "failed", "error"],
    line: /^[^\w=\-*+•●>]*=*\s*(\d+ [a-z]+(?:, \d+ [a-z]+)*) in \d+(?:\.\d+)?s(?: \([\d:]+\))?\s*=*$/,
    scope: "summary",
    counts: "read",
  },
  // --- FAIL: TestAdd (0.00s)
  {
    tool: "go",
    anchors: ["--- FAIL: "],
    line: /^\W*--- FAIL: \S+/,
    scope: "part",
    counts: { passed: null, failed: 1 },
  },
  // --- PASS: TestAdd (0.00s), only under `go test -v`
  {
    tool: "go",
    anchors: ["--- PASS: "],
    line: /^\W*--- PASS: \S+/,
    scope: "part",
    counts: { passed: 1, failed: 0 },
  },
  // ok  	example.com/util	0.001s   (or "(cached)")
  {
    tool: "go",
    // ConPTY may draw the spaces and the tab after "ok" as a cursor move.
    anchors: ["ok ", "ok\t", "ok\x1b["],
    line: /^ok\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))/,
    scope: "part",
    counts: { passed: null, failed: 0 },
  },
  // FAIL	example.com/calc	0.002s   (or "[build failed]", "[setup failed]")
  {
    tool: "go",
    anchors: ["FAIL"],
    line: /^FAIL\s+\S+\s+(?:\d+(?:\.\d+)?s|\[(?:build|setup) failed\])/,
    scope: "part",
    counts: { passed: null, failed: 0 },
    failing: true,
  },
];

/** Count words that mean a passed or a failed test; every other word ("skipped") is left out. */
const PASSED_WORDS: ReadonlySet<string> = new Set(["passed", "xpassed"]);
const FAILED_WORDS: ReadonlySet<string> = new Set(["failed", "error", "errors"]);
const COUNT = /(\d+) ([a-z]+)/g;

/** The passed and failed tests a summary names ("1 failed | 4 passed"). */
export function readCounts(text: string): Counts {
  let passed = 0;
  let failed = 0;
  for (const match of text.matchAll(COUNT)) {
    const number = Number(match[1]);
    const word = match[2] ?? "";
    if (PASSED_WORDS.has(word)) passed += number;
    else if (FAILED_WORDS.has(word)) failed += number;
  }
  return { passed, failed };
}

/** What one line without escapes says, `null` when it is no summary line. */
export interface TestLine {
  tool: TestTool;
  scope: TestScope;
  counts: Counts;
  failing: boolean;
}

export function readTestLine(line: string): TestLine | null {
  for (const pattern of TEST_PATTERNS) {
    const match = pattern.line.exec(line);
    if (match === null) continue;
    const counts = pattern.counts === "read" ? readCounts(match[1] ?? "") : pattern.counts;
    return {
      tool: pattern.tool,
      scope: pattern.scope,
      counts,
      failing: pattern.failing === true,
    };
  }
  return null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Any anchor, in one search: most chunks hold none and are not looked at further. */
const ANCHORS = new RegExp(
  [...new Set(TEST_PATTERNS.flatMap((pattern) => pattern.anchors))].map(escapeRegExp).join("|"),
);

// Line breaks as a terminal draws them: a newline, or a cursor move to another line (CUP, HVP,
// CNL, CPL, VPA), which ConPTY and full-screen programs use instead.
// eslint-disable-next-line no-control-regex -- escape sequences are exactly the target here.
const BREAK = /\n|\x1b\[[0-9;?]*[HfEFd]/;
// Cursor forward: ConPTY draws a run of spaces as one such move.
// eslint-disable-next-line no-control-regex -- escape sequences are exactly the target here.
const FORWARD = /\x1b\[\d*C/g;

/** The text of one drawn line: forward moves as a space, no escapes, what a `\r` overwrote gone. */
export function plainLine(segment: string): string {
  const plain = stripAnsi(segment.replace(FORWARD, " ")).replace(/\r+$/, "");
  return plain.slice(plain.lastIndexOf("\r") + 1).trim();
}

/** The unfinished line kept for the next chunk; a longer one is no summary anyway. */
const CARRY_MAX = 1024;
/**
 * A part line belongs to the runner's open run while it follows the previous one within this
 * time: cargo builds the doc tests between two test binaries, go runs one package after another.
 * Only a fallback: a start line or the user's next input ends the run first (`startRun`).
 */
export const PART_GAP_MS = 60_000;

/**
 * Follows one session's output and keeps its newest test run. The run stays when the process
 * ends: it is the session's last result until another run replaces it.
 */
export class TestRunDetector {
  private carry = "";
  private open: { tool: TestTool; passed: number | null; failed: number; failing: boolean } | null =
    null;
  private openAt = 0;
  private latest: TestRun | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  get run(): TestRun | null {
    return this.latest;
  }

  /**
   * The user sent input: whatever runs next is a new run, also for a runner without a start line
   * (go). The newest run stays shown until the new one reports.
   */
  startRun(): void {
    this.open = null;
  }

  /** Feeds an output chunk; returns the new run when a summary changed it, else `null`. */
  feed(chunk: string): TestRun | null {
    const text = this.carry + chunk;
    if (!ANCHORS.test(text)) {
      this.carry = text.slice(-CARRY_MAX);
      return null;
    }
    const segments = text.split(BREAK);
    this.carry = (segments.pop() ?? "").slice(-CARRY_MAX);
    let changed: TestRun | null = null;
    for (const segment of segments) {
      if (!ANCHORS.test(segment)) continue;
      const line = readTestLine(plainLine(segment));
      if (line === null) continue;
      const run = this.add(line);
      if (run !== null) changed = run;
    }
    return changed;
  }

  private add(line: TestLine): TestRun | null {
    const at = this.now();
    if (line.scope === "start") {
      this.open = null;
      return null;
    }
    if (line.scope === "summary") {
      this.open = null;
      return this.settle(line.tool, line.counts.passed, line.counts.failed, line.failing, at);
    }
    const open = this.open;
    const continues = open !== null && open.tool === line.tool && at - this.openAt <= PART_GAP_MS;
    const next = continues
      ? {
          tool: open.tool,
          passed: addPassed(open.passed, line.counts.passed),
          failed: open.failed + line.counts.failed,
          failing: open.failing || line.failing,
        }
      : { tool: line.tool, ...line.counts, failing: line.failing };
    this.open = next;
    this.openAt = at;
    return this.settle(next.tool, next.passed, next.failed, next.failing, at);
  }

  /** The run as the row shows it; a run without a single test (an empty binary) shows nothing. */
  private settle(
    tool: TestTool,
    passed: number | null,
    counted: number,
    failing: boolean,
    at: number,
  ): TestRun | null {
    const failed = failing ? Math.max(counted, 1) : counted;
    if (failed === 0 && passed === 0) return null;
    const run: TestRun = { tool, verdict: failed > 0 ? "failed" : "passed", failed, passed, at };
    this.latest = run;
    return run;
  }
}

/** `null` means "not said": a known count after an unknown one is the count so far. */
function addPassed(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a + b;
}
