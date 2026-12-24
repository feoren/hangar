import { describe, expect, it } from "vitest";

import { belowNotice, GUARD_LINES, looksLikeQuestion, showsEmptyInput } from "./promptGuard";

// Synthetic screens in the shape of each CLI; texts are harmless markers, not real transcripts.

describe("looksLikeQuestion: Claude Code shapes", () => {
  it("sees a permission dialog with a pointer on the first choice", () => {
    expect(
      looksLikeQuestion([
        "⏺ Bash(echo marker)",
        " Bash command",
        "   echo marker",
        " Do you want to proceed?",
        " ❯ 1. Yes",
        "   2. Yes, and don't ask again for echo commands in this folder",
        "   3. No, and tell Claude what to do differently (esc)",
      ]),
    ).toBe(true);
  });

  it("sees a choice list even without a known phrase", () => {
    expect(looksLikeQuestion(["Pick one", " ❯ 1. Marker A", "   2. Marker B"])).toBe(true);
  });

  it("does not take a linked member's quoted numbered list for a choice", () => {
    expect(
      looksLikeQuestion([
        '[Message from agent "web" (link group), not from the person]',
        "| 1. Marker A",
        "| 2. Marker B",
      ]),
    ).toBe(false);
  });

  it("lets the idle input prompt through", () => {
    expect(
      looksLikeQuestion([
        "⏺ Done. The marker file is updated.",
        "",
        "────────────────────────────────",
        "> ",
        "────────────────────────────────",
        "  ? for shortcuts",
      ]),
    ).toBe(false);
  });
});

describe("looksLikeQuestion: Codex CLI shapes", () => {
  it("sees the command approval", () => {
    expect(
      looksLikeQuestion([
        "Would you like to run the following command?",
        "  $ echo marker",
        "› 1. Yes, proceed",
        "  2. Yes, and don't ask again for commands that start with `echo`",
        "  3. No, and tell Codex what to do differently",
      ]),
    ).toBe(true);
  });

  it("lets the idle composer through", () => {
    expect(
      looksLikeQuestion([
        "• Updated the marker file.",
        "",
        "› Ask Codex to do anything",
        "  100% context left",
      ]),
    ).toBe(false);
  });
});

describe("looksLikeQuestion: Gemini CLI shapes", () => {
  it("sees the tool confirmation", () => {
    expect(
      looksLikeQuestion([
        "│ ?  Shell echo marker",
        "│ Allow execution of: 'echo'?",
        "│ ● 1. Yes, allow once",
        "│   2. Yes, allow always",
        "│   3. No, suggest changes (esc)",
      ]),
    ).toBe(true);
  });

  it("lets the idle input box through", () => {
    expect(
      looksLikeQuestion([
        "✦ The marker is in place.",
        "╭──────────╮",
        "│ >   Type your message or @path/to/file │",
        "╰──────────╯",
      ]),
    ).toBe(false);
  });
});

describe("looksLikeQuestion: numbered answers", () => {
  it("lets a numbered Claude Code answer through", () => {
    expect(
      looksLikeQuestion([
        "● 1. Updated the marker file.",
        "  2. Added a test for it.",
        "",
        "> ",
        "  ? for shortcuts",
      ]),
    ).toBe(false);
  });
});

describe("looksLikeQuestion: classic prompts and limits", () => {
  it("sees yes or no prompts", () => {
    expect(looksLikeQuestion(["Overwrite marker.txt? (y/n)"])).toBe(true);
    expect(looksLikeQuestion(["Continue? [Y/n]"])).toBe(true);
    expect(looksLikeQuestion(["Continue? [y/N]"])).toBe(true);
  });

  it("sees Aider's confirmation prompt", () => {
    expect(looksLikeQuestion(["Run shell command? (Y)es/(N)o [Yes]:"])).toBe(true);
    expect(
      looksLikeQuestion(["Add marker.txt to the chat? (Y)es/(N)o/(D)on't ask again [Yes]:"]),
    ).toBe(true);
  });

  it("does not take a plain numbered list in the answer for a choice", () => {
    expect(looksLikeQuestion(["Steps:", "1. Marker one", "2. Marker two", "> "])).toBe(false);
  });

  it("only reads the newest lines", () => {
    const old = [
      "Do you want to proceed?",
      ...Array.from({ length: GUARD_LINES }, (_, i) => `line ${String(i)}`),
    ];
    expect(looksLikeQuestion(old)).toBe(false);
  });

  it("ignores empty rows when counting the newest lines", () => {
    expect(looksLikeQuestion(["Do you want to proceed?", ...Array<string>(40).fill("")])).toBe(
      true,
    );
  });
});

describe("showsEmptyInput", () => {
  const rule = "─".repeat(40);
  // Shape measured with Claude Code 2.1.357 after `--resume`, status line included.
  const resumed = ["● Done.", "", rule, "❯ ", rule, "  [Model] medium", "  auto mode on"];

  it("sees Claude Code's empty input block, also after a resume", () => {
    expect(showsEmptyInput(resumed)).toBe(true);
    expect(showsEmptyInput(resumed.map((line) => line.replace("❯ ", "❯\u00a0")))).toBe(true);
    expect(showsEmptyInput([...resumed, "", ""])).toBe(true);
  });

  it("is false while the input line holds text", () => {
    expect(showsEmptyInput([rule, "❯ half a thought", rule])).toBe(false);
    expect(showsEmptyInput([rule, "❯ ", "  second line", rule])).toBe(false);
  });

  it("is false for dialogs, a loading screen and other programs", () => {
    expect(showsEmptyInput([])).toBe(false);
    expect(showsEmptyInput([rule, "Continue here?", "❯ 1. Exit", "  2. Continue", rule])).toBe(
      false,
    );
    expect(showsEmptyInput(["PS C:\\work> "])).toBe(false);
    expect(showsEmptyInput(["❯ "])).toBe(false);
  });

  it("sees an indented choice without numbers below an old block", () => {
    expect(showsEmptyInput([...resumed, " ❯ Exit", "   Continue here"])).toBe(false);
  });

  it("ignores the block an earlier process left above Hangar's notice", () => {
    const notice = "[Restarted at some time]";
    const old = [...resumed, "", notice];
    expect(showsEmptyInput(belowNotice(old, notice))).toBe(false);
    expect(showsEmptyInput(belowNotice([...old, "Loading"], notice))).toBe(false);
    expect(showsEmptyInput(belowNotice([...old, ...resumed], notice))).toBe(true);
    // Wrapped in a narrow terminal, and gone once the program cleared the screen.
    const wrapped = [...resumed, notice.slice(0, 12), notice.slice(12)];
    expect(showsEmptyInput(belowNotice(wrapped, notice))).toBe(false);
    expect(showsEmptyInput(belowNotice(resumed, notice))).toBe(true);
    expect(belowNotice(resumed, null)).toEqual(resumed);
  });

  it("does not take an old input block for the current one", () => {
    expect(showsEmptyInput([...resumed, "Continue here?", "❯ 1. Exit", "  2. Continue"])).toBe(
      false,
    );
  });
});
