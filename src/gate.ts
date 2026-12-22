// The gate (team service step B): before Claude Code edits a file that another of the user's
// running sessions is changing, the backend holds the agent's hook request open and the person
// decides in Hangar. The command guard holds a risky shell command of a team session the same way
// (backend command_guard.rs). This module checks the backend's snapshot of pending decisions,
// picks the one to show, builds the card's texts and tells which decisions are new (chime,
// notification).

import type { GateStatus } from "./api";
import type { AttentionReason, AttentionState } from "./attention";
import { field, formatLines, isCount, list, parseRange, type LineRange } from "./claims";
import type { MessageKey, Translate } from "./i18n";
import { revealInvisible } from "./invisible";

/** `sameArea`: only a teammate's reserved folder covers the file. */
export type GateLevel = "sameArea" | "sameFile" | "overlappingLines";

/**
 * `alwaysFile`, `alwaysFolder`, `neverFile`, `neverFolder` answer this edit and set a gate
 * rule for the project, which the backend applies to later asks without a card. A held shell
 * command takes `allowOnce`, `deny`, `alwaysCommand` and `neverCommand` (for its guard rule in
 * the project).
 */
export type GateAnswer =
  | "allowOnce"
  | "allowFile"
  | "deny"
  | "alwaysFile"
  | "alwaysFolder"
  | "neverFile"
  | "neverFolder"
  | "alwaysCommand"
  | "neverCommand";

export type RuleEffect = "allow" | "deny";
/** `command`: the rule's `path` is a command guard rule's id. */
export type RuleScope = "file" | "folder" | "command";

/** One edit a gate rule answered without asking (Rust: `RuleAnswer` in gate_rules.rs). */
export interface RuleAnswer {
  /** Increasing per app run. */
  id: number;
  /** Unix ms. */
  at: number;
  sessionId: number;
  /** The session's title when the rule answered. */
  session: string;
  projectName: string;
  /** The edited file, relative to the worktree; for a command the command, cut short. */
  path: string;
  ruleId: number;
  rulePath: string;
  scope: RuleScope;
  effect: RuleEffect;
}

/** A gate rule of one project (Rust: `GateRule` in gate_rules.rs). */
export interface GateRule {
  id: number;
  projectName: string;
  /** Relative to the worktree, `/` separators. */
  path: string;
  scope: RuleScope;
  effect: RuleEffect;
  /** Unix ms. */
  createdAt: number;
}

/** A guard rule a held command matched (Rust: `AskRule`). */
export interface AskRule {
  /** The rule's id in command-guard.toml, or one of Hangar's built-in ids. */
  id: string;
  /** As the backend has it: the file's text, English for Hangar's own rules. */
  description: string;
  /** Hangar's own wording: shown in the person's language (`ruleText`). */
  builtin: boolean;
}

/** A shell command the command guard holds (Rust: `CommandAsk`). */
export interface CommandAsk {
  /** At least one; each without a remembered answer. */
  rules: AskRule[];
  /** The program call that matched first, joined; may be empty. */
  call: string;
  /** The command as sent, cut; control and invisible characters are still in it. */
  text: string;
  /** Characters of the command not in `text`. */
  hidden: number;
  /** Whether "always allow" may be remembered (never for Hangar's own settings). */
  rememberable: boolean;
  /**
   * Whether "allow once" is offered: not for a command or path Hangar cannot show or check in
   * full (`hangar-too-long`), which nobody can allow knowingly; the backend refuses it too.
   */
  allowable: boolean;
}

/** The translation key of each rule Hangar ships, built-in and default. */
const RULE_KEYS: Readonly<Record<string, MessageKey>> = {
  "git-push-force": "guardRule.gitPushForce",
  "git-push-delete": "guardRule.gitPushDelete",
  "git-reset-hard": "guardRule.gitResetHard",
  "git-clean-force": "guardRule.gitCleanForce",
  "rm-outside-project": "guardRule.rmOutsideProject",
  "remove-item-outside-project": "guardRule.removeItemOutsideProject",
  "del-outside-project": "guardRule.delOutsideProject",
  "sql-drop": "guardRule.sqlDrop",
  dropdb: "guardRule.dropdb",
  "mysqladmin-drop": "guardRule.mysqladminDrop",
  "format-disk": "guardRule.formatDisk",
  "hangar-too-complex": "guardRule.tooComplex",
  "hangar-stdin-script": "guardRule.stdinScript",
  "hangar-too-long": "guardRule.tooLong",
  "hangar-config": "guardRule.hangarConfig",
  "hangar-secret-file": "guardRule.secretFile",
};

/** Whether `id` names one of the rules Hangar ships (its file defaults and its built-in rules). */
export function isShippedRule(id: string): boolean {
  return Object.hasOwn(RULE_KEYS, id);
}

/**
 * What a rule says, for the card: Hangar's own rules in the person's language, a rule the user
 * wrote (or whose shipped wording the user changed) verbatim with invisible characters shown.
 */
export function ruleText(rule: AskRule, t: Translate): string {
  const key = rule.builtin ? RULE_KEYS[rule.id] : undefined;
  return key === undefined ? revealInvisible(rule.description) : t(key);
}

/** A sub-agent whose request waits on a decision, as its hook named it (Rust: `SubAgentRef`). */
export interface GateAgent {
  /** The sub-agent's id, the same as in the sub-agent watch (`SubAgent.id`). */
  id: string;
  agentType: string | null;
}

/** One edit or shell command waiting for the person's answer (Rust: `PendingDecision`). */
export interface PendingDecision {
  /** Set when the agent gives up on a held call before Hangar would (Qwen Code, Cline). */
  answerWithinSecs?: number;
  /** Unique per app run. */
  id: number;
  /** The waiting session. */
  sessionId: number;
  /** "Edit", "Write", "MultiEdit", "NotebookEdit" or any other tool name; not shown. */
  tool: string;
  /** Relative to the session's worktree with `/` separators; shown via `revealInvisible`. */
  path: string;
  /** The user's own sessions changing the same file; empty when only teammates do. */
  otherSessions: number[];
  /** Teammates changing the file ("Anna (Claude Code)"), from a shared project's presence. */
  teammates: string[];
  /** Teammates' reservations whose folder covers the file ("Anna #3f9a2c1b…", "Fix login"). */
  reserved: { who: string; title: string }[];
  level: GateLevel;
  /** Lines the other sessions changed in that file; empty: whole file or unknown. */
  lines: LineRange[];
  /** Unix ms. */
  createdAt: number;
  /** Set for a held shell command; `path` is empty then and nobody else is named. */
  command: CommandAsk | null;
  /** Sub-agents whose requests wait on it; empty for the main agent or a CLI that names none. */
  agents: GateAgent[];
}

/** Answer of `gate_snapshot`, read after each payload-free `gate-changed`. */
export interface GateSnapshot {
  enabled: boolean;
  /** Oldest first (by id). */
  pending: PendingDecision[];
  /** Edits gate rules answered, newest first; older backends send none. */
  log: RuleAnswer[];
}

export const EMPTY_GATE: GateSnapshot = { enabled: false, pending: [], log: [] };

const EFFECTS: readonly RuleEffect[] = ["allow", "deny"];
const SCOPES: readonly RuleScope[] = ["file", "folder", "command"];

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function parseRuleAnswer(value: unknown): RuleAnswer | null {
  const id = field(value, "id");
  const at = field(value, "at");
  const sessionId = field(value, "sessionId");
  const ruleId = field(value, "ruleId");
  const session = field(value, "session");
  const projectName = field(value, "projectName");
  const path = text(field(value, "path"));
  const rulePath = text(field(value, "rulePath"));
  const scope = SCOPES.find((entry) => entry === field(value, "scope"));
  const effect = EFFECTS.find((entry) => entry === field(value, "effect"));
  if (!isCount(id) || !isCount(at) || !isCount(sessionId) || !isCount(ruleId)) return null;
  if (typeof session !== "string" || typeof projectName !== "string") return null;
  if (path === null || rulePath === null || scope === undefined || effect === undefined) {
    return null;
  }
  return { id, at, sessionId, session, projectName, path, ruleId, rulePath, scope, effect };
}

function parseRule(value: unknown): GateRule | null {
  const id = field(value, "id");
  const createdAt = field(value, "createdAt");
  const projectName = field(value, "projectName");
  const path = text(field(value, "path"));
  const scope = SCOPES.find((entry) => entry === field(value, "scope"));
  const effect = EFFECTS.find((entry) => entry === field(value, "effect"));
  if (!isCount(id) || !isCount(createdAt) || typeof projectName !== "string") return null;
  if (path === null || scope === undefined || effect === undefined) return null;
  return { id, projectName, path, scope, effect, createdAt };
}

/**
 * The answer of `gate_rules`, sorted by project, then path. Malformed entries are left out, so
 * one broken rule never hides the others from Settings, where they can be deleted.
 */
export function parseGateRules(value: unknown): GateRule[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(parseRule)
    .filter((rule): rule is GateRule => rule !== null)
    .sort(
      (a, b) =>
        a.projectName.localeCompare(b.projectName) || a.path.localeCompare(b.path) || a.id - b.id,
    );
}

/** The folder a "for this folder" answer covers; `null` for a file at the top of the project. */
export function ruleFolder(path: string): string | null {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : null;
}

/** How long the short note of a rule's answer stays on its session. */
export const RULE_NOTE_MS = 6000;

/**
 * Log entries newer than `lastSeen` (an entry id) and younger than `RULE_NOTE_MS` at `now`,
 * oldest first, for the short note. The age keeps a reloaded window from replaying old answers.
 */
export function freshRuleAnswers(
  lastSeen: number,
  log: readonly RuleAnswer[],
  now: number,
): RuleAnswer[] {
  return log
    .filter((entry) => entry.id > lastSeen && now - entry.at < RULE_NOTE_MS)
    .sort((a, b) => a.id - b.id);
}

/**
 * "src/auth/" for a folder rule, the path itself for a file rule, "command rule <id>" for a
 * command rule.
 */
export function rulePathLabel(path: string, scope: RuleScope, t: Translate): string {
  if (scope === "command") return t("gate.commandRuleName", { id: revealInvisible(path) });
  return scope === "folder" ? `${revealInvisible(path)}/` : revealInvisible(path);
}

/** The short note a rule's answer leaves on the session: "Rule allowed src/x.ts (src/)". */
export function ruleAnswerText(entry: RuleAnswer, t: Translate): string {
  return t(entry.effect === "allow" ? "gate.ruleAllowed" : "gate.ruleDenied", {
    path: revealInvisible(entry.path),
    rule: rulePathLabel(entry.rulePath, entry.scope, t),
  });
}

const LEVELS: readonly GateLevel[] = ["sameArea", "sameFile", "overlappingLines"];

function parseReserved(item: unknown): { who: string; title: string } | null {
  const who = field(item, "who");
  const title = field(item, "title");
  if (typeof who !== "string" || typeof title !== "string" || title === "") return null;
  return { who, title };
}

function parseAskRule(value: unknown): AskRule | null {
  const id = text(field(value, "id"));
  const description = field(value, "description");
  const builtin = field(value, "builtin");
  if (id === null || typeof description !== "string" || typeof builtin !== "boolean") return null;
  return { id, description, builtin };
}

function parseCommand(value: unknown): CommandAsk | null {
  const rules = list(field(value, "rules"), parseAskRule);
  const call = field(value, "call");
  const commandText = text(field(value, "text"));
  const hidden = field(value, "hidden");
  const rememberable = field(value, "rememberable");
  const allowable = field(value, "allowable");
  if (rules === null || rules.length === 0 || commandText === null) return null;
  if (typeof call !== "string" || !isCount(hidden) || typeof rememberable !== "boolean") {
    return null;
  }
  if (typeof allowable !== "boolean") return null;
  return { rules, call, text: commandText, hidden, rememberable, allowable };
}

/** Backend limits (gate.rs `sub_agent_ref`); the window checks them again. */
const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const AGENT_TYPE = /^[A-Za-z0-9_.:-]{1,128}$/;
/** A card holds at most this many requests (gate.rs `MAX_WAITERS`), so this many names. */
const MAX_GATE_AGENTS = 4;

function parseGateAgent(value: unknown): GateAgent | null {
  const id = field(value, "id");
  const agentType = field(value, "agentType");
  if (typeof id !== "string" || !AGENT_ID.test(id)) return null;
  return {
    id,
    agentType: typeof agentType === "string" && AGENT_TYPE.test(agentType) ? agentType : null,
  };
}

/**
 * The sub-agents a decision names. A missing or malformed list names nobody instead of failing
 * the decision: the names only place a figure in the crew column, the card must show either way.
 */
function parseGateAgents(value: unknown): GateAgent[] {
  if (!Array.isArray(value)) return [];
  const agents: GateAgent[] = [];
  // A list far longer than any card holds is not read in full.
  for (const item of value.slice(0, MAX_GATE_AGENTS * 4)) {
    const agent = parseGateAgent(item);
    if (agent !== null && !agents.some((known) => known.id === agent.id)) agents.push(agent);
    if (agents.length === MAX_GATE_AGENTS) break;
  }
  return agents;
}

function parseDecision(value: unknown): PendingDecision | null {
  const id = field(value, "id");
  const sessionId = field(value, "sessionId");
  const tool = field(value, "tool");
  const path = field(value, "path");
  const otherSessions = list(field(value, "otherSessions"), (item) =>
    isCount(item) ? item : null,
  );
  const teammatesValue = field(value, "teammates");
  const teammates =
    teammatesValue === undefined
      ? []
      : list(teammatesValue, (item) => (typeof item === "string" && item !== "" ? item : null));
  const reservedValue = field(value, "reserved");
  const reserved = reservedValue === undefined ? [] : list(reservedValue, parseReserved);
  const level = LEVELS.find((entry) => entry === field(value, "level"));
  const lines = list(field(value, "lines"), parseRange);
  const createdAt = field(value, "createdAt");
  const agents = parseGateAgents(field(value, "agents"));
  const commandValue = field(value, "command");
  const command =
    commandValue === undefined || commandValue === null ? null : parseCommand(commandValue);
  if (!isCount(id) || !isCount(sessionId) || typeof tool !== "string") return null;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt < 0) return null;
  // A held shell command names its rule and command, no file and nobody else.
  if (commandValue !== undefined && commandValue !== null) {
    if (command === null || level === undefined || lines === null) return null;
    return {
      id,
      sessionId,
      tool,
      path: "",
      otherSessions: [],
      teammates: [],
      reserved: [],
      level,
      lines: [],
      createdAt,
      command,
      agents,
    };
  }
  if (typeof path !== "string" || path === "" || level === undefined || lines === null) {
    return null;
  }
  // Someone else changes the file or reserved its folder: one of the user's sessions or a
  // teammate, at least one.
  if (otherSessions === null || teammates === null || reserved === null) return null;
  if (otherSessions.length === 0 && teammates.length === 0 && reserved.length === 0) return null;
  return {
    id,
    sessionId,
    tool,
    path,
    otherSessions,
    teammates,
    reserved,
    level,
    lines,
    createdAt,
    command: null,
    agents,
  };
}

/** Checks the backend's snapshot; `null` if anything is malformed or an id repeats. */
export function parseGateSnapshot(value: unknown): GateSnapshot | null {
  const enabled = field(value, "enabled");
  const pending = list(field(value, "pending"), parseDecision);
  if (typeof enabled !== "boolean" || pending === null) return null;
  const ids = new Set(pending.map((decision) => decision.id));
  if (ids.size !== pending.length) return null;
  // The log only informs: a malformed entry is dropped, never the decisions with it.
  const rawLog = field(value, "log");
  const log = (Array.isArray(rawLog) ? rawLog : [])
    .map(parseRuleAnswer)
    .filter((entry): entry is RuleAnswer => entry !== null)
    .sort((a, b) => b.id - a.id);
  // The backend sends them oldest first; sorting again costs nothing and keeps the queue honest.
  return { enabled, pending: [...pending].sort((a, b) => a.id - b.id), log };
}

/** Sessions with at least one pending decision. */
export function waitingSessions(snapshot: Pick<GateSnapshot, "enabled" | "pending">): Set<number> {
  return new Set(snapshot.pending.map((decision) => decision.sessionId));
}

/**
 * The decision shown on the card: the active session's oldest, else the oldest of a session shown
 * in a pane, else the oldest overall. `null` while nothing waits.
 */
export function decisionToShow(
  pending: readonly PendingDecision[],
  activeId: number | null,
  shown: ReadonlySet<number> = new Set(),
): PendingDecision | null {
  return (
    pending.find((decision) => decision.sessionId === activeId) ??
    pending.find((decision) => shown.has(decision.sessionId)) ??
    pending[0] ??
    null
  );
}

/**
 * Decisions not reported yet, oldest first. The caller adds their ids to `seen`, so each decision
 * plays the chime and sends a notification at most once.
 */
export function freshDecisions(
  seen: ReadonlySet<number>,
  snapshot: Pick<GateSnapshot, "enabled" | "pending">,
): PendingDecision[] {
  return snapshot.pending.filter((decision) => !seen.has(decision.id));
}

export interface DecisionText {
  /** "Claude Code wants to change src/x.ts" */
  title: string;
  /** "Also being changed by Codex · feature: lines 10 to 14" */
  detail: string;
}

/**
 * The card's two lines, also the desktop notification's title and body. Session labels come from
 * `nameOf` (the sidebar title, "Codex · feature" for a worktree session); the path shows invisible
 * characters as placeholders.
 */
export function decisionText(
  decision: PendingDecision,
  nameOf: (id: number) => string,
  t: Translate,
): DecisionText {
  if (decision.command !== null) {
    return {
      title: t("gate.commandTitle", { session: nameOf(decision.sessionId) }),
      detail: decision.command.rules.map((rule) => ruleText(rule, t)).join(" · "),
    };
  }
  const others = [...decision.otherSessions.map(nameOf), ...decision.teammates].join(", ");
  const tasks = decision.reserved
    .map((entry) =>
      t("gate.reservedTask", {
        title: revealInvisible(entry.title),
        person: revealInvisible(entry.who),
      }),
    )
    .join(", ");
  const lines =
    decision.level === "overlappingLines" && decision.lines.length > 0
      ? formatLines(decision.lines, t)
      : "";
  return {
    title: t("gate.title", {
      session: nameOf(decision.sessionId),
      path: revealInvisible(decision.path),
    }),
    detail: [
      others === ""
        ? ""
        : lines === ""
          ? t("gate.also", { others })
          : t("gate.alsoLines", { others, lines }),
      tasks === "" ? "" : t("gate.reserved", { tasks }),
    ]
      .filter((part) => part !== "")
      .join(" · "),
  };
}

export interface AttentionView {
  attention: ReadonlyMap<number, AttentionState>;
  reasons: ReadonlyMap<number, AttentionReason>;
}

/**
 * The tracker's attention with every session that waits for a decision on top: it shows as
 * waiting with the reason "gate", seen or not, until the decision is answered or gone. Without
 * waiting sessions the tracker's maps come back unchanged.
 */
export function withGate(view: AttentionView, waiting: ReadonlySet<number>): AttentionView {
  if (waiting.size === 0) return view;
  const attention = new Map(view.attention);
  const reasons = new Map(view.reasons);
  for (const id of waiting) {
    attention.set(id, "attention");
    reasons.set(id, "gate");
  }
  return { attention, reasons };
}

/**
 * Why a session's edits are not paused although its program could be: a calm line for the
 * session's tooltip, or `null` when there is nothing to say (gate active, not for this program,
 * gate off).
 */
export function gateHint(status: GateStatus | undefined, t: Translate): string | null {
  switch (status) {
    case "noEndpoint":
      return t("gate.noEndpoint");
    case "launcher":
      return t("gate.launcher");
    case "profileSettings":
      return t("gate.profileSettings");
    case "installPath":
      return t("gate.installPath");
    case "hookFiles":
      return t("gate.hookFiles");
    case "repoSettings":
      return t("gate.repoSettings");
    case "repoHooks":
      return t("gate.repoHooks");
    case "hooksDisabled":
      return t("gate.hooksDisabled");
    case "projectFile":
      return t("gate.projectFile");
    case "folderNotTrusted":
      return t("gate.folderNotTrusted");
    case "needsWorktree":
      return t("gate.needsWorktree");
    case "ownConfig":
      return t("gate.ownConfig");
    case "needsShell":
      return t("gate.needsShell");
    case "active":
    case "none":
    case undefined:
      return null;
  }
}

/** Upper bound for the wait in `ready`: a backend that never answers must not stop the restore. */
export const GATE_READY_TIMEOUT_MS = 3000;

export interface GateSetup {
  /** Tells the backend the setting; every call after the first just passes it on. */
  configure: (enabled: boolean) => Promise<void>;
  /**
   * Settles once the first `configure` settled (or after `GATE_READY_TIMEOUT_MS`). Restored
   * sessions wait for it: started earlier, a Claude Code session would miss the gate for its
   * whole run, because the backend only adds the hooks while the gate is on.
   */
  ready: Promise<void>;
}

export function gateSetup(
  send: (enabled: boolean) => Promise<unknown>,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
): GateSetup {
  let markReady: () => void = () => undefined;
  const configured = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const configure = async (enabled: boolean) => {
    try {
      await send(enabled);
    } finally {
      markReady();
    }
  };
  return { configure, ready: Promise.race([configured, wait(GATE_READY_TIMEOUT_MS)]) };
}
