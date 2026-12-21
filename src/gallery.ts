// The community gallery in the window (ADR 0049): checks the backend's answers (Rust:
// gallery.rs, serde camelCase) and builds the texts of the gallery dialogs. The backend owns every
// request, the sign-in and all files; the window shows entries, never takes or sends anything by
// itself and never sees a token or an address.

import { field, isCount, list } from "./claims";
import type { MessageKey, Translate } from "./i18n";

export type GalleryKind = "profile" | "subagent" | "skill";
export const GALLERY_KINDS: readonly GalleryKind[] = ["profile", "subagent", "skill"];

/** The fixed tag list of version 1; shown by their own names, which are the website's. */
export const GALLERY_TAGS: readonly string[] = [
  "git",
  "review",
  "testing",
  "docs",
  "refactoring",
  "security",
  "frontend",
  "backend",
  "devops",
  "data",
  "writing",
  "planning",
  "local-llm",
  "productivity",
  "fun",
];

export const MAX_TAGS = 5;
export const MAX_NAME = 60;
export const MAX_SUMMARY = 200;
export const MAX_DESCRIPTION = 4000;
export const MAX_REPORT = 500;

export interface GallerySummary {
  id: string;
  kind: GalleryKind;
  name: string;
  summary: string;
  tags: string[];
  authorName: string;
  language: string;
  version: number;
  downloads: number;
  license: string;
  createdAt: string;
  updatedAt: string;
}

/** What taking an entry means, read by the backend from the content (Rust: `Review`). */
export type GalleryReview =
  | {
      kind: "profile";
      id: string;
      command: string;
      args: string[];
      secretEnv: string[];
      /** The other lists of arguments the profile starts with (resume, session id). */
      resumeArgs: string[];
      sessionIdArgs: string[];
      resumeIdArgs: string[];
      /** What makes it run more than the named program (shell, interpreter, starter, switch). */
      danger: string[];
      risky: boolean;
    }
  | {
      kind: "subagent" | "skill";
      name: string;
      /** `null`: not limited (an agent: all tools; a skill: none approved in advance). */
      tools: string[] | null;
      /** Fields known to run something or to give more than a prompt. */
      power: string[];
      /** Fields Hangar does not know. */
      unknown: string[];
      danger: string[];
      risky: boolean;
    };

export interface GalleryDetail extends GallerySummary {
  description: string;
  content: string;
  sha256: string;
  review: GalleryReview;
}

export interface GalleryPage {
  entries: GallerySummary[];
  nextPage: number | null;
}

export type GalleryStatus = "pending" | "approved" | "rejected";

export interface GalleryUpdate {
  status: GalleryStatus;
  reason: string | null;
  submittedAt: string;
}

export interface GalleryMine extends GallerySummary {
  status: GalleryStatus;
  reason: string | null;
  update: GalleryUpdate | null;
}

export interface GalleryInstalled {
  id: string;
  kind: GalleryKind;
  version: number;
  name: string;
}

/** The own text as it would be sent (Rust: `Draft`). */
export interface GalleryDraft {
  kind: GalleryKind;
  content: string;
  sha256: string;
  suggestedName: string;
  suggestedSummary: string;
  homeReplaced: boolean;
  removed: string[];
  /** Hints to read before sending (an absolute path, a private address). */
  notes: string[];
  review: GalleryReview;
}

export interface GallerySubmitted {
  id: string;
  status: GalleryStatus;
}

export interface GalleryQuery {
  kind: GalleryKind | null;
  q: string;
  tag: string;
  newest: boolean;
  page: number;
}

/** What the person typed about an entry to share (Rust: `Meta`). */
export interface GalleryMeta {
  name: string;
  summary: string;
  description: string;
  tags: string[];
  language: string;
  replaces: string | null;
}

export type Availability = "available" | "unavailable" | "unknown";

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function texts(value: unknown): string[] | null {
  return list(value, text);
}

function kindOf(value: unknown): GalleryKind | null {
  return GALLERY_KINDS.find((kind) => kind === value) ?? null;
}

function statusOf(value: unknown): GalleryStatus | null {
  return value === "pending" || value === "approved" || value === "rejected" ? value : null;
}

export function parseAvailability(value: unknown): Availability {
  return value === "available" || value === "unavailable" ? value : "unknown";
}

export function parseSummary(value: unknown): GallerySummary | null {
  const id = text(field(value, "id"));
  const kind = kindOf(field(value, "kind"));
  const name = text(field(value, "name"));
  const summary = text(field(value, "summary"));
  const tags = texts(field(value, "tags"));
  const authorName = text(field(value, "authorName"));
  const language = text(field(value, "language"));
  const license = text(field(value, "license"));
  const createdAt = text(field(value, "createdAt"));
  const updatedAt = text(field(value, "updatedAt"));
  const version = field(value, "version");
  const downloads = field(value, "downloads");
  if (id === null || kind === null || name === null || summary === null || tags === null) {
    return null;
  }
  if (authorName === null || language === null || license === null) return null;
  if (createdAt === null || updatedAt === null) return null;
  if (!isCount(version) || !isCount(downloads)) return null;
  return {
    id,
    kind,
    name,
    summary,
    tags,
    authorName,
    language,
    version,
    downloads,
    license,
    createdAt,
    updatedAt,
  };
}

export function parseReview(value: unknown): GalleryReview | null {
  const kind = field(value, "kind");
  const risky = field(value, "risky");
  if (typeof risky !== "boolean") return null;
  if (kind === "profile") {
    const id = text(field(value, "id"));
    const command = text(field(value, "command"));
    const args = texts(field(value, "args"));
    const secretEnv = texts(field(value, "secretEnv"));
    const resumeArgs = texts(field(value, "resumeArgs"));
    const sessionIdArgs = texts(field(value, "sessionIdArgs"));
    const resumeIdArgs = texts(field(value, "resumeIdArgs"));
    const danger = texts(field(value, "danger"));
    if (id === null || command === null || args === null || secretEnv === null) return null;
    if (resumeArgs === null || sessionIdArgs === null || resumeIdArgs === null) return null;
    if (danger === null) return null;
    return {
      kind,
      id,
      command,
      args,
      secretEnv,
      resumeArgs,
      sessionIdArgs,
      resumeIdArgs,
      danger,
      risky,
    };
  }
  if (kind === "subagent" || kind === "skill") {
    const name = text(field(value, "name"));
    const rawTools = field(value, "tools");
    const tools = rawTools === null ? null : texts(rawTools);
    const power = texts(field(value, "power"));
    const unknown = texts(field(value, "unknown"));
    const danger = texts(field(value, "danger"));
    if (name === null || power === null || unknown === null || danger === null) return null;
    if (rawTools !== null && tools === null) return null;
    return { kind, name, tools, power, unknown, danger, risky };
  }
  return null;
}

export function parseDetail(value: unknown): GalleryDetail | null {
  const summary = parseSummary(value);
  const description = text(field(value, "description"));
  const content = text(field(value, "content"));
  const sha256 = text(field(value, "sha256"));
  const review = parseReview(field(value, "review"));
  if (summary === null || description === null || content === null) return null;
  if (sha256 === null || review === null) return null;
  return { ...summary, description, content, sha256, review };
}

export function parsePage(value: unknown): GalleryPage | null {
  const entries = list(field(value, "entries"), parseSummary);
  const next = field(value, "nextPage");
  if (entries === null || (next !== null && !isCount(next))) return null;
  return { entries, nextPage: next };
}

function parseUpdate(value: unknown): GalleryUpdate | null {
  const status = statusOf(field(value, "status"));
  const reason = field(value, "reason");
  const submittedAt = text(field(value, "submittedAt"));
  if (status === null || submittedAt === null) return null;
  if (reason !== null && typeof reason !== "string") return null;
  return { status, reason, submittedAt };
}

function parseOne(value: unknown): GalleryMine | null {
  const summary = parseSummary(value);
  const status = statusOf(field(value, "status"));
  const reason = field(value, "reason");
  const rawUpdate = field(value, "update");
  const update = rawUpdate === null ? null : parseUpdate(rawUpdate);
  if (summary === null || status === null) return null;
  if (reason !== null && typeof reason !== "string") return null;
  if (rawUpdate !== null && update === null) return null;
  return { ...summary, status, reason, update };
}

export function parseMine(value: unknown): GalleryMine[] | null {
  return list(value, parseOne);
}

export function parseInstalledOne(value: unknown): GalleryInstalled | null {
  const id = text(field(value, "id"));
  const kind = kindOf(field(value, "kind"));
  const name = text(field(value, "name"));
  const version = field(value, "version");
  if (id === null || kind === null || name === null || !isCount(version)) return null;
  return { id, kind, version, name };
}

export function parseInstalled(value: unknown): GalleryInstalled[] | null {
  return list(value, parseInstalledOne);
}

export function parseDraft(value: unknown): GalleryDraft | null {
  const kind = kindOf(field(value, "kind"));
  const content = text(field(value, "content"));
  const sha256 = text(field(value, "sha256"));
  const suggestedName = text(field(value, "suggestedName"));
  const suggestedSummary = text(field(value, "suggestedSummary"));
  const homeReplaced = field(value, "homeReplaced");
  const removed = texts(field(value, "removed"));
  const notes = texts(field(value, "notes"));
  const review = parseReview(field(value, "review"));
  if (kind === null || content === null || sha256 === null || suggestedName === null) return null;
  if (suggestedSummary === null || typeof homeReplaced !== "boolean") return null;
  if (removed === null || notes === null || review === null) return null;
  return {
    kind,
    content,
    sha256,
    suggestedName,
    suggestedSummary,
    homeReplaced,
    removed,
    notes,
    review,
  };
}

export function parseSubmitted(value: unknown): GallerySubmitted | null {
  const id = text(field(value, "id"));
  const status = statusOf(field(value, "status"));
  return id === null || status === null ? null : { id, status };
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export type GalleryErrorKind =
  | "unavailable"
  | "notSignedIn"
  | "sessionEnded"
  | "network"
  | "server"
  | "badResponse"
  | "invalidRequest"
  | "tooLarge"
  | "secretFound"
  | "homePath"
  | "invalidContent"
  | "entryNotFound"
  | "rateLimited"
  | "content"
  | "digestMismatch"
  | "exists"
  | "changed"
  | "confirm"
  | "notFound"
  | "io"
  | "recordDamaged"
  | "recordFull"
  | "wrongWindow"
  | "unknown";

const ERROR_KINDS: readonly GalleryErrorKind[] = [
  "unavailable",
  "notSignedIn",
  "sessionEnded",
  "network",
  "server",
  "badResponse",
  "invalidRequest",
  "tooLarge",
  "secretFound",
  "homePath",
  "invalidContent",
  "entryNotFound",
  "rateLimited",
  "content",
  "digestMismatch",
  "exists",
  "changed",
  "confirm",
  "notFound",
  "io",
  "recordDamaged",
  "recordFull",
  "wrongWindow",
];

/** A rejected gallery command (Rust: `GalleryError` as a flat object). */
export interface GalleryProblem {
  kind: GalleryErrorKind;
  detail: string | null;
  field: string | null;
  kinds: string[];
  problems: string[];
  retryAfter: number | null;
  problem: string | null;
}

export function parseProblem(value: unknown): GalleryProblem {
  const kind = ERROR_KINDS.find((entry) => entry === field(value, "kind")) ?? "unknown";
  const detail = text(field(value, "detail"));
  const name = text(field(value, "field"));
  const retry = field(value, "retryAfter");
  return {
    kind,
    detail,
    field: name,
    kinds: texts(field(value, "kinds")) ?? [],
    problems: texts(field(value, "problems")) ?? [],
    retryAfter: isCount(retry) ? retry : null,
    problem: text(field(value, "problem")),
  };
}

const SECRET_KEYS: Readonly<Record<string, MessageKey>> = {
  privateKey: "secret.privateKey",
  awsAccessKey: "secret.awsAccessKey",
  githubToken: "secret.githubToken",
  anthropicKey: "secret.anthropicKey",
  openaiKey: "secret.openaiKey",
  slackToken: "secret.slackToken",
  stripeKey: "secret.stripeKey",
};

const PROBLEM_KEYS: Readonly<Record<string, MessageKey>> = {
  shape: "gallery.problemShape",
  encoding: "gallery.problemEncoding",
};

function listed(
  names: readonly string[],
  keys: Readonly<Record<string, MessageKey>>,
  t: Translate,
) {
  return names.map((name) => (keys[name] === undefined ? name : t(keys[name]))).join(", ");
}

/** The words for a failure; server text only appears as the names of fields it refused. */
export function problemText(problem: GalleryProblem, t: Translate): string {
  switch (problem.kind) {
    case "unavailable":
      return t("gallery.err.unavailable");
    case "notSignedIn":
      return t("gallery.err.notSignedIn");
    case "sessionEnded":
      return t("gallery.err.sessionEnded");
    case "network":
      return t("gallery.err.network");
    case "server":
      return t("gallery.err.server");
    case "badResponse":
      return t("gallery.err.badResponse");
    case "invalidRequest":
      return problem.field === null
        ? t("gallery.err.invalidRequestAny")
        : t("gallery.err.invalidRequest", { field: problem.field });
    case "tooLarge":
      return t("gallery.err.tooLarge");
    case "secretFound":
      return t("gallery.err.secretFound", { kinds: listed(problem.kinds, SECRET_KEYS, t) });
    case "homePath":
      return t("gallery.err.homePath");
    case "invalidContent":
      return t("gallery.err.invalidContent", {
        problems: listed(problem.problems, PROBLEM_KEYS, t),
      });
    case "entryNotFound":
      return t("gallery.err.entryNotFound");
    case "rateLimited":
      return problem.retryAfter === null || problem.retryAfter < 3600
        ? t("gallery.err.rateLimitedLater")
        : t("gallery.err.rateLimited", { hours: Math.ceil(problem.retryAfter / 3600) });
    case "content":
      return contentText(problem, t);
    case "digestMismatch":
      return t("gallery.err.digestMismatch");
    case "exists":
      return t("gallery.err.exists", { name: problem.detail ?? "" });
    case "changed":
      return t("gallery.err.changed");
    case "confirm":
      return t("gallery.err.confirm");
    case "notFound":
      return t("gallery.err.notFound");
    case "io":
      return t("gallery.err.io", { detail: problem.detail ?? "" });
    case "recordDamaged":
      return t("gallery.err.recordDamaged", { path: problem.detail ?? "" });
    case "recordFull":
      return t("gallery.err.recordFull");
    default:
      return t("gallery.err.unknown");
  }
}

function contentText(problem: GalleryProblem, t: Translate): string {
  switch (problem.problem) {
    case "tooLarge":
      return t("gallery.err.tooLarge");
    case "encoding":
      return t("gallery.err.contentEncoding");
    case "impersonates":
      return t("gallery.err.contentImpostor", { detail: problem.detail ?? "" });
    case "frontmatter":
      return t("gallery.err.contentFrontmatter");
    case "unsupported":
      if (problem.detail === "files") return t("gallery.err.contentFiles");
      if (problem.detail === "command") return t("gallery.err.contentCommand");
      return t("gallery.err.contentUnsupported", { detail: problem.detail ?? "" });
    case "reserved":
      return t("gallery.err.contentReserved", { detail: problem.detail ?? "" });
    default:
      return t("gallery.err.contentShape");
  }
}

// ---------------------------------------------------------------------------------------------
// Texts and small rules
// ---------------------------------------------------------------------------------------------

const KIND_KEYS: Readonly<Record<GalleryKind, MessageKey>> = {
  profile: "gallery.kindProfileOne",
  subagent: "gallery.kindSubagentOne",
  skill: "gallery.kindSkillOne",
};

export function kindLabel(kind: GalleryKind, t: Translate): string {
  return t(KIND_KEYS[kind]);
}

/** One argument as a shell would need it written: with spaces or quotes it is put in quotes. */
function quoted(arg: string): string {
  if (arg !== "" && !/[\s"']/.test(arg)) return arg;
  return `"${arg.replace(/(["\\])/g, "\\$1")}"`;
}

/** The command line a profile would start, as the person reads it. */
export function commandLine(command: string, args: readonly string[]): string {
  return [command, ...args].map(quoted).join(" ");
}

/** The lines that tell what an entry does, in the order they are shown. */
export function reviewLines(review: GalleryReview, t: Translate): string[] {
  if (review.kind === "profile") {
    const lines = [t("gallery.review.profileHint")];
    if (review.secretEnv.length > 0) {
      lines.push(t("gallery.review.keys", { names: review.secretEnv.join(", ") }));
    }
    const lists: [string, readonly string[]][] = [
      ["resume_args", review.resumeArgs],
      ["session_id_args", review.sessionIdArgs],
      ["resume_id_args", review.resumeIdArgs],
    ];
    for (const [name, list] of lists) {
      if (list.length > 0) {
        lines.push(t("gallery.review.argList", { name, args: list.map(quoted).join(" ") }));
      }
    }
    return lines;
  }
  const tools = review.tools === null ? [] : review.tools;
  if (review.kind === "subagent") {
    return [
      review.tools === null
        ? t("gallery.review.agentAllTools")
        : t("gallery.review.agentTools", { tools: tools.join(", ") }),
    ];
  }
  if (tools.includes("*")) return [t("gallery.review.skillAllTools")];
  return [
    review.tools === null
      ? t("gallery.review.skillNoTools")
      : t("gallery.review.skillTools", { tools: tools.join(", ") }),
  ];
}

/** The warnings of a review; a non-empty list means the second confirmation. */
export function reviewWarnings(review: GalleryReview, t: Translate): string[] {
  const out: string[] = [];
  for (const id of review.danger) {
    const key = DANGER_KEYS[id];
    if (key !== undefined) out.push(t(key));
  }
  if (review.kind !== "profile" && review.power.length > 0) {
    out.push(t("gallery.review.power", { fields: review.power.join(", ") }));
  }
  if (review.kind !== "profile" && review.unknown.length > 0) {
    out.push(t("gallery.review.unknownFields", { fields: review.unknown.join(", ") }));
  }
  // An entry the backend calls risky always shows at least one line of why.
  if (out.length === 0 && review.risky) out.push(t("gallery.review.shell"));
  return out;
}

/**
 * The words of the second confirmation before sharing. An entry that only has fields Hangar does
 * not know is not said to run commands, as its warning does not say so either.
 */
export function shareConfirmText(review: GalleryReview, t: Translate): string {
  const onlyUnknown =
    review.kind !== "profile" &&
    review.unknown.length > 0 &&
    review.power.length === 0 &&
    review.danger.length === 0;
  return t(onlyUnknown ? "gallery.shareConfirmUnknown" : "gallery.shareConfirmRisky");
}

const DANGER_KEYS: Readonly<Record<string, MessageKey>> = {
  shell: "gallery.review.shell",
  interpreter: "gallery.review.interpreter",
  starter: "gallery.review.starter",
  agentSwitch: "gallery.review.agentSwitch",
  bash: "gallery.review.bash",
  tools: "gallery.review.tools",
  unknownProgram: "gallery.review.unknownProgram",
  arguments: "gallery.review.arguments",
  shellInText: "gallery.review.shellInText",
};

/** Where the entry stands against what was taken so far. */
export type TakenState =
  { kind: "new" } | { kind: "same"; version: number } | { kind: "older"; have: number };

export function takenState(
  installed: readonly GalleryInstalled[],
  entry: Pick<GallerySummary, "id" | "version">,
): TakenState {
  const have = installed.find((item) => item.id === entry.id);
  if (have === undefined) return { kind: "new" };
  return have.version < entry.version
    ? { kind: "older", have: have.version }
    : { kind: "same", version: have.version };
}

/** The first 12 digits of a digest, to compare by eye. */
export function shortDigest(sha256: string): string {
  return sha256.slice(0, 12);
}

/**
 * The language code of an entry the window shares in: `en`, `de`, `pt-BR` (the website takes a
 * two-letter code with an optional region).
 */
export function entryLanguage(language: string): string {
  return language === "pt" ? "pt-BR" : language;
}

/** Whether the typed fields may be sent: the same limits the backend and the website apply. */
export function shareFieldsReady(fields: {
  name: string;
  summary: string;
  description: string;
  tags: readonly string[];
}): boolean {
  const name = fields.name.trim();
  const summary = fields.summary.trim();
  const oneLine = (value: string) => !/[\r\n]/.test(value);
  return (
    name.length > 0 &&
    name.length <= MAX_NAME &&
    oneLine(name) &&
    summary.length > 0 &&
    summary.length <= MAX_SUMMARY &&
    oneLine(summary) &&
    fields.description.trim().length <= MAX_DESCRIPTION &&
    fields.tags.length <= MAX_TAGS
  );
}

/**
 * Why the share form cannot be sent yet, as the text of the first thing that is missing, or
 * `null` when it can. The order is the order of the form.
 */
export function shareBlocker(form: {
  name: string;
  summary: string;
  description: string;
  tags: readonly string[];
  consent: boolean;
  /** The entry carries a warning that has to be confirmed. */
  needsConfirm: boolean;
  confirmed: boolean;
}): MessageKey | null {
  const oneLine = (value: string) => !/[\r\n]/.test(value);
  const name = form.name.trim();
  const summary = form.summary.trim();
  if (name === "") return "gallery.shareNeedsName";
  if (summary === "") return "gallery.shareNeedsSummary";
  if (
    name.length > MAX_NAME ||
    !oneLine(name) ||
    summary.length > MAX_SUMMARY ||
    !oneLine(summary) ||
    form.description.trim().length > MAX_DESCRIPTION
  ) {
    return "gallery.shareNeedsLimits";
  }
  if (form.tags.length > MAX_TAGS) return "gallery.shareNeedsTags";
  if (hasHiddenCharacters([name, summary, form.description].join("\n"))) {
    return "gallery.err.contentEncoding";
  }
  if (form.needsConfirm && !form.confirmed) return "gallery.shareNeedsConfirm";
  if (!form.consent) return "gallery.shareNeedsConsent";
  return null;
}

/** Adds or removes a tag; a sixth one is not taken. */
export function toggleTag(tags: readonly string[], tag: string): string[] {
  if (tags.includes(tag)) return tags.filter((entry) => entry !== tag);
  return tags.length >= MAX_TAGS ? [...tags] : [...tags, tag];
}

/**
 * Characters the website refuses in an entry and the window refuses before sending: invisible and
 * bidirectional ones (U+200B to U+200F, U+2028 to U+202E, U+2060 to U+2069, U+FEFF).
 */
export function hasHiddenCharacters(value: string): boolean {
  return /[\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/.test(value);
}
