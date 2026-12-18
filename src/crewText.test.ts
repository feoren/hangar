import { describe, expect, it } from "vitest";

import {
  baseName,
  bubbleText,
  bubbleTyping,
  clip,
  commandPurpose,
  isFileTool,
  MAX_RESULT,
  MAX_TARGET,
  resultSentence,
  shortTarget,
  shortTool,
} from "./crewText";
import { createTranslator } from "./i18n";
import type { SubAgent } from "./subAgents";

const en = createTranslator("en");
const de = createTranslator("de");

function agent(over: Partial<SubAgent>): SubAgent {
  return {
    id: "a",
    description: null,
    agentType: null,
    spawnDepth: null,
    status: "running",
    startedAt: null,
    lastActivity: null,
    tool: null,
    target: null,
    note: null,
    tokens: null,
    excerpt: null,
    cost: null,
    ...over,
  };
}

const say = (tool: string | null, target: string | null, t = en) =>
  bubbleText(agent({ tool, target }), "working", t);

describe("bubble text", () => {
  it("says what the newest tool call does, with the file name only", () => {
    expect(say("Read", "C:\\src\\terminal.ts")).toBe("Reading terminal.ts");
    expect(say("Read", "/home/me/src/terminal.ts")).toBe("Reading terminal.ts");
    expect(say("Grep", "trackTyped")).toBe("Searching for trackTyped");
    expect(say("Edit", "src/SessionLook.tsx")).toBe("Editing SessionLook.tsx");
    expect(say("Write", "notes.md")).toBe("Writing notes.md");
    expect(say("Bash", "cargo test")).toBe("Running the tests");
    expect(say("PowerShell", "cargo test")).toBe("Running the tests");
  });

  it("speaks German too, in the first person like the figure doing the work", () => {
    expect(say("Read", "src/terminal.ts", de)).toBe("Lese terminal.ts");
    expect(say("Bash", "cargo test", de)).toBe("Lasse die Tests laufen");
    expect(say("Bash", "sed -n 100,125p src-tauri/src/subagents.rs", de)).toBe("Lese subagents.rs");
    expect(say("Bash", null, de)).toBe("Führe einen Befehl aus");
  });

  it("says it without a target when texts are off", () => {
    expect(say("Read", null)).toBe("Reading a file");
    expect(say("Bash", null)).toBe("Running a command");
    expect(say("Grep", null)).toBe("Searching the project");
  });

  it("names an unknown tool neutrally, MCP names by their last part", () => {
    expect(say("Mystery", "x")).toBe("Using Mystery");
    expect(say("mcp__files__list_dir", null)).toBe("Using list_dir");
    expect(shortTool("A".repeat(40)).length).toBe(24);
  });

  it("starts, waits, finishes and goes quiet", () => {
    expect(say(null, null)).toBe("Starting …");
    expect(bubbleText(agent({ tool: "Read" }), "waiting", en)).toBe("I need your OK");
    expect(bubbleText(agent({ tool: "Read" }), "done", en)).toBe("Done");
    expect(bubbleText(agent({}), "quiet", en)).toBe("Quiet for over a minute");
    expect(bubbleText(agent({ tool: "Read" }), "waiting", de)).toBe("Brauche dein Okay");
  });

  it("reads only the first line of a command", () => {
    const long = `cargo test --manifest-path src-tauri/Cargo.toml --all-targets\nsecond`;
    expect(say("Bash", long)).toBe("Running the tests");
    expect(say("Bash", "python\ncargo test")).toBe("Running python");
    expect(Array.from(shortTarget("run", long)).length).toBeLessThanOrEqual(MAX_TARGET);
    expect(shortTarget("run", long)).not.toContain("second");
  });

  it("cuts only what is too long", () => {
    expect(clip("short", 10)).toBe("short");
    expect(clip("abcdefghij", 5)).toBe("abcd…");
    expect(baseName("a\\b\\c.txt")).toBe("c.txt");
    expect(baseName("dir/")).toBe("dir");
    expect(baseName("plain")).toBe("plain");
  });
});

describe("typing dots", () => {
  it("stand in for the start text of a working figure", () => {
    expect(bubbleTyping("working", say(null, null), en)).toBe(true);
    expect(bubbleTyping("working", say(null, null, de), de)).toBe(true);
  });

  it("give way to words once a tool is used", () => {
    expect(bubbleTyping("working", say("Read", "src/a.ts"), en)).toBe(false);
    expect(bubbleTyping("working", say("Grep", null), en)).toBe(false);
  });

  it("follow the shown text, not the newest one", () => {
    // A held back start text (BubbleThrottle) keeps its dots; a held back tool text keeps words.
    expect(bubbleTyping("working", en("subAgents.starting"), en)).toBe(true);
    expect(bubbleTyping("working", "Reading a file", en)).toBe(false);
  });

  it("never show in another state", () => {
    for (const state of ["waiting", "done", "quiet"] as const) {
      expect(bubbleTyping(state, en("subAgents.starting"), en)).toBe(false);
    }
  });
});

describe("result sentence", () => {
  it("takes the first sentence of the last text", () => {
    expect(resultSentence("Found the parser in layout.ts. It reads two formats.")).toBe(
      "Found the parser in layout.ts.",
    );
    expect(resultSentence("Fixed it!\nMore details follow.")).toBe("Fixed it!");
  });

  it("skips Markdown marks and empty lines", () => {
    expect(resultSentence("\n## Summary\n\n**All 12 tests pass.** Nothing else.")).toBe(
      "All 12 tests pass.",
    );
    expect(resultSentence("## Summary\n")).toBe("Summary");
    expect(resultSentence("Renamed _old_name in sub_agents.rs.")).toBe(
      "Renamed old_name in sub_agents.rs.",
    );
    expect(resultSentence("__Bold__ and _italic_ end here.")).toBe("Bold and italic end here.");
    expect(resultSentence("\n\n**All 12 tests pass.** Nothing else.")).toBe("All 12 tests pass.");
    expect(resultSentence("- `crew.ts` now sorts. Done")).toBe("crew.ts now sorts.");
  });

  it("keeps a version number whole and ends at CJK marks", () => {
    expect(resultSentence("Updated to 2.1.69 and checked.")).toBe("Updated to 2.1.69 and checked.");
    expect(resultSentence("修正しました。テストも通ります。")).toBe("修正しました。");
  });

  it("is cut to its limit and absent without a text", () => {
    const long = resultSentence("x".repeat(400)) ?? "";
    expect(Array.from(long)).toHaveLength(MAX_RESULT);
    expect(long.endsWith("…")).toBe(true);
    expect(resultSentence(null)).toBeNull();
    expect(resultSentence("  \n ** ")).toBeNull();
  });

  it("is what a finished one says, else Done", () => {
    expect(bubbleText(agent({ excerpt: "All green. Bye." }), "done", en)).toBe("All green.");
    expect(bubbleText(agent({ excerpt: null }), "done", de)).toBe("Fertig");
    // A working one never speaks its assistant text.
    expect(
      bubbleText(agent({ tool: "Read", excerpt: "Secret plan." }), "working", en),
    ).not.toContain("Secret");
  });
});

describe("file tools", () => {
  it("are the ones whose target is one file", () => {
    for (const tool of ["Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "NotebookRead"]) {
      expect(isFileTool(tool)).toBe(true);
    }
    for (const tool of ["Grep", "Glob", "Bash", "WebFetch", "Task", "mcp__x__y"]) {
      expect(isFileTool(tool)).toBe(false);
    }
  });
});

describe("commands in words", () => {
  const run = (command: string) => say("Bash", command);

  it("names the purpose instead of the raw command", () => {
    expect(run("pnpm test")).toBe("Running the tests");
    expect(run("py -3 -m unittest discover tools")).toBe("Running the tests");
    expect(run("npx vitest run src/crew.test.ts")).toBe("Running the tests");
    expect(run("pnpm build")).toBe("Building the project");
    expect(run("cargo clippy --all-targets -- -D warnings")).toBe("Checking the code");
    expect(run("npx prettier --check .")).toBe("Checking the code");
    expect(run("pnpm install")).toBe("Installing packages");
    expect(run("git diff --stat")).toBe("Looking at the changes");
    expect(run("git commit -m x")).toBe("Working with Git");
    expect(run("ls -la src")).toBe("Looking through folders");
    expect(run("curl -s https://example.com")).toBe("Fetching a page");
  });

  it("reads files, searches and edits by the program's own job", () => {
    expect(run("cat src/crew.ts")).toBe("Reading crew.ts");
    expect(run("head -50 README")).toBe("Reading a file");
    expect(run("Get-Content C:\\src\\App.tsx")).toBe("Reading App.tsx");
    expect(run("sed -i 's/a/b/' src/crew.ts")).toBe("Editing crew.ts");
    // A search for "test" runs no tests.
    expect(run("grep -rn test src")).toBe("Searching the project");
    expect(run("git grep crewOf")).toBe("Searching the project");
  });

  it("picks the most telling program of a chain and skips setup", () => {
    expect(run("cd src-tauri && cargo test 2>&1 | tail -20")).toBe("Running the tests");
    expect(run("FOO=1 sudo make")).toBe("Building the project");
    expect(run("cd somewhere")).toBe("Running a command");
    expect(commandPurpose("cd x; export A=1")).toBeNull();
  });

  it("names any other program by its plain name", () => {
    expect(run("C:\\Tools\\Node.EXE script.js")).toBe("Running node");
    expect(commandPurpose("python tools/x.py")).toEqual({ kind: "program", program: "python" });
  });
});
