// Settings sync (ADR 0048), the window's part: which settings travel, how they are written for
// the backend and read back, and what the backend's answers mean. The backend seals, stores and
// merges (`settings_sync*.rs`); it also reads and writes profiles.toml and the person's own
// sub-agents. The window only names the portable settings and applies what comes back.

import { defaultSettings, parseSettings, type Settings } from "./settings";
import type { MessageKey, Translate } from "./i18n";

/**
 * The settings that are the same on every computer: how Hangar looks and arranges itself.
 *
 * Left out on purpose, with the reason:
 * - Kept by the backend, never in the window's storage (security switches, paste warning, updates,
 *   HANGAR.md, status line, snippets, notices, budget, dictation key): what they decide must not
 *   arrive from a copy somebody could have written, and several protect the machine.
 * - Tied to this computer: language, power saving, keeping in the tray, scrollback (memory),
 *   showing program versions, program update checks, sub-agent excerpts (privacy), Hangar Drive
 *   and Hangar Note places and the notes setting (they depend on what is installed), speech
 *   and dictation (voices, models), window size, layout, favorites, recent folders, the server
 *   address and the local server addresses (none of these is a setting here at all).
 */
export const SYNCED_KEYS = [
  "theme",
  "lightAppearance",
  "darkAppearance",
  "accent",
  "looks",
  "dotAnimation",
  "rowLayouts",
  "rowLines",
  "treeFlow",
  "quietSeconds",
  "stallMinutes",
  "waitMinutes",
  "chimeVolume",
  "showResources",
  "secondBrain",
  "brainShape",
  "brainDesign",
  "brainDrawing",
  "brainSpin",
  "brainSpinSpeed",
  "sessionCostLimit",
  "showAllSettings",
  "showIcons",
  "crewColumn",
  "crewSize",
  "crewSide",
  "crewCalm",
  "modelGroups",
  "calmMode",
  "figureMotion",
  "hangarBar",
  "worktreeUpstreamCheck",
  "programs",
  "terminalScheme",
  "terminalFont",
  "cursorStyle",
  "cursorBlink",
  "viewerTheme",
  "sessionGrouping",
] as const satisfies readonly (keyof Settings)[];

export type SyncedKey = (typeof SYNCED_KEYS)[number];

/** A value larger than this stays on this computer; the backend refuses 64 KiB. */
export const MAX_SYNCED_VALUE = 60_000;

/** The sync's five minutes between two reads on focus, and ten seconds after a change. */
export const FOCUS_INTERVAL_MS = 5 * 60 * 1000;
export const WRITE_DELAY_MS = 10_000;

export function isSyncedKey(key: string): key is SyncedKey {
  return SYNCED_KEYS.some((known) => known === key);
}

/** One setting as the backend takes it: the key and its value as JSON text. */
export interface SyncSetting {
  key: string;
  value: string;
}

/** JSON with sorted keys, so two computers write one value the same way. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return value === undefined ? "null" : JSON.stringify(value);
}

/**
 * The portable settings that differ from their defaults. A setting at its default is not sent:
 * a new computer must not push its untouched defaults over the account's values, and returning a
 * setting to its default travels as the removal of its entry.
 */
export function settingsToSync(settings: Settings): SyncSetting[] {
  const defaults = defaultSettings(settings.language);
  const result: SyncSetting[] = [];
  for (const key of SYNCED_KEYS) {
    const value = canonical(settings[key]);
    if (value === canonical(defaults[key]) || value.length > MAX_SYNCED_VALUE) continue;
    result.push({ key, value });
  }
  return result;
}

/**
 * Per key, the canonical text of what this computer made of a value of another computer that it
 * could not take as it came (an unknown value became the default, a partly understood one was
 * cut, a number was pulled into its limits). While the local value is still exactly that text the
 * key is "misread": it is not sent (that would replace the original on every computer with the
 * cut one) and not deleted. Only a real change here counts as the person's own.
 */
export type HeldKeys = Readonly<Record<string, string>>;

/** What one run sends and reports, from the settings as they are and the keys held. */
export interface RunPlan {
  send: SyncSetting[];
  /** Held keys still at what they became: present, the account's value is handed back. */
  misread: string[];
  /** Values too large to send: present, left alone in both directions. */
  unreadable: string[];
  /** `held` without the keys that were changed here since. */
  held: HeldKeys;
}

export function planRun(settings: Settings, held: HeldKeys): RunPlan {
  const defaults = defaultSettings(settings.language);
  const plan: RunPlan = { send: [], misread: [], unreadable: [], held: {} };
  const kept: Record<string, string> = {};
  for (const key of SYNCED_KEYS) {
    const value = canonical(settings[key]);
    const became: unknown = Reflect.get(held, key);
    if (typeof became === "string" && became === value) {
      kept[key] = became;
      plan.misread.push(key);
      continue;
    }
    if (value === canonical(defaults[key])) continue;
    if (value.length > MAX_SYNCED_VALUE) plan.unreadable.push(key);
    else plan.send.push({ key, value });
  }
  plan.held = kept;
  return plan;
}

/** One change the backend hands back; `value: null` is the default again. */
export interface SettingChange {
  key: string;
  value: string | null;
  /** A held key the account has never had (not: deleted): keep the value, forget the note. */
  unknown?: boolean;
}

/**
 * `settings` with the account's changes applied. Keys outside the list are ignored, and every
 * value goes through the settings' own reader, so a value this version does not understand
 * becomes the default instead of breaking anything.
 */
export function applySyncChanges(settings: Settings, changes: readonly SettingChange[]): Settings {
  const defaults = defaultSettings(settings.language);
  // The reader sees every portable setting at once: some belong together (a row layout per line
  // count and the line count), and a value read alone would fall back to its default.
  const raw: Record<string, unknown> = {};
  for (const key of SYNCED_KEYS) raw[key] = settings[key];
  const changed: SyncedKey[] = [];
  for (const change of changes) {
    if (!isSyncedKey(change.key)) continue;
    const key = change.key;
    if (change.value === null) {
      raw[key] = defaults[key];
    } else {
      try {
        raw[key] = JSON.parse(change.value);
      } catch {
        continue;
      }
    }
    changed.push(key);
  }
  if (changed.length === 0) return settings;
  const read = parseSettings(JSON.stringify(raw), settings.language);
  const patch: Partial<Settings> = {};
  for (const key of changed) Reflect.set(patch, key, read[key]);
  return { ...settings, ...patch };
}

// ------------------------------------------------------------------------------------------
// What the backend answers
// ------------------------------------------------------------------------------------------

export interface SyncView {
  /** Signed in, on a server that offers the sync; otherwise the window shows nothing. */
  available: boolean;
  /** The server and account the view belongs to; empty while signed out. */
  scope: string;
  enabled: boolean;
  hasKey: boolean;
  /** On, but this computer needs the code. */
  needsCode: boolean;
  /** Unix milliseconds of the last sync. */
  lastSyncAt: number | null;
  /** Profiles from another computer that start something new here and wait for a yes. */
  pendingProfiles: PendingProfile[];
  /** Names the text that is offered: answering for another one does nothing. */
  pendingHash: string | null;
  /** Own sub-agents from another computer that were left out (hooks, servers, permissions). */
  refusedAgents: string[];
  /** Profiles of another computer were too large to show and were not taken over. */
  profilesTooLarge: boolean;
}

export interface PendingKey {
  key: string;
  /** TOML text; `null`: not set. */
  old: string | null;
  new: string | null;
}

export interface PendingProfile {
  name: string;
  /** Not on this computer yet. */
  isNew: boolean;
  /** A new profile: everything that decides what is started, as TOML. */
  toml: string | null;
  /** An existing profile: the keys that differ. */
  keys: PendingKey[];
}

function parsePendingProfile(entry: unknown): PendingProfile | null {
  if (!isRecord(entry) || typeof entry.name !== "string") return null;
  const keys: PendingKey[] = [];
  if (Array.isArray(entry.keys)) {
    const list: unknown[] = entry.keys;
    for (const item of list) {
      if (isRecord(item) && typeof item.key === "string") {
        keys.push({
          key: item.key,
          old: typeof item.old === "string" ? item.old : null,
          new: typeof item.new === "string" ? item.new : null,
        });
      }
    }
  }
  return {
    name: entry.name,
    isNew: entry.isNew === true,
    toml: typeof entry.toml === "string" ? entry.toml : null,
    keys,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseSyncView(value: unknown): SyncView | null {
  if (!isRecord(value)) return null;
  const { available, enabled, hasKey, needsCode, lastSyncAt } = value;
  if (
    typeof available !== "boolean" ||
    typeof enabled !== "boolean" ||
    typeof hasKey !== "boolean" ||
    typeof needsCode !== "boolean"
  ) {
    return null;
  }
  const at = typeof lastSyncAt === "number" && Number.isFinite(lastSyncAt) ? lastSyncAt : null;
  const pendingProfiles: PendingProfile[] = [];
  if (Array.isArray(value.pendingProfiles)) {
    const entries: unknown[] = value.pendingProfiles;
    for (const entry of entries) {
      const profile = parsePendingProfile(entry);
      if (profile !== null) pendingProfiles.push(profile);
    }
  }
  const refusedAgents: string[] = [];
  if (Array.isArray(value.refusedAgents)) {
    const names: unknown[] = value.refusedAgents;
    for (const name of names) if (typeof name === "string") refusedAgents.push(name);
  }
  const pendingHash = typeof value.pendingHash === "string" ? value.pendingHash : null;
  return {
    available,
    scope: typeof value.scope === "string" ? value.scope : "",
    enabled,
    hasKey,
    needsCode,
    lastSyncAt: at,
    pendingProfiles,
    pendingHash,
    refusedAgents,
    profilesTooLarge: value.profilesTooLarge === true,
  };
}

export interface EnableResult {
  view: SyncView;
  /** A new code, to show once. */
  code: string | null;
}

export function parseEnableResult(value: unknown): EnableResult | null {
  if (!isRecord(value)) return null;
  const view = parseSyncView(value.view);
  if (view === null) return null;
  return { view, code: typeof value.code === "string" ? value.code : null };
}

export interface PendingResult {
  view: SyncView;
  /** `profiles.toml` was replaced: the profiles are read again. */
  profilesChanged: boolean;
}

export function parsePendingResult(value: unknown): PendingResult | null {
  if (!isRecord(value)) return null;
  const view = parseSyncView(value.view);
  return view === null ? null : { view, profilesChanged: value.profilesChanged === true };
}

export interface RunResult {
  status: "synced" | "needsChoice";
  settings: SettingChange[];
  profilesChanged: boolean;
  agentsChanged: number;
  view: SyncView;
}

export function parseRunResult(value: unknown): RunResult | null {
  if (!isRecord(value)) return null;
  const view = parseSyncView(value.view);
  const status = value.status;
  if (view === null || (status !== "synced" && status !== "needsChoice")) return null;
  const settings: SettingChange[] = [];
  if (Array.isArray(value.settings)) {
    const entries: unknown[] = value.settings;
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.key !== "string") continue;
      settings.push({
        key: entry.key,
        value: typeof entry.value === "string" ? entry.value : null,
        ...(entry.unknown === true ? { unknown: true } : {}),
      });
    }
  }
  return {
    status,
    settings,
    profilesChanged: value.profilesChanged === true,
    agentsChanged: typeof value.agentsChanged === "number" ? value.agentsChanged : 0,
    view,
  };
}

const PROBLEM_KINDS = [
  "notSignedIn",
  "sessionEnded",
  "network",
  "server",
  "badResponse",
  "unsupported",
  "notEnabled",
  "noKey",
  "codeFormat",
  "codeKind",
  "codeTypo",
  "wrongCode",
  "nothingToJoin",
  "cannotOpen",
  "newerVersion",
  "tooLarge",
  "rateLimited",
  "resetElsewhere",
  "conflict",
  "keychain",
  "files",
  "badInput",
  "unknown",
] as const;

export type SyncProblemKind = (typeof PROBLEM_KINDS)[number];

export interface SyncProblem {
  kind: SyncProblemKind;
  detail: string | null;
}

/** A rejected command as `{ kind, detail }`; anything else becomes `unknown`. */
export function parseSyncProblem(error: unknown): SyncProblem {
  const kind = isRecord(error) ? error.kind : undefined;
  const known = PROBLEM_KINDS.find((entry) => entry === kind) ?? "unknown";
  const detail = isRecord(error) && typeof error.detail === "string" ? error.detail : null;
  return { kind: known, detail };
}

const PROBLEM_TEXTS: Record<SyncProblemKind, MessageKey> = {
  notSignedIn: "sync.error.notSignedIn",
  sessionEnded: "sync.error.sessionEnded",
  network: "sync.error.network",
  server: "sync.error.server",
  badResponse: "sync.error.badResponse",
  unsupported: "sync.error.unsupported",
  notEnabled: "sync.error.unknown",
  noKey: "sync.error.noKey",
  codeFormat: "sync.error.codeFormat",
  codeKind: "sync.error.codeKind",
  codeTypo: "sync.error.codeTypo",
  wrongCode: "sync.error.wrongCode",
  nothingToJoin: "sync.error.nothingToJoin",
  cannotOpen: "sync.error.cannotOpen",
  newerVersion: "sync.error.newerVersion",
  tooLarge: "sync.error.tooLarge",
  rateLimited: "sync.error.rateLimited",
  resetElsewhere: "sync.error.resetElsewhere",
  conflict: "sync.error.conflict",
  keychain: "sync.error.keychain",
  files: "sync.error.files",
  badInput: "sync.error.unknown",
  unknown: "sync.error.unknown",
};

export function syncProblemText(problem: SyncProblem, t: Translate): string {
  return t(PROBLEM_TEXTS[problem.kind]);
}

/** Whether a run is worth repeating on its own later (a problem that may pass). */
export function isTransientProblem(problem: SyncProblem): boolean {
  return (
    problem.kind === "network" ||
    problem.kind === "server" ||
    problem.kind === "conflict" ||
    problem.kind === "rateLimited"
  );
}

const RETRY_NETWORK_MS = 5 * 60 * 1000;
const RETRY_CONFLICT_MS = 2 * 60 * 1000;
const RETRY_DEFAULT_LIMIT_S = 3600;
/** A `Retry-After` is believed up to a day. */
export const MAX_RETRY_MS = 24 * 60 * 60 * 1000;

/**
 * When to try again after `problem`, in milliseconds, or `null` when waiting will not help (a
 * wrong code, a sign-in that ended). A rate limit waits as long as the server said, at most a day.
 */
export function retryDelayMs(problem: SyncProblem): number | null {
  if (!isTransientProblem(problem)) return null;
  if (problem.kind === "rateLimited") {
    const seconds = Number(problem.detail);
    const wanted = Number.isFinite(seconds) && seconds > 0 ? seconds : RETRY_DEFAULT_LIMIT_S;
    return Math.min(Math.max(wanted * 1000, 1000), MAX_RETRY_MS);
  }
  return problem.kind === "conflict" ? RETRY_CONFLICT_MS : RETRY_NETWORK_MS;
}

/** The last sync as a short local date and time. */
export function lastSyncText(at: number, language: string): string {
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(at),
    );
  } catch {
    return new Date(at).toLocaleString();
  }
}

/** The portable settings as canonical text per key, to find later what changed meanwhile. */
export function settingsMarks(settings: Settings): Readonly<Record<string, string>> {
  const marks: Record<string, string> = {};
  for (const key of SYNCED_KEYS) marks[key] = canonical(settings[key]);
  return marks;
}

/** The keys whose value differs from `before` ([`settingsMarks`] at the start of a run). */
export function changedSince(
  before: Readonly<Record<string, string>>,
  settings: Settings,
): Set<string> {
  const changed = new Set<string>();
  for (const key of SYNCED_KEYS) if (before[key] !== canonical(settings[key])) changed.add(key);
  return changed;
}

/**
 * Judges what the backend handed back, every run, for the held keys too: a value that is
 * understood, a deletion (`null`) and a key the account no longer has all apply and release the
 * key; a value still read differently is held again with what it became and applied only when
 * that differs from what is here. A key in `skip` (changed here since the run began) is left
 * alone, so an older account value never overwrites a newer change made meanwhile. `settings` is `null` when nothing has to change; `apply` is what to apply to the latest settings.
 */
export function takeDelivery(
  settings: Settings,
  held: HeldKeys,
  changes: readonly SettingChange[],
  skip: ReadonlySet<string> = new Set(),
): { settings: Settings | null; apply: SettingChange[]; held: HeldKeys } {
  const next = applySyncChanges(settings, changes);
  const kept: Record<string, string> = { ...held };
  const apply: SettingChange[] = [];
  for (const change of changes) {
    if (!isSyncedKey(change.key) || skip.has(change.key)) continue;
    const key = change.key;
    if (change.unknown === true) {
      Reflect.deleteProperty(kept, key);
      continue;
    }
    const now = canonical(next[key]);
    let understood = change.value === null;
    if (change.value !== null) {
      try {
        understood = canonical(JSON.parse(change.value)) === now;
      } catch {
        continue;
      }
    }
    if (understood) {
      Reflect.deleteProperty(kept, key);
      apply.push(change);
    } else {
      kept[key] = now;
      if (canonical(settings[key]) !== now) apply.push(change);
    }
  }
  return {
    settings: apply.length > 0 ? applySyncChanges(settings, apply) : null,
    apply,
    held: kept,
  };
}
