// "What did the agent see?" (ADR 0047, backend: src-tauri/src/agent_seen.rs): the files, folders,
// commands and web pages a Claude Code conversation sent to its provider, with marks for secrets
// and for paths outside the project. Checks the backend's answer, groups and filters it for the
// dialog. Pure, so it is tested without React. The list holds no file contents and no secret
// values, only kinds of secret.

import type { MessageKey, Translate } from "./i18n";
import { secretKinds, secretLabels, type SecretKind } from "./secretScan";

export type SeenKind = "file" | "command" | "web";
export type SeenAccess = "read" | "search" | "list" | "edit" | "run" | "fetch" | "webSearch";

/** One line of the list (Rust `SeenItem`). */
export interface SeenItem {
  kind: SeenKind;
  access: SeenAccess;
  /** A path (relative to the project with `/`, else absolute), a masked command or address. */
  target: string;
  count: number;
  /** Unix seconds of the last call. */
  last: number | null;
  /** The path usually holds secrets. */
  secretFile: boolean;
  /** The path lies outside the project folder. */
  outside: boolean;
  /** Kinds of secret in the call or its result. */
  secrets: SecretKind[];
}

export interface SeenSummary {
  files: number;
  commands: number;
  pages: number;
  searches: number;
  warnings: number;
}

/** Rust `SeenReport`. */
export interface SeenReport {
  /** The conversation's transcript was found. */
  located: boolean;
  /** Entries may be missing. */
  partial: boolean;
  summary: SeenSummary;
  /** Marked entries first, then the newest. */
  items: SeenItem[];
}

const KINDS: readonly SeenKind[] = ["file", "command", "web"];
const ACCESSES: readonly SeenAccess[] = [
  "read",
  "search",
  "list",
  "edit",
  "run",
  "fetch",
  "webSearch",
];
/** More than the backend sends; a bound for a malformed answer. */
const MAX_ITEMS = 10_000;
const MAX_TARGET = 400;

function record(value: unknown): object | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function item(value: unknown): SeenItem | null {
  const raw = record(value);
  if (raw === null) return null;
  const kind = KINDS.find((candidate) => candidate === Reflect.get(raw, "kind"));
  const access = ACCESSES.find((candidate) => candidate === Reflect.get(raw, "access"));
  const target: unknown = Reflect.get(raw, "target");
  const times = count(Reflect.get(raw, "count"));
  if (kind === undefined || access === undefined || times === null) return null;
  if (typeof target !== "string" || target === "") return null;
  const last = count(Reflect.get(raw, "last"));
  return {
    kind,
    access,
    target: target.slice(0, MAX_TARGET),
    count: times,
    last,
    secretFile: Reflect.get(raw, "secretFile") === true,
    outside: Reflect.get(raw, "outside") === true,
    secrets: secretKinds(Reflect.get(raw, "secrets")),
  };
}

/** Checks the answer of `session_seen`; `null` if malformed. */
export function parseSeenReport(value: unknown): SeenReport | null {
  const raw = record(value);
  if (raw === null) return null;
  const list: unknown = Reflect.get(raw, "items");
  const summary = record(Reflect.get(raw, "summary"));
  if (!Array.isArray(list) || summary === null) return null;
  const number = (name: string) => count(Reflect.get(summary, name)) ?? 0;
  return {
    located: Reflect.get(raw, "located") === true,
    partial: Reflect.get(raw, "partial") === true,
    summary: {
      files: number("files"),
      commands: number("commands"),
      pages: number("pages"),
      searches: number("searches"),
      warnings: number("warnings"),
    },
    items: list
      .slice(0, MAX_ITEMS)
      .map(item)
      .filter((entry): entry is SeenItem => entry !== null),
  };
}

/** An entry carries a mark. */
export function warns(entry: SeenItem): boolean {
  return entry.secretFile || entry.outside || entry.secrets.length > 0;
}

/** The marks of an entry as texts of the window's language, in a fixed order. */
export function warningTexts(entry: SeenItem, t: Translate): string[] {
  return [
    ...(entry.secrets.length > 0
      ? [t("seen.flagSecret", { kinds: secretLabels(entry.secrets, t) })]
      : []),
    ...(entry.secretFile ? [t("seen.flagSecretFile")] : []),
    ...(entry.outside ? [t("seen.flagOutside")] : []),
  ];
}

const ACCESS_LABELS: Record<SeenAccess, MessageKey> = {
  read: "seen.access.read",
  search: "seen.access.search",
  list: "seen.access.list",
  edit: "seen.access.edit",
  run: "seen.access.run",
  fetch: "seen.access.fetch",
  webSearch: "seen.access.webSearch",
};

export function accessLabel(access: SeenAccess, t: Translate): string {
  return t(ACCESS_LABELS[access]);
}

/** "Files: 42 · Commands: 3 · Warnings: 1", only the parts that are not zero; empty for none. */
export function summaryText(summary: SeenSummary, t: Translate): string {
  const parts: [number, MessageKey][] = [
    [summary.files, "seen.files"],
    [summary.commands, "seen.commands"],
    [summary.pages, "seen.pages"],
    [summary.searches, "seen.searches"],
    [summary.warnings, "seen.warnings"],
  ];
  return parts
    .filter(([number]) => number > 0)
    .map(([number, key]) => t(key, { count: String(number) }))
    .join(" · ");
}

/** The entries that contain `query` (case ignored); all of them for a blank query. */
export function filterSeen(items: readonly SeenItem[], query: string): SeenItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...items];
  return items.filter((entry) => entry.target.toLowerCase().includes(needle));
}

export interface SeenGroups {
  /** Marked entries of every kind. */
  warnings: SeenItem[];
  files: SeenItem[];
  commands: SeenItem[];
  web: SeenItem[];
}

/**
 * Warnings first; the groups hold what is not marked, so no line shows twice. Each group keeps
 * the backend's order (newest first).
 */
export function groupSeen(items: readonly SeenItem[]): SeenGroups {
  const marked = items.filter(warns);
  const rest = items.filter((entry) => !warns(entry));
  return {
    warnings: marked,
    files: rest.filter((entry) => entry.kind === "file"),
    commands: rest.filter((entry) => entry.kind === "command"),
    web: rest.filter((entry) => entry.kind === "web"),
  };
}

/**
 * Whether the viewer can show the entry: a file below the project that was read or changed. A
 * path the backend cut ("\u2026") or masked ("[redacted]") is no longer the real path.
 */
export function openable(entry: SeenItem): boolean {
  return (
    entry.kind === "file" &&
    !entry.outside &&
    (entry.access === "read" || entry.access === "edit") &&
    !entry.target.endsWith("\u2026") &&
    !entry.target.includes("[redacted]")
  );
}
