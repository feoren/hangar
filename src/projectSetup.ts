// "Set up project" (ADR 0033): the backend plans the project's HANGAR.md (and the template's further
// files) and writes only what the dialog shows and the person chose. Pure: parsing the backend's
// answers, which files start chosen, the quiet offer's rules and its dismissals per folder.

import { folderKey } from "./folders";
import type { Platform } from "./platform";
import type { SessionView } from "./sessions";

export type SetupKind = "node" | "rust" | "python" | "go" | "make";
export type BlockedReason = "folder" | "link" | "noFolder" | "tooLarge" | "notText" | "unreadable";

export type FileAction =
  | { action: "create" }
  | { action: "append" }
  | { action: "unchanged" }
  | { action: "blocked"; reason: BlockedReason };

export type PlannedFile = FileAction & {
  /** Relative to the project folder, with `/`. */
  path: string;
  /** The whole new file, or what is added; empty otherwise. */
  preview: string;
  fingerprint: string;
};

export interface SetupCheck {
  kind: SetupKind;
  command: string;
  source: string;
}

/**
 * The project's own HANGAR.md (ADR 0033, "Trust"): it reaches the agents only once the person
 * passed its text on (or Hangar wrote it), checked by its fingerprint in the backend.
 */
export interface ProjectInstructions {
  path: string;
  fingerprint: string;
  allowed: boolean;
}

export interface SetupStatus {
  root: string;
  setUp: boolean;
  found: string[];
  /** `null` while the project has no HANGAR.md with instructions. */
  instructions: ProjectInstructions | null;
}

/** The project's HANGAR.md for the review dialog, with the text the agents would get. */
export interface InstructionsReview extends ProjectInstructions {
  text: string;
  /**
   * A character in the text that does not show or reorders what shows, as `U+XXXX`; such a text
   * cannot be passed on. `null`: none.
   */
  hidden: string | null;
  /** The text hides content in comments nested too deep; it is shown as written. */
  nestedComments: boolean;
}

export interface SetupPlan extends SetupStatus {
  project: string;
  kinds: SetupKind[];
  checks: SetupCheck[];
  roles: string[];
  files: PlannedFile[];
  template: { custom: boolean; problem: string | null };
}

export type WriteOutcome =
  | { path: string; result: "created" }
  | { path: string; result: "appended" }
  | { path: string; result: "failed"; reason: string };

const KINDS: readonly SetupKind[] = ["node", "rust", "python", "go", "make"];
const REASONS: readonly BlockedReason[] = [
  "folder",
  "link",
  "noFolder",
  "tooLarge",
  "notText",
  "unreadable",
];

function isRecord(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function stringField(value: object, key: string): string | null {
  const item = field(value, key);
  return typeof item === "string" ? item : null;
}

function strings(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items = value.filter((item): item is string => typeof item === "string");
  return items.length === value.length ? items : null;
}

function isKind(value: unknown): value is SetupKind {
  return KINDS.some((kind) => kind === value);
}

function isReason(value: unknown): value is BlockedReason {
  return REASONS.some((reason) => reason === value);
}

function parseInstructions(value: unknown): ProjectInstructions | null {
  if (!isRecord(value)) return null;
  const path = stringField(value, "path");
  const fingerprint = stringField(value, "fingerprint");
  const allowed = field(value, "allowed");
  if (path === null || fingerprint === null || typeof allowed !== "boolean") return null;
  return { path, fingerprint, allowed };
}

export function parseStatus(value: unknown): SetupStatus | null {
  if (!isRecord(value)) return null;
  const root = stringField(value, "root");
  const setUp = field(value, "setUp");
  const found = strings(field(value, "found"));
  const instructionsValue = field(value, "instructions");
  const none = instructionsValue === null || instructionsValue === undefined;
  const instructions = none ? null : parseInstructions(instructionsValue);
  if (root === null || typeof setUp !== "boolean" || found === null) return null;
  if (!none && instructions === null) return null;
  return { root, setUp, found, instructions };
}

/** The backend's review of a project's HANGAR.md; `null` when it is not what it should be. */
export function parseReview(value: unknown): InstructionsReview | null {
  const file = parseInstructions(value);
  if (file === null || !isRecord(value)) return null;
  const text = stringField(value, "text");
  const hidden = field(value, "hidden");
  const nestedComments = field(value, "nestedComments");
  if (text === null || (hidden !== null && typeof hidden !== "string")) return null;
  if (typeof nestedComments !== "boolean") return null;
  return { ...file, text, hidden, nestedComments };
}

function parseAction(value: object): FileAction | null {
  const action = field(value, "action");
  if (action === "create" || action === "append" || action === "unchanged") return { action };
  if (action !== "blocked") return null;
  const reason = field(value, "reason");
  return isReason(reason) ? { action, reason } : null;
}

function parseFile(value: unknown): PlannedFile | null {
  if (!isRecord(value)) return null;
  const path = stringField(value, "path");
  const preview = stringField(value, "preview");
  const fingerprint = stringField(value, "fingerprint");
  const action = parseAction(value);
  if (path === null || preview === null || fingerprint === null || action === null) return null;
  return { ...action, path, preview, fingerprint };
}

function parseCheck(value: unknown): SetupCheck | null {
  if (!isRecord(value)) return null;
  const kind = field(value, "kind");
  const command = stringField(value, "command");
  const source = stringField(value, "source");
  if (!isKind(kind) || command === null || source === null) return null;
  return { kind, command, source };
}

/** The backend's plan; `null` when any part is not what it should be. */
export function parsePlan(value: unknown): SetupPlan | null {
  const status = parseStatus(value);
  if (status === null || !isRecord(value)) return null;
  const project = stringField(value, "project");
  const kindsValue = field(value, "kinds");
  const kinds = Array.isArray(kindsValue) ? kindsValue.filter(isKind) : null;
  const checksValue = field(value, "checks");
  const checks = Array.isArray(checksValue) ? checksValue.map(parseCheck) : null;
  const roles = strings(field(value, "roles"));
  const filesValue = field(value, "files");
  const files = Array.isArray(filesValue) ? filesValue.map(parseFile) : null;
  const template = field(value, "template");
  if (
    project === null ||
    kinds === null ||
    !Array.isArray(kindsValue) ||
    kinds.length !== kindsValue.length ||
    checks === null ||
    roles === null ||
    files === null ||
    !isRecord(template)
  ) {
    return null;
  }
  const custom = field(template, "custom");
  const problem = field(template, "problem");
  if (typeof custom !== "boolean" || (problem !== null && typeof problem !== "string")) return null;
  const validChecks = checks.filter((check): check is SetupCheck => check !== null);
  const validFiles = files.filter((file): file is PlannedFile => file !== null);
  if (validChecks.length !== checks.length || validFiles.length !== files.length) return null;
  return {
    ...status,
    project,
    kinds,
    checks: validChecks,
    roles,
    files: validFiles,
    template: { custom, problem },
  };
}

/** What the backend wrote, per file; `null` when the answer is not a list of outcomes. */
export function parseOutcomes(value: unknown): WriteOutcome[] | null {
  if (!Array.isArray(value)) return null;
  const outcomes: WriteOutcome[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const path = stringField(item, "path");
    const result = field(item, "result");
    if (path === null) return null;
    if (result === "created" || result === "appended") outcomes.push({ path, result });
    else if (result === "failed") {
      outcomes.push({ path, result, reason: stringField(item, "reason") ?? "" });
    } else return null;
  }
  return outcomes;
}

/** Whether the person can choose the file: only what would be created or added to. */
export function choosable(file: PlannedFile): boolean {
  return file.action === "create" || file.action === "append";
}

/**
 * The files chosen when the dialog opens: new files only. An addition to an existing file is
 * written only when the person ticks it.
 */
export function initialChoice(plan: SetupPlan): Set<string> {
  return new Set(plan.files.filter((file) => file.action === "create").map((file) => file.path));
}

/** The choices the backend gets: each chosen file with the fingerprint of its preview. */
export function choicesFor(
  plan: SetupPlan,
  chosen: ReadonlySet<string>,
): { path: string; fingerprint: string }[] {
  return plan.files
    .filter((file) => choosable(file) && chosen.has(file.path))
    .map((file) => ({ path: file.path, fingerprint: file.fingerprint }));
}

/**
 * The folder a session's setup goes to: its repository for a session in one of Hangar's
 * worktrees (a worktree goes away with its session), else its working folder. `null` for update
 * sessions and folders that are not local paths.
 */
export function setupFolder(
  session: Pick<SessionView, "cwd" | "kind" | "worktree">,
  platform: Platform,
): string | null {
  if (session.kind === "update") return null;
  const folder = session.worktree?.repoRoot ?? session.cwd;
  // eslint-disable-next-line no-control-regex
  if (folder.trim() === "" || /[\u0000-\u001f\u007f]/.test(folder)) return null;
  const local = platform === "windows" ? /^[A-Za-z]:[\\/]/.test(folder) : folder.startsWith("/");
  return local ? folder : null;
}

/** localStorage key of the folders whose offer was closed. */
export const SETUP_DISMISSED_KEY = "hangar.projectSetup.dismissed";
/** Folders remembered at most; the oldest go first. */
export const DISMISSED_LIMIT = 200;

/** The folder keys whose offer was closed; empty when storage is missing or broken. */
export function loadDismissed(storage: Pick<Storage, "getItem"> | null): string[] {
  try {
    const raw = storage?.getItem(SETUP_DISMISSED_KEY);
    if (raw === null || raw === undefined) return [];
    const parsed: unknown = JSON.parse(raw);
    return (strings(parsed) ?? []).slice(-DISMISSED_LIMIT);
  } catch {
    return [];
  }
}

/** `keys` with `folder` added at the end, at most [`DISMISSED_LIMIT`]. */
export function withDismissed(keys: readonly string[], folder: string): string[] {
  const key = folderKey(folder);
  return [...keys.filter((item) => item !== key), key].slice(-DISMISSED_LIMIT);
}

export function saveDismissed(storage: Pick<Storage, "setItem"> | null, keys: readonly string[]) {
  try {
    storage?.setItem(SETUP_DISMISSED_KEY, JSON.stringify(keys));
  } catch {
    // Blocked storage: the offer comes back after a restart, nothing else changes.
  }
}

/**
 * The key a closed review offer is remembered by: the project and the text's fingerprint, so a
 * changed file is offered again.
 */
export function reviewKey(status: SetupStatus): string | null {
  return status.instructions === null
    ? null
    : `${folderKey(status.root)}#${status.instructions.fingerprint}`;
}

/** Remembers a closed review offer ([`reviewKey`]), at most [`DISMISSED_LIMIT`] entries. */
export function withDismissedReview(keys: readonly string[], status: SetupStatus): string[] {
  const key = reviewKey(status);
  if (key === null) return [...keys];
  return [...keys.filter((item) => item !== key), key].slice(-DISMISSED_LIMIT);
}

/**
 * Whether the quiet review offer shows: the project has a HANGAR.md whose text the agents do not
 * get yet, and the person has not closed the offer for exactly this text.
 */
export function offerReview(
  status: SetupStatus | undefined,
  dismissed: readonly string[],
): boolean {
  if (status === undefined || status.instructions === null || status.instructions.allowed) {
    return false;
  }
  const key = reviewKey(status);
  return key !== null && !dismissed.includes(key);
}

/**
 * Whether the quiet offer shows for a folder: its status is known, it shows no setup, and the
 * person has not closed the offer for it (by its root or the folder itself).
 */
export function offerSetup(
  folder: string,
  status: SetupStatus | undefined,
  dismissed: readonly string[],
): boolean {
  if (status === undefined || status.setUp) return false;
  return !dismissed.includes(folderKey(folder)) && !dismissed.includes(folderKey(status.root));
}

/** The file name a path ends with, for the dialog's rows. */
export function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}
