import { describe, expect, it } from "vitest";

import { instructionsReached, instructionsUnavailable, startOptions } from "./startOptions";

describe("instructionsUnavailable", () => {
  it("names installed programs behind a launcher only", () => {
    expect(
      instructionsUnavailable([
        { name: "Codex CLI", installed: true, instructions: "launcher" },
        { name: "Claude Code", installed: true, instructions: "yes" },
        { name: "Old Codex", installed: false, instructions: "launcher" },
        { name: "PowerShell", installed: true, instructions: "none" },
        { name: "Older backend", installed: true },
      ]),
    ).toEqual(["Codex CLI"]);
    expect(instructionsUnavailable([])).toEqual([]);
  });
});

describe("instructionsReached", () => {
  it("names installed programs that receive HANGAR.md only", () => {
    expect(
      instructionsReached([
        { name: "Codex CLI", installed: true, instructions: "launcher" },
        { name: "Claude Code", installed: true, instructions: "yes" },
        { name: "Old Gemini", installed: false, instructions: "yes" },
        { name: "PowerShell", installed: true, instructions: "none" },
        { name: "Older backend", installed: true },
      ]),
    ).toEqual(["Claude Code"]);
    expect(instructionsReached([])).toEqual([]);
  });
});

describe("startOptions", () => {
  const on = { hangarMd: true, worktreeUpstreamCheck: true };
  const off = { hangarMd: false, worktreeUpstreamCheck: false };

  it("asks for the upstream check only in a fresh worktree", () => {
    expect(startOptions(on, true)).toEqual({ instructions: true, startPrompt: "worktree" });
    expect(startOptions(on, false)).toEqual({ instructions: true, startPrompt: null });
  });

  it("follows both settings", () => {
    expect(startOptions(off, true)).toEqual({ instructions: false, startPrompt: null });
    expect(startOptions({ hangarMd: false, worktreeUpstreamCheck: true }, true)).toEqual({
      instructions: false,
      startPrompt: "worktree",
    });
  });

  it("lets a skill task replace the worktree check and carries its skill", () => {
    const skill = { name: "pdf-tools", dir: ".claude/skills", project: false };
    expect(startOptions(on, true, null, null, { prompt: "skillRevise", skill })).toEqual({
      instructions: true,
      startPrompt: "skillRevise",
      skill,
    });
    expect(startOptions(on, false)).not.toHaveProperty("skill");
  });

  it("names the sub-agent only when one is asked for", () => {
    expect(startOptions(on, false, "backend")).toEqual({
      instructions: true,
      startPrompt: null,
      subAgent: "backend",
    });
    expect(startOptions(on, false, null)).not.toHaveProperty("subAgent");
  });

  it("passes the chosen model, and none without a choice", () => {
    const model = { source: "ollama", id: "qwen3:8b" } as const;
    expect(startOptions(on, false, null, model)).toEqual({
      instructions: true,
      startPrompt: null,
      model,
    });
    expect(startOptions(on, false, null, null)).not.toHaveProperty("model");
  });
});
