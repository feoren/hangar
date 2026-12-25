// Snippets: short stored texts that go into the active session as if pasted (bracketed paste,
// no Enter). Stored with the settings; the defaults come in the UI language of the first start.

import type { Language } from "./i18n";
import { EVERY_LANGUAGE } from "./i18n/everyLanguage";

export interface Snippet {
  /** Stable within the list, for React keys and reordering. */
  id: string;
  /** The user's own name; missing or blank: the first line of the text names it. */
  name?: string;
  text: string;
  /** Stays at the top of the picker and the terminal's menu. */
  pinned?: boolean;
}

/** Protects storage and the menus against a broken or hand-edited value. */
export const SNIPPET_LIMIT = 50;
export const SNIPPET_MAX_LENGTH = 8000;
export const SNIPPET_NAME_MAX = 60;
/** Label length in menus and the launcher. */
const LABEL_LENGTH = 60;

const DEFAULT_KEYS = [
  "snippets.defaultReview",
  "snippets.defaultTests",
  "snippets.defaultExplain",
] as const;

export function defaultSnippets(language: Language): Snippet[] {
  return DEFAULT_KEYS.map((key, index) => ({
    id: `default-${String(index + 1)}`,
    text: EVERY_LANGUAGE[language][key],
  }));
}

const ID = /^[a-z0-9-]{1,40}$/;

/**
 * Reads the stored list. `undefined` (never stored) gives the defaults; an empty list stays empty,
 * because the user deleted them. Invalid entries are dropped, missing or duplicate IDs replaced.
 */
export function parseSnippets(value: unknown, language: Language): Snippet[] {
  if (value === undefined) return defaultSnippets(language);
  if (!Array.isArray(value)) return defaultSnippets(language);
  const result: Snippet[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    if (result.length >= SNIPPET_LIMIT) break;
    if (typeof entry !== "object" || entry === null) continue;
    const text: unknown = Reflect.get(entry, "text");
    const id: unknown = Reflect.get(entry, "id");
    if (typeof text !== "string" || text.trim() === "") continue;
    let key = typeof id === "string" && ID.test(id) && !ids.has(id) ? id : "";
    for (let number = result.length + 1; key === ""; number += 1) {
      const candidate = `snippet-${String(number)}`;
      if (!ids.has(candidate)) key = candidate;
    }
    ids.add(key);
    const name = cleanName(Reflect.get(entry, "name"));
    result.push({
      id: key,
      ...(name === "" ? {} : { name }),
      text: cutUnits(text, SNIPPET_MAX_LENGTH),
      ...(Reflect.get(entry, "pinned") === true ? { pinned: true } : {}),
    });
  }
  return result;
}

/** A stored name on one line, without control characters; `""` for none. */
export function cleanName(value: unknown): string {
  if (typeof value !== "string") return "";
  const line = value.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return cutUnits(line, SNIPPET_NAME_MAX).trim();
}

/**
 * At most `limit` UTF-16 units, never ending on half a surrogate pair: the backend store reads the
 * value as UTF-8 and refuses a lone surrogate, which would fail the whole save.
 */
export function cutUnits(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const end = /[\uD800-\uDBFF]/u.test(text.charAt(limit - 1)) ? limit - 1 : limit;
  return text.slice(0, end);
}

/** New, unused ID for a snippet added in Settings. */
export function newSnippetId(existing: readonly Snippet[]): string {
  const ids = new Set(existing.map((snippet) => snippet.id));
  for (let number = existing.length + 1; ; number += 1) {
    const candidate = `snippet-${String(number)}`;
    if (!ids.has(candidate)) return candidate;
  }
}

/**
 * The name of the snippet in the picker, menus and the launcher: its own, otherwise its first
 * non-empty line, shortened.
 */
export function snippetLabel(snippet: Pick<Snippet, "text" | "name">): string {
  const name = cleanName(snippet.name);
  if (name !== "") return name;
  const line =
    snippet.text
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  const chars = Array.from(line);
  return chars.length > LABEL_LENGTH ? `${chars.slice(0, LABEL_LENGTH - 1).join("")}…` : line;
}

/** Snippets that can be inserted (not empty). */
export function usableSnippets(snippets: readonly Snippet[]): Snippet[] {
  return snippets.filter((snippet) => snippet.text.trim() !== "");
}

/** Moves a snippet one place up (-1) or down (1); unchanged at the edges. */
export function moveSnippet(snippets: readonly Snippet[], id: string, step: 1 | -1): Snippet[] {
  const index = snippets.findIndex((snippet) => snippet.id === id);
  const target = index + step;
  if (index < 0 || target < 0 || target >= snippets.length) return [...snippets];
  const next = [...snippets];
  const [moved] = next.splice(index, 1);
  if (moved) next.splice(target, 0, moved);
  return next;
}

/** Indentation counted for removal: spaces and tabs at the start of a line. */
const LEADING_BLANKS = /^[ \t]*/;

/**
 * Selected text as snippet text ("Save as snippet"). xterm already joins soft-wrapped rows; what
 * remains are terminal artifacts: CRLF, blanks padding each row, empty rows around the selection
 * and the indentation of the output it came from (agents indent their answers). Inner blank lines
 * and relative indentation stay. Cut to the stored length.
 */
export function snippetTextFromSelection(selection: string): string {
  const lines = selection
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/u, ""));
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start] === "") start += 1;
  while (end > start && lines[end - 1] === "") end -= 1;
  const kept = lines.slice(start, end);
  const indents = kept
    .filter((line) => line !== "")
    .map((line) => LEADING_BLANKS.exec(line)?.[0].length ?? 0);
  const indent = indents.length > 0 ? Math.min(...indents) : 0;
  const text = kept.map((line) => line.slice(indent)).join("\n");
  if (text.length <= SNIPPET_MAX_LENGTH) return text;
  const cut = text.slice(0, SNIPPET_MAX_LENGTH);
  // Never end on half a surrogate pair.
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * The stored snippet with the same text, if any. Both sides are compared after the same cleanup,
 * so blanks at line ends or around the text do not make a duplicate look new.
 */
export function snippetWithText(snippets: readonly Snippet[], text: string): Snippet | undefined {
  const wanted = snippetTextFromSelection(text);
  if (wanted === "") return undefined;
  return snippets.find((snippet) => snippetTextFromSelection(snippet.text) === wanted);
}
