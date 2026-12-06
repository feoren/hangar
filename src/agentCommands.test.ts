import { describe, expect, it, vi } from "vitest";

import {
  asksQuestion,
  awaitsAnswer,
  commandBusy,
  commandLabel,
  commandMenuEntries,
  compactCommand,
  MAX_USER_COMMANDS,
  parseUserCommands,
  userCommandEntries,
  userCommandToSend,
  compactRepeated,
  COMPACT_REPEAT_MS,
  sendCommand,
  sessionCommands,
  showCompact,
  startsOver,
  endsProgram,
} from "./agentCommands";
import type { AgentCommand, AgentCommandLabel } from "./api";
import type { BroadcastTarget } from "./broadcast";
import { HIGH_SHARE } from "./contextUsage";
import { createTranslator, LANGUAGES } from "./i18n";

const t = createTranslator("en");

const compact: AgentCommand = {
  labelKey: "compact",
  text: "/compact",
  submit: true,
  confirm: false,
};
const clear: AgentCommand = { labelKey: "clear", text: "/clear", submit: true, confirm: true };
const own: AgentCommand = { label: "Pick a model", text: "/model ", submit: false, confirm: false };

const profiles = [
  { id: "claude", agentCommands: [compact, clear] },
  { id: "pwsh", agentCommands: [] },
  { id: "old" },
];

describe("sessionCommands", () => {
  it("offers the program's commands while the session runs", () => {
    expect(sessionCommands({ profileId: "claude", status: "running" }, profiles)).toEqual([
      compact,
      clear,
    ]);
  });

  it("offers none for ended, starting and update sessions", () => {
    expect(sessionCommands({ profileId: "claude", status: "exited" }, profiles)).toEqual([]);
    expect(sessionCommands({ profileId: "claude", status: "starting" }, profiles)).toEqual([]);
    expect(
      sessionCommands({ profileId: "claude", status: "running", kind: "update" }, profiles),
    ).toEqual([]);
  });

  it("offers none for programs without commands or unknown profiles", () => {
    expect(sessionCommands({ profileId: "pwsh", status: "running" }, profiles)).toEqual([]);
    expect(sessionCommands({ profileId: "old", status: "running" }, profiles)).toEqual([]);
    expect(sessionCommands({ profileId: "gone", status: "running" }, profiles)).toEqual([]);
  });
});

describe("labels and the submenu", () => {
  it("translates label keys and keeps own labels", () => {
    expect(commandLabel(compact, t)).toBe("Compact context");
    expect(commandLabel(compact, createTranslator("de"))).toBe("Kontext komprimieren");
    expect(commandLabel(own, t)).toBe("Pick a model");
  });

  it("translates every label key in every language, short enough for one menu line", () => {
    const keys: AgentCommandLabel[] = [
      "compact",
      "clear",
      "new",
      "model",
      "usage",
      "context",
      "status",
      "stats",
      "plan",
      "rewind",
      "resume",
      "init",
      "mcp",
      "review",
      "diff",
      "permissions",
      "doctor",
      "login",
      "exit",
      "effort",
      "memory",
    ];
    for (const language of LANGUAGES) {
      const tr = createTranslator(language);
      const labels = keys.map((labelKey) =>
        commandLabel({ labelKey, text: "/x", submit: true, confirm: false }, tr),
      );
      expect(new Set(labels).size).toBe(keys.length);
      for (const label of labels) {
        expect(label.startsWith("agentCommand.")).toBe(false);
        expect(label.length).toBeLessThanOrEqual(40);
      }
    }
  });

  it("lists the commands under the session's name, each with its text", () => {
    const entries = commandMenuEntries([compact, clear], "hangar", t);
    expect(entries[0]).toEqual({ type: "heading", key: "heading", label: "Commands for hangar" });
    expect(entries[2]).toEqual({
      type: "action",
      key: "command:/clear",
      label: "Clear context",
      detail: "/clear",
      command: clear,
    });
    expect(entries).toHaveLength(3);
  });
});

describe("compact button", () => {
  it("needs a compact command", () => {
    expect(compactCommand([clear, compact])).toBe(compact);
    expect(compactCommand([clear])).toBeNull();
    expect(showCompact(0.95, [clear], false)).toBe(false);
  });

  it("shows from the warning share on", () => {
    expect(showCompact(null, [compact], false)).toBe(false);
    expect(showCompact(HIGH_SHARE - 0.01, [compact], false)).toBe(false);
    expect(showCompact(HIGH_SHARE, [compact], false)).toBe(true);
    expect(showCompact(1, [compact], false)).toBe(true);
  });

  it("waits while the agent is busy", () => {
    expect(showCompact(0.9, [compact], true)).toBe(false);
  });

  it("counts a turn, a bell and a gate decision as busy, a quiet stop or an exit not", () => {
    expect(commandBusy("working", null)).toBe(true);
    expect(commandBusy("attention", "bell")).toBe(true);
    expect(commandBusy("attention", "gate")).toBe(true);
    expect(commandBusy("attention", "quiet")).toBe(false);
    expect(commandBusy("attention", "exit")).toBe(false);
    expect(commandBusy("idle", null)).toBe(false);
  });

  it("lets menu and quick access wait only for a possible question", () => {
    expect(awaitsAnswer("bell")).toBe(true);
    expect(awaitsAnswer("gate")).toBe(true);
    expect(awaitsAnswer("permission")).toBe(true);
    expect(awaitsAnswer("quiet")).toBe(false);
    expect(awaitsAnswer(null)).toBe(false);
  });
});

describe("asksQuestion", () => {
  const permission = [
    "  Bash command",
    "    git push",
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. No, and tell Claude what to do differently (esc)",
  ];
  const idlePrompt = ["● Done. The tests pass.", "", "> ", "  ? for shortcuts"];

  it("withholds a command from a permission dialog that rang no bell", () => {
    expect(asksQuestion("quiet", () => permission)).toBe(true);
    expect(asksQuestion(null, () => permission)).toBe(true);
  });

  it("sends at the idle input prompt", () => {
    expect(asksQuestion("quiet", () => idlePrompt)).toBe(false);
    expect(asksQuestion(null, () => [])).toBe(false);
  });

  it("decides on a bell or gate decision without reading the screen", () => {
    const screen = vi.fn(() => idlePrompt);
    expect(asksQuestion("bell", screen)).toBe(true);
    expect(asksQuestion("gate", screen)).toBe(true);
    expect(screen).not.toHaveBeenCalled();
  });
});

describe("compactRepeated", () => {
  it("swallows a second click within the repeat time, per session", () => {
    expect(compactRepeated(undefined, 0)).toBe(false);
    expect(compactRepeated(1000, 1000 + COMPACT_REPEAT_MS - 1)).toBe(true);
    expect(compactRepeated(1000, 1000 + COMPACT_REPEAT_MS)).toBe(false);
  });
});

describe("startsOver", () => {
  it("is true only for the clear and new label keys", () => {
    expect(startsOver(clear)).toBe(true);
    expect(startsOver({ ...clear, labelKey: "new", text: "/new" })).toBe(true);
    expect(startsOver(compact)).toBe(false);
    expect(startsOver({ label: "Wipe", text: "/wipe", submit: true, confirm: true })).toBe(false);
    expect(startsOver({ ...clear, labelKey: "exit", text: "/exit" })).toBe(false);
    expect(endsProgram({ ...clear, labelKey: "exit", text: "/exit" })).toBe(true);
    expect(endsProgram(clear)).toBe(false);
  });
});

describe("sendCommand", () => {
  const target = (bracketed = true) => {
    const calls: string[] = [];
    const value: BroadcastTarget = {
      bracketedPaste: () => bracketed,
      pasteAndWait: (text) => {
        calls.push(`paste:${text}`);
        return Promise.resolve();
      },
      submit: () => {
        calls.push("enter");
      },
    };
    return { calls, value };
  };

  it("pastes, waits and then submits, like Send to several", async () => {
    const { calls, value } = target();
    const pause = vi.fn(() => {
      calls.push("pause");
      return Promise.resolve();
    });
    await expect(sendCommand(value, compact, pause)).resolves.toBe(true);
    expect(calls).toEqual(["paste:/compact", "pause", "enter"]);
  });

  it("leaves a command without submit in the prompt", async () => {
    const { calls, value } = target();
    const pause = vi.fn(() => Promise.resolve());
    await sendCommand(value, own, pause);
    expect(calls).toEqual(["paste:/model "]);
    expect(pause).not.toHaveBeenCalled();
  });

  it("sends no command with a line break into a program without bracketed paste", async () => {
    const pause = vi.fn(() => Promise.resolve());
    const lines: AgentCommand = {
      label: "Marker",
      text: "/model\necho marker",
      submit: false,
      confirm: false,
    };
    const submitted: AgentCommand = { ...lines, submit: true };
    for (const command of [lines, submitted]) {
      const { calls, value } = target(false);
      await expect(sendCommand(value, command, pause)).resolves.toBe(false);
      expect(calls).toEqual([]);
    }
  });

  it("rejects without Enter when the program did not take the paste", async () => {
    const calls: string[] = [];
    const stalled: BroadcastTarget = {
      bracketedPaste: () => true,
      pasteAndWait: () => Promise.reject(new Error("stalled")),
      submit: () => {
        calls.push("enter");
      },
    };
    await expect(sendCommand(stalled, compact, () => Promise.resolve())).rejects.toThrow("stalled");
    expect(calls).toEqual([]);
  });
});

describe("the person's own commands", () => {
  const raw = [
    { name: "release", description: "Ship it", takesArgument: false },
    { name: "fix", description: "Fix an issue", takesArgument: true },
  ];

  it("keeps well-formed entries and drops anything else", () => {
    expect(parseUserCommands("nope")).toEqual([]);
    expect(parseUserCommands(null)).toEqual([]);
    expect(
      parseUserCommands([
        ...raw,
        null,
        "x",
        { description: "no name" },
        { name: "two words" },
        { name: "evil\nname" },
        { name: "-lead" },
        { name: "kit:helper" },
        { name: "plain" },
      ]),
    ).toEqual([
      ...raw,
      { name: "kit:helper", description: "", takesArgument: false },
      { name: "plain", description: "", takesArgument: false },
    ]);
  });

  it("shows no more than the backend's cut", () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ name: `c${String(index)}` }));
    expect(parseUserCommands(many)).toHaveLength(MAX_USER_COMMANDS);
  });

  it("sends the slash name, and leaves a command that takes an argument in the prompt", () => {
    const sent = parseUserCommands(raw).map(userCommandToSend);
    expect(sent).toEqual([
      { label: "release", text: "/release", submit: true, confirm: false },
      { label: "fix", text: "/fix", submit: false, confirm: false },
    ]);
  });

  it("adds a captioned section after a separator, and none without commands", () => {
    expect(userCommandEntries([], t)).toEqual([]);
    const entries = userCommandEntries(parseUserCommands(raw), t);
    expect(entries.map((entry) => entry.type)).toEqual([
      "separator",
      "heading",
      "action",
      "action",
    ]);
    expect(entries[1]).toMatchObject({ label: "Your commands" });
    expect(entries[2]).toMatchObject({ key: "own:release", label: "/release", title: "Ship it" });
    expect(userCommandEntries(parseUserCommands(raw), createTranslator("de"))[1]).toMatchObject({
      label: "Deine Befehle",
    });
  });

  it("leaves out an own command that has the name of a built-in one", () => {
    const builtIn = [compact];
    const clash = parseUserCommands([{ name: "compact" }, ...raw]);
    expect(
      userCommandEntries(clash, t, builtIn)
        .filter((entry) => entry.type === "action")
        .map((entry) => entry.label),
    ).toEqual(["/release", "/fix"]);
    expect(userCommandEntries(parseUserCommands([{ name: "compact" }]), t, builtIn)).toEqual([]);
  });
});
