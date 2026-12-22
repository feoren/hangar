import { describe, expect, it } from "vitest";

import type { AttentionReason, AttentionState } from "./attention";
import {
  decisionText,
  decisionToShow,
  EMPTY_GATE,
  freshDecisions,
  freshRuleAnswers,
  gateHint,
  parseGateRules,
  ruleAnswerText,
  ruleFolder,
  ruleText,
  RULE_NOTE_MS,
  type AskRule,
  type RuleAnswer,
  gateSetup,
  isShippedRule,
  parseGateSnapshot,
  waitingSessions,
  withGate,
  type PendingDecision,
} from "./gate";
import { createTranslator, LANGUAGES } from "./i18n";
import guardRulesText from "../src-tauri/src/command_guard.toml?raw";
import guardSource from "../src-tauri/src/command_guard.rs?raw";

const t = createTranslator("en");
const names = new Map([
  [1, "Claude Code"],
  [2, "Codex · feature"],
  [3, "Gemini"],
]);
const nameOf = (id: number) => names.get(id) ?? `#${String(id)}`;

const NO_TEAMMATES: string[] = [];

/** As the backend serializes it (camelCase). */
const rawDecision = {
  id: 7,
  sessionId: 1,
  tool: "Edit",
  path: "src/x.ts",
  otherSessions: [2],
  teammates: NO_TEAMMATES,
  level: "overlappingLines",
  lines: [{ start: 10, end: 14 }],
  createdAt: 1_762_700_000_000,
};

function decision(overrides: Partial<PendingDecision> = {}): PendingDecision {
  return {
    ...rawDecision,
    reserved: [],
    level: "overlappingLines",
    command: null,
    agents: [],
    ...overrides,
  };
}

/** A held shell command as the backend serializes it. */
const rawCommand = {
  id: 9,
  sessionId: 1,
  tool: "Bash",
  path: "",
  otherSessions: [],
  teammates: [],
  reserved: [],
  level: "sameFile",
  lines: [],
  createdAt: 1_762_700_000_000,
  command: {
    rules: [
      {
        id: "git-push-force",
        description: "git push --force overwrites the branch on the remote",
        builtin: true,
      },
    ],
    call: "git push --force",
    text: "git push --force\ngit status",
    hidden: 0,
    rememberable: true,
    allowable: true,
  },
};

describe("held shell commands", () => {
  it("parses a command decision without a file or other sessions", () => {
    const parsed = parseGateSnapshot({ enabled: true, pending: [rawCommand, rawDecision] });
    expect(parsed?.pending.map((entry) => entry.id)).toEqual([7, 9]);
    const held = parsed?.pending[1];
    expect(held?.command?.rules[0]?.id).toBe("git-push-force");
    expect(held?.path).toBe("");
    expect(parsed?.pending[0]?.command).toBeNull();
  });

  it("refuses a command without its rule or text", () => {
    for (const command of [
      { ...rawCommand.command, rules: [] },
      { ...rawCommand.command, rules: [{ id: "", description: "x", builtin: false }] },
      { ...rawCommand.command, rules: [{ id: "x", description: 3, builtin: false }] },
      { ...rawCommand.command, text: "" },
      { ...rawCommand.command, hidden: -1 },
      { ...rawCommand.command, rememberable: "yes" },
      { ...rawCommand.command, allowable: undefined },
      "git push",
    ]) {
      expect(
        parseGateSnapshot({ enabled: true, pending: [{ ...rawCommand, command }] }),
      ).toBeNull();
    }
  });

  it("names the session and the rule's description", () => {
    const held = parseGateSnapshot({ enabled: true, pending: [rawCommand] })?.pending[0];
    if (held === undefined) throw new Error("not parsed");
    expect(decisionText(held, nameOf, t)).toEqual({
      title: "Claude Code wants to run a dangerous command",
      detail: "git push --force overwrites the branch on the remote",
    });
  });

  it("shows Hangar's own rules translated and the user's wording as written", () => {
    const de = createTranslator("de");
    const shipped: AskRule = {
      id: "git-push-force",
      description: "git push --force overwrites the branch on the remote",
      builtin: true,
    };
    expect(ruleText(shipped, de)).toBe("git push --force überschreibt den Branch auf dem Remote");
    // The user changed the shipped description: their words, not the translation.
    const changed: AskRule = { ...shipped, description: "never on main", builtin: false };
    expect(ruleText(changed, de)).toBe("never on main");
    // A rule of the user's own, with an invisible character shown.
    const own: AskRule = { id: "my-rule", description: "no\u202edeploy", builtin: false };
    expect(ruleText(own, de)).toBe("no<U+202E>deploy");
    // Built-in rules Hangar adds itself.
    const config: AskRule = { id: "hangar-config", description: "x", builtin: true };
    expect(ruleText(config, t)).toBe(
      "Touches Hangar's own settings (the rules file or the remembered answers)",
    );
    // An unknown id marked built-in falls back to the description.
    expect(ruleText({ id: "future-rule", description: "later", builtin: true }, t)).toBe("later");
  });

  it("translates every rule Hangar ships, in every language", () => {
    // The rules of the default file with their descriptions, and the built-in ones the guard
    // adds itself: a new rule without a translation would show its English description.
    const fileRules = [
      ...guardRulesText.matchAll(/^id = "([^"]+)"\r?\ndescription = "([^"]+)"/gm),
    ].map((match) => ({ id: match[1] ?? "", description: match[2] ?? "" }));
    const builtIn = [...guardSource.matchAll(/^pub const RULE_\w+: &str = "([^"]+)";/gm)].map(
      (match) => match[1] ?? "",
    );
    expect(fileRules.length).toBeGreaterThanOrEqual(11);
    expect(builtIn.length).toBeGreaterThanOrEqual(4);
    for (const { id, description } of fileRules) {
      expect(isShippedRule(id), id).toBe(true);
      // The English text is the file's own wording.
      expect(ruleText({ id, description: "untranslated", builtin: true }, t), id).toBe(description);
    }
    const ids = [...fileRules.map((rule) => rule.id), ...builtIn];
    for (const language of LANGUAGES) {
      const translate = createTranslator(language);
      for (const id of ids) {
        expect(isShippedRule(id), id).toBe(true);
        const text = ruleText({ id, description: "untranslated", builtin: true }, translate);
        expect(text, `${language} ${id}`).not.toBe("untranslated");
        const codes = Array.from(text, (c) => c.codePointAt(0));
        expect(codes, `${language} ${id}`).not.toContain(0x2013);
        expect(codes, `${language} ${id}`).not.toContain(0x2014);
      }
    }
  });

  it("names a command rule's answer by its rule", () => {
    const entry: RuleAnswer = {
      ...rawAnswer,
      scope: "command",
      effect: "deny",
      path: "git reset --hard",
      rulePath: "git-reset-hard",
    };
    expect(ruleAnswerText(entry, t)).toBe(
      "Remembered answer: git reset --hard refused (command rule git-reset-hard)",
    );
    const rules = parseGateRules([
      {
        id: 1,
        projectName: "app",
        path: "git-reset-hard",
        scope: "command",
        effect: "allow",
        createdAt: 1,
      },
    ]);
    expect(rules).toHaveLength(1);
  });
});

const rawAnswer = {
  id: 4,
  at: 1_762_700_000_000,
  sessionId: 1,
  session: "Claude Code",
  projectName: "app",
  path: "src/auth/login.ts",
  ruleId: 2,
  rulePath: "src/auth",
  scope: "folder",
  effect: "allow",
};

describe("remembered answers", () => {
  it("reads the log and keeps the decisions when a log entry is malformed", () => {
    const parsed = parseGateSnapshot({
      enabled: true,
      pending: [rawDecision],
      log: [
        { ...rawAnswer, id: 3 },
        rawAnswer,
        { ...rawAnswer, id: 5, effect: "maybe" },
        { ...rawAnswer, id: 6, path: "" },
        "garbage",
      ],
    });
    expect(parsed?.pending).toHaveLength(1);
    expect(parsed?.log.map((entry) => entry.id)).toEqual([4, 3]);
    // Older backends send no log.
    expect(parseGateSnapshot({ enabled: true, pending: [] })?.log).toEqual([]);
  });

  it("parses rules tolerantly and sorts them by project and path", () => {
    const rule = {
      id: 1,
      projectName: "web",
      path: "src",
      scope: "folder",
      effect: "deny",
      createdAt: 1,
    };
    const rules = parseGateRules([
      rule,
      { ...rule, id: 2, projectName: "app", path: "z.ts", scope: "file", effect: "allow" },
      { ...rule, id: 3, projectName: "app", path: "a.ts", scope: "file" },
      { ...rule, id: 4, scope: "everything" },
      { ...rule, id: -1 },
      null,
    ]);
    expect(rules.map((entry) => entry.id)).toEqual([3, 2, 1]);
    expect(parseGateRules("nope")).toEqual([]);
  });

  it("offers a folder only for a file below the top of the project", () => {
    expect(ruleFolder("src/auth/login.ts")).toBe("src/auth");
    expect(ruleFolder("README.md")).toBeNull();
    expect(ruleFolder("/x")).toBeNull();
  });

  it("shows each automatic answer once and only while it is new", () => {
    const answer = (id: number, at: number): RuleAnswer => ({
      ...rawAnswer,
      scope: "folder",
      effect: "allow",
      id,
      at,
    });
    const now = 1_000_000;
    const log = [answer(3, now - 100), answer(2, now - 200), answer(1, now - RULE_NOTE_MS - 1)];
    expect(freshRuleAnswers(0, log, now).map((entry) => entry.id)).toEqual([2, 3]);
    expect(freshRuleAnswers(2, log, now).map((entry) => entry.id)).toEqual([3]);
    expect(freshRuleAnswers(3, log, now)).toEqual([]);
  });

  it("names the file and the rule in the note", () => {
    const allowed: RuleAnswer = { ...rawAnswer, scope: "folder", effect: "allow" };
    expect(ruleAnswerText(allowed, t)).toBe(
      "Remembered answer: src/auth/login.ts allowed (src/auth/)",
    );
    const denied: RuleAnswer = {
      ...allowed,
      effect: "deny",
      scope: "file",
      rulePath: allowed.path,
    };
    expect(ruleAnswerText(denied, t)).toBe(
      "Remembered answer: src/auth/login.ts refused (src/auth/login.ts)",
    );
  });
});

describe("parseGateSnapshot", () => {
  it("accepts the backend's snapshot", () => {
    expect(parseGateSnapshot({ enabled: true, pending: [rawDecision] })).toEqual({
      enabled: true,
      pending: [decision()],
      log: [],
    });
    expect(parseGateSnapshot({ enabled: false, pending: [] })).toEqual(EMPTY_GATE);
  });

  it("reads the sub-agents a decision names and drops malformed ones", () => {
    const agents = (value: unknown) =>
      parseGateSnapshot({ enabled: true, pending: [{ ...rawDecision, agents: value }] })?.pending[0]
        ?.agents;
    expect(
      agents([
        { id: "aaafc28bb29131913", agentType: "general-purpose" },
        { id: "b2" },
        { id: "b2", agentType: "Explore" },
        { id: "c/3", agentType: "Explore" },
        { id: "d4", agentType: "two words" },
        "e5",
      ]),
    ).toEqual([
      { id: "aaafc28bb29131913", agentType: "general-purpose" },
      { id: "b2", agentType: null },
      { id: "d4", agentType: null },
    ]);
    // Missing or not a list: nobody is named, the decision itself still shows.
    expect(agents(undefined)).toEqual([]);
    expect(agents("a1")).toEqual([]);
    expect(agents([{ id: "a".repeat(65) }])).toEqual([]);
    expect(agents(Array.from({ length: 9 }, (_, i) => ({ id: `a${String(i)}` })))).toHaveLength(4);
  });

  it("keeps any tool name and empty lines (whole file or unknown)", () => {
    const parsed = parseGateSnapshot({
      enabled: true,
      pending: [{ ...rawDecision, tool: "SomeFutureTool", level: "sameFile", lines: [] }],
    });
    expect(parsed?.pending[0]?.tool).toBe("SomeFutureTool");
    expect(parsed?.pending[0]?.lines).toEqual([]);
  });

  it("sorts the queue by id, oldest first", () => {
    const parsed = parseGateSnapshot({
      enabled: true,
      pending: [
        { ...rawDecision, id: 9 },
        { ...rawDecision, id: 3 },
      ],
    });
    expect(parsed?.pending.map((d) => d.id)).toEqual([3, 9]);
  });

  it("rejects malformed snapshots as a whole", () => {
    const bad: unknown[] = [
      null,
      undefined,
      "snapshot",
      42,
      [],
      { pending: [] },
      { enabled: "yes", pending: [] },
      { enabled: true, pending: {} },
      { enabled: true, pending: [null] },
      { enabled: true, pending: [{ ...rawDecision, id: -1 }] },
      { enabled: true, pending: [{ ...rawDecision, id: 1.5 }] },
      { enabled: true, pending: [{ ...rawDecision, id: "7" }] },
      { enabled: true, pending: [{ ...rawDecision, sessionId: null }] },
      { enabled: true, pending: [{ ...rawDecision, tool: 1 }] },
      { enabled: true, pending: [{ ...rawDecision, path: "" }] },
      { enabled: true, pending: [{ ...rawDecision, path: ["src/x.ts"] }] },
      { enabled: true, pending: [{ ...rawDecision, otherSessions: [] }] },
      { enabled: true, pending: [{ ...rawDecision, otherSessions: [2, "3"] }] },
      { enabled: true, pending: [{ ...rawDecision, teammates: [""] }] },
      { enabled: true, pending: [{ ...rawDecision, teammates: [1] }] },
      { enabled: true, pending: [{ ...rawDecision, level: "none" }] },
      { enabled: true, pending: [{ ...rawDecision, reserved: [{ who: "Anna", title: "" }] }] },
      { enabled: true, pending: [{ ...rawDecision, reserved: [{ who: 1, title: "Fix" }] }] },
      { enabled: true, pending: [{ ...rawDecision, lines: [{ start: 5, end: 2 }] }] },
      { enabled: true, pending: [{ ...rawDecision, lines: [{ start: 1 }] }] },
      { enabled: true, pending: [{ ...rawDecision, lines: null }] },
      { enabled: true, pending: [{ ...rawDecision, createdAt: Number.NaN }] },
      { enabled: true, pending: [{ ...rawDecision, createdAt: -5 }] },
      { enabled: true, pending: [{ ...rawDecision, createdAt: "now" }] },
      { enabled: true, pending: [rawDecision, rawDecision] },
    ];
    for (const value of bad) expect(parseGateSnapshot(value), JSON.stringify(value)).toBeNull();
  });

  it("keeps hostile path characters for display to reveal", () => {
    const path = "src/‮gnp.ts\u0007";
    const parsed = parseGateSnapshot({ enabled: true, pending: [{ ...rawDecision, path }] });
    expect(parsed?.pending[0]?.path).toBe(path);
  });
});

describe("decisionText", () => {
  it("names the waiting session, the file, the other session and its lines", () => {
    expect(decisionText(decision(), nameOf, t)).toEqual({
      title: "Claude Code wants to change src/x.ts",
      detail: "Also being changed by Codex · feature: lines 10 to 14",
    });
  });

  it("writes a single line and several ranges", () => {
    const one = decision({ lines: [{ start: 3, end: 3 }] });
    expect(decisionText(one, nameOf, t).detail).toBe(
      "Also being changed by Codex · feature: line 3",
    );
    const several = decision({
      lines: [
        { start: 3, end: 3 },
        { start: 10, end: 14 },
      ],
    });
    expect(decisionText(several, nameOf, t).detail).toBe(
      "Also being changed by Codex · feature: line 3, lines 10 to 14",
    );
  });

  it("leaves the lines out at file level or when unknown", () => {
    expect(decisionText(decision({ level: "sameFile" }), nameOf, t).detail).toBe(
      "Also being changed by Codex · feature",
    );
    expect(decisionText(decision({ lines: [] }), nameOf, t).detail).toBe(
      "Also being changed by Codex · feature",
    );
  });

  it("waits for a teammate alone, and names teammates after the own sessions", () => {
    const parsed = parseGateSnapshot({
      enabled: true,
      pending: [{ ...rawDecision, otherSessions: [], teammates: ["Anna (Claude Code)"] }],
    });
    expect(parsed?.pending[0]?.teammates).toEqual(["Anna (Claude Code)"]);
    const text = decisionText(
      decision({ otherSessions: [2], teammates: ["Anna (Claude Code)"], level: "sameFile" }),
      nameOf,
      t,
    );
    expect(text.detail).toBe("Also being changed by Codex · feature, Anna (Claude Code)");
    // An older backend sends no teammates: none.
    const older = Object.fromEntries(
      Object.entries(rawDecision).filter(([key]) => key !== "teammates"),
    );
    expect(parseGateSnapshot({ enabled: true, pending: [older] })?.pending[0]?.teammates).toEqual(
      [],
    );
  });

  it("lists every other session and numbers unknown ones", () => {
    const text = decisionText(decision({ otherSessions: [2, 3, 8], level: "sameFile" }), nameOf, t);
    expect(text.detail).toBe("Also being changed by Codex · feature, Gemini, #8");
  });

  it("shows invisible and control characters in the path as placeholders", () => {
    const text = decisionText(decision({ path: "src/‮gnp.ts" }), nameOf, t);
    expect(text.title).toBe("Claude Code wants to change src/<U+202E>gnp.ts");
  });

  it("speaks the user's language", () => {
    const de = createTranslator("de");
    expect(decisionText(decision({ level: "sameFile" }), nameOf, de)).toEqual({
      title: "Claude Code will src/x.ts ändern",
      detail: "Wird gerade auch von Codex · feature geändert",
    });
  });
});

describe("decisionToShow", () => {
  const pending = [
    decision({ id: 1, sessionId: 5 }),
    decision({ id: 2, sessionId: 1 }),
    decision({ id: 3, sessionId: 1 }),
    decision({ id: 4, sessionId: 6 }),
  ];

  it("shows the active session's oldest decision first", () => {
    expect(decisionToShow(pending, 1)?.id).toBe(2);
  });

  it("then the oldest of a session on screen, then the oldest overall", () => {
    expect(decisionToShow(pending, 9, new Set([6]))?.id).toBe(4);
    expect(decisionToShow(pending, 9)?.id).toBe(1);
    expect(decisionToShow(pending, null)?.id).toBe(1);
  });

  it("shows nothing while nothing waits", () => {
    expect(decisionToShow([], 1)).toBeNull();
  });
});

describe("freshDecisions", () => {
  it("reports each decision once", () => {
    const seen = new Set<number>();
    const first = { enabled: true, pending: [decision({ id: 1 })] };
    const fresh = freshDecisions(seen, first);
    expect(fresh.map((d) => d.id)).toEqual([1]);
    for (const d of fresh) seen.add(d.id);
    const second = { enabled: true, pending: [decision({ id: 1 }), decision({ id: 2 })] };
    expect(freshDecisions(seen, second).map((d) => d.id)).toEqual([2]);
    expect(freshDecisions(seen, first)).toEqual([]);
  });
});

describe("withGate", () => {
  const attention = new Map<number, AttentionState>([
    [1, "working"],
    [2, "attention"],
  ]);
  const reasons = new Map<number, AttentionReason>([[2, "bell"]]);

  it("marks sessions with a pending decision as waiting with the reason gate", () => {
    const waiting = waitingSessions({ enabled: true, pending: [decision({ sessionId: 1 })] });
    const view = withGate({ attention, reasons }, waiting);
    expect(view.attention.get(1)).toBe("attention");
    expect(view.reasons.get(1)).toBe("gate");
    expect(view.reasons.get(2)).toBe("bell");
    // The tracker's own maps stay untouched.
    expect(attention.get(1)).toBe("working");
  });

  it("returns the tracker's maps unchanged while nothing waits", () => {
    const view = { attention, reasons };
    expect(withGate(view, waitingSessions(EMPTY_GATE))).toBe(view);
  });
});

describe("gateHint", () => {
  it("names why a session's edits are not paused, and stays quiet otherwise", () => {
    expect(gateHint("noEndpoint", t)).toBe(t("gate.noEndpoint"));
    expect(gateHint("launcher", t)).toBe(t("gate.launcher"));
    expect(gateHint("profileSettings", t)).toBe(t("gate.profileSettings"));
    expect(gateHint("installPath", t)).toBe(t("gate.installPath"));
    expect(gateHint("hookFiles", t)).toBe(t("gate.hookFiles"));
    expect(gateHint("repoSettings", t)).toBe(t("gate.repoSettings"));
    expect(gateHint("repoHooks", t)).toBe(t("gate.repoHooks"));
    expect(gateHint("hooksDisabled", t)).toBe(t("gate.hooksDisabled"));
    expect(gateHint("projectFile", t)).toBe(t("gate.projectFile"));
    expect(gateHint("folderNotTrusted", t)).toBe(t("gate.folderNotTrusted"));
    expect(gateHint("needsWorktree", t)).toBe(t("gate.needsWorktree"));
    expect(gateHint("ownConfig", t)).toBe(t("gate.ownConfig"));
    expect(gateHint("needsShell", t)).toBe(t("gate.needsShell"));
    expect(gateHint("active", t)).toBeNull();
    expect(gateHint("none", t)).toBeNull();
    expect(gateHint(undefined, t)).toBeNull();
  });

  it("promises no protection in the setting's help", () => {
    const help = t("settings.gateHelp");
    expect(help).toContain("no protection");
    expect(help).toContain("terminal");
    expect(help).toContain("WSL");
  });
});

describe("gateSetup", () => {
  const never = () => new Promise<void>(() => undefined);

  it("lets the restore start only after the first setting reached the backend", async () => {
    const order: string[] = [];
    let answer: () => void = () => undefined;
    const setup = gateSetup(
      () =>
        new Promise<void>((resolve) => {
          answer = () => {
            order.push("configured");
            resolve();
          };
        }),
      never,
    );
    const restore = setup.ready.then(() => {
      order.push("restore");
    });
    const configuring = setup.configure(true);
    await Promise.resolve();
    expect(order).toEqual([]);
    answer();
    await Promise.all([configuring, restore]);
    expect(order).toEqual(["configured", "restore"]);
  });

  it("does not hold the restore when the backend refuses or never answers", async () => {
    const refused = gateSetup(() => Promise.reject(new Error("no backend")), never);
    await expect(refused.configure(true)).rejects.toThrow("no backend");
    await refused.ready;

    let elapse: () => void = () => undefined;
    const silent = gateSetup(
      () => new Promise(() => undefined),
      () =>
        new Promise<void>((resolve) => {
          elapse = resolve;
        }),
    );
    void silent.configure(true);
    elapse();
    await silent.ready;
  });

  it("passes every later setting on", async () => {
    const sent: boolean[] = [];
    const setup = gateSetup(async (enabled) => {
      sent.push(enabled);
      await Promise.resolve();
    }, never);
    await setup.configure(true);
    await setup.configure(false);
    expect(sent).toEqual([true, false]);
  });
});

describe("reserved folders", () => {
  it("shows a decision that only a teammate's reservation causes", () => {
    const raw = {
      ...rawDecision,
      otherSessions: [],
      level: "sameArea",
      reserved: [{ who: "Anna #3f9a2c1b…", title: "Fix login" }],
    };
    const parsed = parseGateSnapshot({ enabled: true, pending: [raw] });
    const shown = parsed?.pending[0];
    expect(shown?.reserved).toEqual(raw.reserved);
    if (shown === undefined) return;
    expect(decisionText(shown, nameOf, t).detail).toBe(
      "In the folder of a task in progress: “Fix login” by Anna #3f9a2c1b…",
    );
    // Nobody else at all: malformed.
    expect(parseGateSnapshot({ enabled: true, pending: [{ ...raw, reserved: [] }] })).toBeNull();
  });
});
