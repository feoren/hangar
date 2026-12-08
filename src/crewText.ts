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
 * What the sub-agent says in `state`; `agent` supplies the newest tool call, or for a finished
 * one its result sentence.
 */
export function bubbleText(agent: SubAgent, state: CrewState, t: Translate): string {
  if (state === "done") return resultSentence(agent.excerpt) ?? t("subAgents.done");
  if (state === "waiting") return t("crew.say.waiting");
  if (state === "quiet") return t("crew.say.quiet");
  if (agent.tool === null) return t("subAgents.starting");
  const kind = KINDS.get(agent.tool);
  if (kind !== undefined) {
    const target = agent.target === null ? "" : shortTarget(kind, agent.target);
    return target === "" ? t(WITHOUT_TARGET[kind]) : t(WITH_TARGET[kind], { target });
  }
  return t("crew.say.other", { tool: shortTool(agent.tool) });
}
