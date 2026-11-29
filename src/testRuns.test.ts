import { describe, expect, it } from "vitest";

import { PART_GAP_MS, plainLine, readCounts, readTestLine, TestRunDetector } from "./testRuns";

/** A detector on a clock the test moves. */
function detector(start = 1_000_000) {
  const clock = { now: start };
  return { clock, detector: new TestRunDetector(() => clock.now) };
}

/** Feeds every chunk and returns the newest run. */
function feedAll(chunks: readonly string[], start?: number) {
  const { detector: d } = detector(start);
  for (const chunk of chunks) d.feed(chunk);
  return d.run;
}

const CARGO_FAILED = [
  "   Compiling calc v0.1.0 (C:\\work\\calc)\r\n",
  "    Finished `test` profile [unoptimized + debuginfo] target(s) in 1.02s\r\n",
  "     Running unittests src\\lib.rs (target\\debug\\deps\\calc-1a2b3c.exe)\r\n",
  "\r\nrunning 3 tests\r\n",
  "test tests::adds ... \x1b[32mok\x1b[0m\r\n",
  "test tests::marker_fails ... \x1b[31mFAILED\x1b[0m\r\n",
  "test tests::later ... \x1b[33mignored\x1b[0m\r\n",
  "\r\nfailures:\r\n\r\n---- tests::marker_fails stdout ----\r\n",
  "assertion `left == right` failed\r\n  left: 1\r\n right: 2\r\n\r\n",
  "test result: \x1b[31mFAILED\x1b[0m. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s\r\n",
  "\r\n\x1b[1m\x1b[31merror\x1b[0m: test failed, to rerun pass `--lib`\r\n",
];

describe("readCounts", () => {
  it("adds errors to the failures and leaves skipped tests out", () => {
    expect(readCounts("1 failed, 4 passed, 2 skipped, 1 error")).toEqual({ passed: 4, failed: 2 });
    expect(readCounts("3 passed | 1 todo")).toEqual({ passed: 3, failed: 0 });
  });
});

describe("plainLine", () => {
  it("strips colors, keeps what the last carriage return left and reads cursor moves as spaces", () => {
    expect(plainLine("\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m4 passed\x1b[39m\x1b[22m\r")).toBe(
      "Tests  4 passed",
    );
    expect(plainLine("running...\rTests:\x1b[7C2 total")).toBe("Tests: 2 total");
  });
});

describe("readTestLine", () => {
  it("knows every runner's summary", () => {
    const cases: [string, string, number | null, number][] = [
      [
        "test result: ok. 12 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.31s",
        "cargo",
        12,
        0,
      ],
      ["     Summary [   0.512s] 10 tests run: 9 passed, 1 failed, 0 skipped", "nextest", 9, 1],
      ["Tests  1 failed | 4 passed (5)", "vitest", 4, 1],
      ["Tests  7 passed | 1 skipped (8)", "vitest", 7, 0],
      ["Tests:       1 failed, 4 passed, 5 total", "jest", 4, 1],
      ["============ 1 failed, 4 passed, 2 warnings in 0.12s ============", "pytest", 4, 1],
      ["5 passed in 0.03s", "pytest", 5, 0],
      ["=========== 2 errors in 1.50s ===========", "pytest", 0, 2],
      ["--- FAIL: TestAdd (0.00s)", "go", null, 1],
      ["ok  \texample.com/util\t0.001s", "go", null, 0],
      ["ok   example.com/util (cached)", "go", null, 0],
    ];
    for (const [line, tool, passed, failed] of cases) {
      expect(readTestLine(line), line).toMatchObject({ tool, counts: { passed, failed } });
    }
  });

  it("finds a summary behind an agent CLI's gutter", () => {
    expect(readTestLine("  ⎿  Tests  2 failed | 40 passed (42)")).toMatchObject({
      tool: "vitest",
      counts: { passed: 40, failed: 2 },
    });
  });

  it("ignores prose and lines that only look alike", () => {
    for (const line of [
      "All tests passed in the end, ok?",
      "Tests are important",
      "The FAIL marker in the log",
      "ok so let me look at the tests",
      "test result: maybe",
      "?   \texample.com/cmd\t[no test files]",
      "- 3 passed in 0.5s",
      "• 12 passed in 3.2s",
      "● 2 failed, 3 passed in 1.2s",
      "> 5 passed in 0.03s",
    ]) {
      expect(readTestLine(line), line).toBeNull();
    }
  });
});

describe("TestRunDetector", () => {
  it("reads cargo test with colors, line by line", () => {
    expect(feedAll(CARGO_FAILED)).toEqual({
      tool: "cargo",
      verdict: "failed",
      failed: 1,
      passed: 1,
      at: 1_000_000,
    });
  });

  it("finds a summary split anywhere between chunks", () => {
    const text = CARGO_FAILED.join("");
    for (let cut = 1; cut < text.length; cut += 7) {
      expect(feedAll([text.slice(0, cut), text.slice(cut)])?.failed, String(cut)).toBe(1);
    }
  });

  it("adds cargo's test binaries of one run, and starts anew after a pause", () => {
    const { clock, detector: d } = detector();
    d.feed("test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n");
    d.feed("test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n");
    clock.now += 20_000;
    d.feed("test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n");
    expect(d.run).toMatchObject({ verdict: "passed", passed: 8, failed: 0 });
    clock.now += PART_GAP_MS + 1;
    d.feed("test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n");
    expect(d.run).toMatchObject({ passed: 2, at: clock.now });
  });

  it("ends a red cargo run at the next run's start line, so a green one shows green", () => {
    const { clock, detector: d } = detector();
    d.feed("test result: FAILED. 4 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out\n");
    expect(d.run).toMatchObject({ verdict: "failed", failed: 1, passed: 4 });
    clock.now += 15_000;
    d.feed(
      "    \x1b[1m\x1b[32mFinished\x1b[0m `test` profile [unoptimized + debuginfo] target(s) in 0.31s\r\n",
    );
    expect(d.run).toMatchObject({ verdict: "failed" });
    d.feed("test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n");
    expect(d.run).toMatchObject({ verdict: "passed", failed: 0, passed: 5 });
    // The same behind an agent CLI's gutter, where the agent ran the tests itself.
    clock.now += 15_000;
    d.feed("test result: FAILED. 4 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out\n");
    d.feed("  ⎿      Finished `test` profile [unoptimized + debuginfo] target(s) in 0.31s\n");
    d.feed("  ⎿  test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n");
    expect(d.run).toMatchObject({ verdict: "passed", failed: 0, passed: 5 });
  });

  it("ends a run when the user sends input, for runners without a start line", () => {
    const { clock, detector: d } = detector();
    d.feed("--- FAIL: TestMarker (0.00s)\nFAIL\texample.com/calc\t0.002s\n");
    expect(d.run).toMatchObject({ tool: "go", verdict: "failed", failed: 1 });
    clock.now += 15_000;
    d.startRun();
    d.feed("ok  \texample.com/calc\t0.002s\n");
    expect(d.run).toMatchObject({ tool: "go", verdict: "passed", failed: 0 });
    clock.now += 15_000;
    d.startRun();
    d.feed("test result: FAILED. 4 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out\n");
    d.startRun();
    d.feed("test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n");
    expect(d.run).toMatchObject({ tool: "cargo", verdict: "passed", failed: 0, passed: 5 });
  });

  it("reads the start lines of vitest and pytest as no result of their own", () => {
    expect(readTestLine("RUN  v5.1.0 C:/work/app")).toMatchObject({ scope: "start" });
    expect(
      readTestLine(
        "============================= test session starts ==============================",
      ),
    ).toMatchObject({ tool: "pytest", scope: "start" });
    const { detector: d } = detector();
    expect(d.feed(" RUN  v5.1.0 C:/work/app\n")).toBeNull();
    expect(d.run).toBeNull();
  });

  it("does not report a run without a single test", () => {
    const { detector: d } = detector();
    expect(
      d.feed("test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n"),
    ).toBeNull();
    expect(d.run).toBeNull();
  });

  it("reads vitest's summary as printed, colors and all", () => {
    const run = feedAll([
      " \x1b[31m❯\x1b[39m src/marker.test.ts \x1b[2m(\x1b[22m\x1b[2m2 tests\x1b[22m\x1b[2m | \x1b[22m\x1b[31m1 failed\x1b[39m\x1b[2m)\x1b[22m\n",
      "\n\x1b[2m Test Files \x1b[22m \x1b[1m\x1b[31m1 failed\x1b[39m\x1b[22m\x1b[2m | \x1b[22m\x1b[1m\x1b[32m2 passed\x1b[39m\x1b[22m\x1b[90m (3)\x1b[39m\n",
      "\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[31m1 failed\x1b[39m\x1b[22m\x1b[2m | \x1b[22m\x1b[1m\x1b[32m9 passed\x1b[39m\x1b[22m\x1b[90m (10)\x1b[39m\n",
      "\x1b[2m   Start at \x1b[22m 14:02:11\n\x1b[2m   Duration \x1b[22m 512ms\n",
    ]);
    expect(run).toMatchObject({ tool: "vitest", verdict: "failed", failed: 1, passed: 9 });
  });

  it("reads jest and pytest", () => {
    expect(
      feedAll([
        "Test Suites: 1 failed, 1 passed, 2 total\n",
        "Tests:       \x1b[1m\x1b[31m2 failed\x1b[39m\x1b[22m, \x1b[1m\x1b[32m5 passed\x1b[39m\x1b[22m, 7 total\n",
        "Snapshots:   0 total\nTime:        1.2 s\n",
      ]),
    ).toMatchObject({ tool: "jest", failed: 2, passed: 5 });
    expect(
      feedAll([
        "\x1b[31mFAILED\x1b[0m tests/test_marker.py::test_marker - assert 1 == 2\n",
        "\x1b[31m========================= \x1b[31m\x1b[1m1 failed\x1b[0m, \x1b[32m4 passed\x1b[0m\x1b[31m in 0.12s\x1b[0m\x1b[31m ==========================\x1b[0m\n",
      ]),
    ).toMatchObject({ tool: "pytest", verdict: "failed", failed: 1, passed: 4 });
  });

  it("counts go's failed tests across packages and fails a package that did not build", () => {
    expect(
      feedAll([
        "--- FAIL: TestMarker (0.00s)\n    marker_test.go:9: got 3, want 4\n",
        "--- FAIL: TestOther (0.00s)\nFAIL\nFAIL\texample.com/calc\t0.002s\n",
        "ok  \texample.com/util\t0.001s\nFAIL\n",
      ]),
    ).toMatchObject({ tool: "go", verdict: "failed", failed: 2, passed: null });
    expect(feedAll(["FAIL\texample.com/calc [build failed]\n"])).toMatchObject({
      verdict: "failed",
      failed: 1,
    });
    expect(feedAll(["ok  \texample.com/util\t(cached)\n"])).toMatchObject({
      verdict: "passed",
      failed: 0,
      passed: null,
    });
  });

  it("reads lines that ConPTY drew with cursor moves instead of line breaks", () => {
    const run = feedAll([
      "\x1b[12;1HTest Suites: 1 passed, 1 total\x1b[13;1HTests:\x1b[7C3 passed, 3 total\x1b[14;1HTime: 0.5 s",
    ]);
    expect(run).toMatchObject({ tool: "jest", verdict: "passed", passed: 3 });
  });

  it("keeps the newest run when another runner follows", () => {
    expect(
      feedAll([
        "test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out\n",
        "      Tests  4 passed (4)\n",
      ]),
    ).toMatchObject({ tool: "vitest", verdict: "passed", failed: 0 });
  });

  it("keeps up with many megabytes of output without a summary", () => {
    // 32 MiB in 4 KiB chunks, once plain and once with anchor words in every line. Measured at
    // about 0.04 s and 0.4 s on the reference machine; the bound only catches a regression by an
    // order of magnitude (a backtracking pattern, a scan of the whole carry per line).
    const chunks = (line: string) => {
      const block = line.repeat(Math.ceil(4096 / line.length)).slice(0, 4096);
      return Array.from({ length: (32 * 1024 * 1024) / 4096 }, () => block);
    };
    for (const line of [
      "compiling module \x1b[1mfoo\x1b[0m bar baz qux lorem ipsum\r\n",
      "The tests passed and nothing failed, ok then. Tests are fine, no error.\r\n",
    ]) {
      const { detector: d } = detector();
      const started = performance.now();
      for (const chunk of chunks(line)) d.feed(chunk);
      expect(performance.now() - started, line).toBeLessThan(4000);
      expect(d.run).toBeNull();
    }
  });

  it("looks at a chunk without anchors no further and keeps only a short tail", () => {
    const { detector: d } = detector();
    expect(d.feed("x".repeat(300_000))).toBeNull();
    expect(d.feed("\n      Tests  2 passed (2)\n")).toMatchObject({ passed: 2 });
  });
});
