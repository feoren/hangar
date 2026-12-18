// What a crew member says: a short sentence from the newest tool call and its target, or for a
// finished one the first sentence of its last text, its result (docs/wiki/pages/syntheses/
// crew-column.md). Pure and bounded; the backend already redacted target and text, here they are
// only made short. Nothing is stored.

import type { MessageKey, Translate } from "./i18n";
import type { CrewState } from "./crew";
import type { SubAgent } from "./subAgents";

/** Longest command, pattern or URL in a bubble. */
export const MAX_TARGET = 28;
/** Longest tool name in a bubble. */
export const MAX_TOOL = 24;
/** Longest result sentence. */
export const MAX_RESULT = 110;

type Kind = "read" | "write" | "edit" | "run" | "search" | "fetch" | "webSearch" | "delegate";

const KINDS: ReadonlyMap<string, Kind> = new Map([
  ["Read", "read"],
  ["NotebookRead", "read"],
  ["Write", "write"],
  ["Edit", "edit"],
  ["MultiEdit", "edit"],
  ["NotebookEdit", "edit"],
  ["Bash", "run"],
  ["PowerShell", "run"],
  ["Grep", "search"],
  ["Glob", "search"],
  ["WebFetch", "fetch"],
  ["WebSearch", "webSearch"],
  ["Task", "delegate"],
  ["Agent", "delegate"],
]);

const WITH_TARGET: Record<Kind, MessageKey> = {
  read: "subAgents.act.read",
  write: "subAgents.act.write",
  edit: "subAgents.act.edit",
  run: "subAgents.act.run",
  search: "subAgents.act.search",
  fetch: "subAgents.act.fetch",
  webSearch: "subAgents.act.webSearch",
  delegate: "subAgents.act.delegate",
};

const WITHOUT_TARGET: Record<Kind, MessageKey> = {
  read: "crew.say.read",
  write: "crew.say.write",
  edit: "crew.say.edit",
  run: "crew.say.run",
  search: "crew.say.search",
  fetch: "crew.say.fetch",
  webSearch: "crew.say.webSearch",
  delegate: "crew.say.delegate",
};

/** Whether the tool reads, writes or edits one file, whose path is then its target. */
export function isFileTool(tool: string): boolean {
  const kind = KINDS.get(tool);
  return kind === "read" || kind === "write" || kind === "edit";
}

/** `text` cut to `max` characters with an ellipsis. */
export function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max
    ? text
    : `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

/** The file name of a path with either separator; other targets are returned unchanged. */
export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return cut < 0 ? trimmed : trimmed.slice(cut + 1);
}

/** The target as the bubble shows it: a file name for file tools, else the first line, cut. */
export function shortTarget(kind: Kind, target: string): string {
  const firstLine = target.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const text =
    kind === "read" || kind === "write" || kind === "edit" ? baseName(firstLine) : firstLine;
  return clip(text.replace(/\s+/g, " "), MAX_TARGET);
}

/** A tool name for the bubble: MCP names (`mcp__server__tool`) to their last part, cut. */
export function shortTool(tool: string): string {
  const last =
    tool
      .split("__")
      .filter((part) => part !== "")
      .at(-1) ?? tool;
  return clip(last, MAX_TOOL);
}

/**
 * Whether the bubble shows typing dots instead of words: a working figure whose shown text is
 * still the start (no tool yet). Read from the shown text, not the agent, so the dots and a held
 * back text (BubbleThrottle) never disagree.
 */
export function bubbleTyping(state: CrewState, shown: string, t: Translate): boolean {
  return state === "working" && shown === t("subAgents.starting");
}

/**
 * The first sentence of a finished sub-agent's last text, its result, without Markdown marks and
 * cut to `MAX_RESULT`; `null` without a text (excerpts switched off, or none written).
 */
export function resultSentence(excerpt: string | null): string | null {
  if (excerpt === null) return null;
  const lines = excerpt
    .split(/\r?\n/)
    .map((part) => ({
      // A heading such as "## Summary" names the result but is not it; it serves only when
      // nothing else is written.
      heading: /^\s*#{1,6}\s/.test(part),
      text: part
        .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, "")
        // Emphasis marks go, an underscore inside a name such as `sub_agents.rs` stays.
        .replace(/[*`]+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
        .trim(),
    }))
    .filter((part) => part.text !== "");
  const line = (lines.find((part) => !part.heading) ?? lines[0])?.text ?? "";
  if (line === "") return null;
  // Latin marks end a sentence before a space; CJK ones end it where they stand.
  const end = /[.!?](?=\s|$)|[\u3002\uff01\uff1f]/u.exec(line);
  const sentence = end === null ? line : line.slice(0, end.index + 1);
  return clip(sentence.replace(/\s+/g, " "), MAX_RESULT);
}

/**
 * What a shell command is for, read from the programs it calls. The crew says this in words
 * instead of the raw command ("Running the tests", not "cargo test --manifest-path …"): a person
 * glancing at the column wants the purpose, the log keeps the command.
 */
type SimplePurpose =
  "test" | "build" | "check" | "install" | "gitLook" | "git" | "list" | "fetch" | "search";

export type CommandPurpose =
  | { kind: SimplePurpose }
  | { kind: "read" | "edit"; file: string | null }
  | { kind: "program"; program: string };

/** Higher wins when one line chains several programs: `cd x && cargo test | tail` runs tests. */
const PURPOSE_RANK: Record<CommandPurpose["kind"], number> = {
  test: 9,
  build: 8,
  check: 7,
  install: 6,
  edit: 5,
  gitLook: 4,
  git: 4,
  fetch: 3,
  search: 2,
  read: 1,
  list: 1,
  program: 0,
};

const READERS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "type",
  "get-content",
  "gc",
  "bat",
]);
const SEARCHERS = new Set(["grep", "rg", "ag", "ack", "findstr", "select-string", "sls"]);
const LISTERS = new Set(["ls", "dir", "find", "fd", "tree", "get-childitem", "gci", "wc", "du"]);
const FETCHERS = new Set(["curl", "wget", "invoke-webrequest", "iwr", "invoke-restmethod", "irm"]);
const CHECKERS = new Set(["eslint", "prettier", "tsc", "ruff", "mypy", "black", "flake8"]);
const TESTERS = new Set(["vitest", "jest", "pytest", "mocha", "unittest", "nextest"]);
const GIT_LOOKS = new Set(["status", "diff", "log", "show", "blame"]);
/** Words before the program that say nothing about the purpose. */
const PREFIXES = new Set(["sudo", "env", "time", "npx", "exec", "call", "&", "nohup", "command"]);
/** Programs that only move around or set something up. */
const SETUP = new Set(["cd", "pushd", "popd", "set", "export", "echo", "true", "set-location"]);

/** The program's plain name: no folder, no `.exe`, lower case. */
function programName(word: string): string {
  return baseName(word)
    .replace(/\.(exe|cmd|bat|ps1)$/i, "")
    .toLowerCase();
}

/** The last word that looks like a file (it has an extension), without quotes. */
function fileArgument(words: readonly string[]): string | null {
  for (let i = words.length - 1; i > 0; i -= 1) {
    const word = (words[i] ?? "").replace(/^["']|["']$/g, "");
    if (!word.startsWith("-") && /\.[A-Za-z0-9]{1,8}$/.test(word)) return word;
  }
  return null;
}

/** The purpose of one simple command (no `&&`, `|` or `;` in it); `null` for setup only. */
function segmentPurpose(segment: string): CommandPurpose | null {
  const words = segment
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");
  // Leading `NAME=value` and prefixes such as `npx` or `sudo` say nothing.
  while (words.length > 0) {
    const first = words[0] ?? "";
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first) || PREFIXES.has(first.toLowerCase())) words.shift();
    else break;
  }
  const first = words[0];
  if (first === undefined) return null;
  const program = programName(first);
  if (program === "" || SETUP.has(program)) return null;
  // Tools that read, search or list say so by their name alone; their arguments are data
  // (`grep test` searches, it runs no tests).
  if (SEARCHERS.has(program)) return { kind: "search" };
  if (FETCHERS.has(program)) return { kind: "fetch" };
  if (program === "sed")
    // `sed -i` changes the file in place; without it sed prints lines, like reading.
    return {
      kind: words.some((word) => word.startsWith("-i")) ? "edit" : "read",
      file: fileArgument(words),
    };
  if (READERS.has(program)) return { kind: "read", file: fileArgument(words) };
  if (LISTERS.has(program)) return { kind: "list" };
  if (program === "git") {
    const sub = (words[1] ?? "").toLowerCase();
    if (sub === "grep") return { kind: "search" };
    return { kind: GIT_LOOKS.has(sub) ? "gitLook" : "git" };
  }
  // Runners (cargo, pnpm, npm run, go, py -m …) name their job in the first few words.
  const head = words.slice(0, 5).map((word) => word.toLowerCase());
  if (TESTERS.has(program) || head.some((word) => word === "test" || TESTERS.has(word)))
    return { kind: "test" };
  if (program === "make" || program === "msbuild" || head.includes("build"))
    return { kind: "build" };
  if (
    CHECKERS.has(program) ||
    head.some((word) => ["lint", "clippy", "fmt", "format", "check", "typecheck"].includes(word))
  )
    return { kind: "check" };
  if (head.includes("install") || head[1] === "add") return { kind: "install" };
  return { kind: "program", program };
}

/**
 * What the first line of a shell command is for: the most telling of its chained programs; `null`
 * when it only moves around (`cd x`).
 */
export function commandPurpose(command: string): CommandPurpose | null {
  const line = command.split(/\r?\n/, 1)[0] ?? "";
  let best: CommandPurpose | null = null;
  for (const segment of line.split(/&&|\|\||[|;]/)) {
    const purpose = segmentPurpose(segment);
    if (purpose !== null && (best === null || PURPOSE_RANK[purpose.kind] > PURPOSE_RANK[best.kind]))
      best = purpose;
  }
  return best;
}

const PURPOSE_TEXTS: Record<SimplePurpose, MessageKey> = {
  test: "crew.run.test",
  build: "crew.run.build",
  check: "crew.run.check",
  install: "crew.run.install",
  gitLook: "crew.run.gitLook",
  git: "crew.run.git",
  list: "crew.run.list",
  fetch: "crew.say.fetch",
  search: "crew.say.search",
};

/** A shell command in words: its purpose, a file it reads or changes, else the program's name. */
function commandText(command: string, t: Translate): string {
  const purpose = commandPurpose(command);
  if (purpose === null) return t("crew.say.run");
  switch (purpose.kind) {
    case "read":
    case "edit": {
      const verb = purpose.kind === "read" ? "read" : "edit";
      return purpose.file === null
        ? t(WITHOUT_TARGET[verb])
        : t(WITH_TARGET[verb], { target: shortTarget(verb, purpose.file) });
    }
    case "program":
      return t("subAgents.act.run", { target: clip(purpose.program, MAX_TOOL) });
    default:
      return t(PURPOSE_TEXTS[purpose.kind]);
  }
}

/**
 * What the sub-agent says in `state`; `agent` supplies the newest tool call, or for a finished
 * one its result sentence.
 */
export function bubbleText(agent: SubAgent, state: CrewState, t: Translate): string {
  if (state === "done") return resultSentence(agent.excerpt) ?? t("subAgents.done");
  if (state === "waiting") return t("crew.say.waiting");
  if (state === "quiet") return t("crew.say.quiet");
  if (agent.tool === null) return t("subAgents.starting");
  const kind = KINDS.get(agent.tool);
  if (kind === "run" && agent.target !== null) return commandText(agent.target, t);
  if (kind !== undefined) {
    const target = agent.target === null ? "" : shortTarget(kind, agent.target);
    return target === "" ? t(WITHOUT_TARGET[kind]) : t(WITH_TARGET[kind], { target });
  }
  return t("crew.say.other", { tool: shortTool(agent.tool) });
}
