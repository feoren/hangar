// Cloud providers as a model source (ADR 0038): whether a provider's key is stored, the
// provider's models for the start menu's search, its top models, the models picked last and the
// search filter.
// Pure: the backend keeps the key in the keychain and fetches the list (`cloud_models.rs`); the
// window only ever learns whether a key is stored.

import type { CloudProviderId, Profile } from "./api";
import type { Translate } from "./i18n";
import {
  defaultAddressProblem,
  keyNeededProblem,
  keyRefusedProblem,
  localGoneProblem,
  modelHoldProblem,
  modelGoneProblem,
  modelUncheckedProblem,
} from "./localServers";

/** The providers in menu order. */
export const CLOUD_PROVIDERS: readonly CloudProviderId[] = ["openrouter"];

/** Product names; not translated. */
export const PROVIDER_NAMES: Readonly<Record<CloudProviderId, string>> = {
  openrouter: "OpenRouter",
};

/** Where a person creates a key; opened in the browser from Settings. */
export const KEY_PAGES: Readonly<Record<CloudProviderId, string>> = {
  openrouter: "https://openrouter.ai/settings/keys",
};

/**
 * The page the top list's attribution links to: OpenRouter's rankings, whose data the list comes
 * from (CC BY 4.0, ADR 0038 "Top models").
 */
export const RANKING_PAGES: Readonly<Record<CloudProviderId, string>> = {
  openrouter: "https://openrouter.ai/rankings",
};

export type ProviderKeys = Readonly<Record<CloudProviderId, boolean>>;

export interface CloudModel {
  id: string;
  label: string;
  /** The provider lists `reasoning` for it: it can start with a reasoning effort. */
  reasoning: boolean;
}

/** A model picked lately, with the effort it was started with (none: the program's default). */
export interface RecentModel extends CloudModel {
  effort?: string;
}

/** As the backend bounds them (cloud_models.rs, start_model.rs). */
const MAX_MODELS = 1000;
const MAX_ID_CHARS = 160;
const MAX_LABEL_CHARS = 160;
const MODEL_ID = /^[A-Za-z0-9._:/@+[\]-]+$/;
/** A reasoning effort as the backend accepts it (start_model.rs `valid_effort`). */
const EFFORT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_EFFORTS = 12;
/** Longest key the keychain takes, in UTF-16 units (secrets.rs `MAX_VALUE_UNITS`). */
const MAX_KEY_UNITS = 1280;
/** Models picked last per provider, newest first. */
export const MAX_RECENT = 5;

function field(value: object, name: string): unknown {
  return Reflect.get(value, name);
}

export function isCloudProvider(value: unknown): value is CloudProviderId {
  return CLOUD_PROVIDERS.some((id) => id === value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_CHARS &&
    !value.startsWith("-") &&
    MODEL_ID.test(value)
  );
}

function labelOf(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  return text === "" ? fallback : Array.from(text).slice(0, MAX_LABEL_CHARS).join("");
}

/** The answer of `provider_keys` and the payload of `provider-keys-changed`; `null` otherwise. */
export function parseProviderKeys(value: unknown): ProviderKeys | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const openrouter = field(value, "openrouter");
  if (typeof openrouter !== "boolean") return null;
  return { openrouter };
}

/** The answer of `provider_models`: valid ids, each once, a label to show; `null` for no list. */
export function parseCloudModels(value: unknown): CloudModel[] | null {
  if (!Array.isArray(value)) return null;
  const items: readonly unknown[] = value;
  const models: CloudModel[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (models.length >= MAX_MODELS) break;
    if (typeof item !== "object" || item === null) continue;
    const id = field(item, "id");
    if (!validId(id) || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      label: labelOf(field(item, "label"), id),
      reasoning: field(item, "reasoning") === true,
    });
  }
  return models;
}

/** The efforts a cloud model that takes reasoning can start with, valid and each once. */
export function profileRemoteEfforts(profile: Pick<Profile, "remoteEfforts">): string[] {
  const list: unknown = profile.remoteEfforts;
  if (!Array.isArray(list)) return [];
  const items: readonly unknown[] = list;
  const efforts: string[] = [];
  for (const item of items) {
    if (efforts.length >= MAX_EFFORTS) break;
    if (typeof item === "string" && EFFORT_ID.test(item) && !efforts.includes(item)) {
      efforts.push(item);
    }
  }
  return efforts;
}

/** The cloud providers the program can run against, in menu order. */
export function profileRemoteSources(profile: Pick<Profile, "remoteSources">): CloudProviderId[] {
  const list: unknown = profile.remoteSources;
  if (!Array.isArray(list)) return [];
  const items: readonly unknown[] = list;
  return CLOUD_PROVIDERS.filter((id) => items.includes(id));
}

/** The models picked last, per provider. */
export type RecentModels = Readonly<Record<CloudProviderId, readonly RecentModel[]>>;

export const NO_RECENT: RecentModels = { openrouter: [] };

/** Stored recent models (localStorage, a convenience of this window): broken entries dropped. */
export function parseRecent(value: unknown): RecentModels {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return NO_RECENT;
  const list = field(value, "openrouter");
  const models = (parseCloudModels(list) ?? []).slice(0, MAX_RECENT);
  const items: readonly unknown[] = Array.isArray(list) ? list : [];
  return {
    openrouter: models.map((model): RecentModel => {
      const stored = items.find(
        (item) => typeof item === "object" && item !== null && field(item, "id") === model.id,
      );
      const effort = typeof stored === "object" && stored !== null ? field(stored, "effort") : null;
      return typeof effort === "string" && EFFORT_ID.test(effort) ? { ...model, effort } : model;
    }),
  };
}

/** `model` first, without an older copy of it, at most [`MAX_RECENT`]. */
export function withRecent(
  recent: RecentModels,
  provider: CloudProviderId,
  model: RecentModel,
): RecentModels {
  const rest = recent[provider].filter((entry) => entry.id !== model.id);
  return { ...recent, [provider]: [model, ...rest].slice(0, MAX_RECENT) };
}

/**
 * The models whose id or label hold every word of `query`, ignoring case, in the provider's
 * order. An empty query keeps all.
 */
export function filterModels(models: readonly CloudModel[], query: string): CloudModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...models];
  return models.filter((model) => {
    const text = `${model.id} ${model.label}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Models in a top list at most (cloud_top.rs `TOP_COUNT`). */
export const TOP_COUNT = 20;

/**
 * A provider's top models (cloud_top.rs): from its week ranking of tool calls (`ranking`) or,
 * when that failed, its public list sorted by the tokens of the last week (`popular`).
 */
export interface TopModels {
  source: "ranking" | "popular";
  /** Unix ms the list is as of; the attribution names its day. */
  asOf: number;
  /** In rank order. */
  models: CloudModel[];
}

export type TopLists = Readonly<Record<CloudProviderId, TopModels | null>>;

export const NO_TOP: TopLists = { openrouter: null };

/** Latest `asOf` taken: the most a `Date` holds (cloud_top.rs keeps to 9999-12-31). */
const MAX_DATE_MS = 8.64e15;

/** The answer of `provider_top_models`: `null` for no list or one of the wrong shape. */
export function parseTopModels(value: unknown): TopModels | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const source = field(value, "source");
  const asOf = field(value, "asOf");
  if (source !== "ranking" && source !== "popular") return null;
  if (typeof asOf !== "number" || !Number.isFinite(asOf) || asOf < 0 || asOf > MAX_DATE_MS) {
    return null;
  }
  const models = (parseCloudModels(field(value, "models")) ?? []).slice(0, TOP_COUNT);
  return models.length === 0 ? null : { source, asOf, models };
}

/** The payload of `provider-top-changed`: `{ provider, top }`; `null` otherwise. */
export function parseTopChanged(
  value: unknown,
): { provider: CloudProviderId; top: TopModels } | null {
  if (typeof value !== "object" || value === null) return null;
  const provider = field(value, "provider");
  const top = parseTopModels(field(value, "top"));
  return isCloudProvider(provider) && top !== null ? { provider, top } : null;
}

/**
 * The attribution under a top list, in the UI language: the citation the ranking's license asks
 * for, "Source: OpenRouter (openrouter.ai/rankings), as of 29 Nov 2026", or "Most used on
 * OpenRouter last week, as of …" for the fallback list. Empty for a time no `Date` holds (the
 * parsers keep those out); it never throws.
 */
/** The licence of the ranking data, named after its attribution; not translated. */
export const RANKING_LICENCE = "CC BY 4.0";

export function topSourceText(
  provider: CloudProviderId,
  top: Pick<TopModels, "source" | "asOf">,
  language: string,
  t: Translate,
): string {
  const day = new Date(top.asOf);
  if (!Number.isFinite(day.getTime())) return "";
  let date: string;
  try {
    date = new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(day);
  } catch {
    date = day.toISOString().slice(0, 10);
  }
  const name = PROVIDER_NAMES[provider];
  const site = RANKING_PAGES[provider].replace(/^https:\/\//, "");
  // The ranking comes from OpenRouter's Data API, licensed CC BY 4.0: the attribution names the
  // licence too. The public model list behind the fallback carries no such licence.
  return top.source === "ranking"
    ? `${t("model.topRanking", { provider: name, site, date })} · ${RANKING_LICENCE}`
    : t("model.topPopular", { provider: name, date });
}

/** Rank (from 1) per model id of a top list. */
export function topRanks(top: readonly CloudModel[] | undefined): Map<string, number> {
  return new Map((top ?? []).map((model, index) => [model.id, index + 1]));
}

/** `models` with those of the top list first, in rank order; the others keep their order. */
export function topFirst(
  models: readonly CloudModel[],
  ranks: ReadonlyMap<string, number>,
): CloudModel[] {
  if (ranks.size === 0) return [...models];
  const rank = (model: CloudModel) => ranks.get(model.id) ?? Number.POSITIVE_INFINITY;
  // Array.prototype.sort is stable, so the unranked keep the provider's order.
  return [...models].sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    return left === right ? 0 : left < right ? -1 : 1;
  });
}

/**
 * Holds the top list per provider; `null` until the backend answered with one. A new answer
 * replaces the list; an answer without a list never removes one.
 */
export class TopModelsStore {
  private current: TopLists = NO_TOP;
  private readonly listeners = new Set<() => void>();

  accept(provider: CloudProviderId, value: unknown): void {
    const top = parseTopModels(value);
    if (top === null) return;
    const old = this.current[provider];
    if (old !== null && JSON.stringify(old) === JSON.stringify(top)) return;
    this.current = { ...this.current, [provider]: top };
    for (const listener of this.listeners) listener();
  }

  state(): TopLists {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/**
 * Holds whether a key is stored per provider; `null` until the backend first answered (outside
 * Tauri for good), so the menu offers nothing rather than a guess.
 */
export class ProviderKeysStore {
  private current: ProviderKeys | null = null;
  private readonly listeners = new Set<() => void>();

  accept(value: unknown): void {
    const next = parseProviderKeys(value);
    if (next === null) return;
    if (this.current !== null && CLOUD_PROVIDERS.every((id) => this.current?.[id] === next[id])) {
      return;
    }
    this.current = next;
    for (const listener of this.listeners) listener();
  }

  state(): ProviderKeys | null {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/**
 * Mirrors the backend's rule (cloud_models.rs `set_key`): trimmed, no space or control inside,
 * short enough for the keychain.
 */
export function keyProblem(value: string): "empty" | "spaces" | "long" | null {
  const key = value.trim();
  if (key === "") return "empty";
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(key)) return "spaces";
  // JavaScript strings count UTF-16 units, as the keychain limit does.
  if (key.length > MAX_KEY_UNITS) return "long";
  return null;
}

/**
 * The provider whose key a start missed, read from the backend's error (start_model.rs
 * `ModelError::NoKey`); `null` for any other error.
 */
export function missingKeyProvider(message: string): CloudProviderId | null {
  const match = /No (\S+) key is stored;/.exec(message);
  const name = match?.[1];
  return CLOUD_PROVIDERS.find((id) => PROVIDER_NAMES[id] === name) ?? null;
}

/**
 * The notice a session shows when its start failed: for a missing cloud key (Hangar's or the
 * program's own, start_model.rs `NoOwnKey`), a local server the
 * program cannot reach at its set address, one it no longer runs against or one that lost the chosen
 * model a sentence that says what to do, for anything else the backend's reason.
 */
export function startProblem(error: string, t: Translate): string {
  const provider = missingKeyProvider(error);
  if (provider !== null) {
    return t("terminal.cloudKeyMissing", { provider: PROVIDER_NAMES[provider] });
  }
  const own = / has no (\S+) key of its own; store one in (.+)$/.exec(error);
  if (own?.[1] !== undefined && own[2] !== undefined) {
    return t("terminal.ownKeyMissing", { provider: own[1], program: own[2] });
  }
  // Unsloth's key is a local server's (start_model.rs `KeyOwner::Local`), also named by `NoKey`.
  if (/^No Unsloth key is stored;/.test(error)) {
    return t("localLlm.hint.keyMissing", { name: "Unsloth" });
  }
  if (/^The Unsloth key was entered for another address;/.test(error)) {
    return t("localLlm.hint.keyAddress", { name: "Unsloth" });
  }
  return (
    defaultAddressProblem(error, t) ??
    keyNeededProblem(error, t) ??
    keyRefusedProblem(error, t) ??
    localGoneProblem(error, t) ??
    modelHoldProblem(error, t) ??
    modelGoneProblem(error, t) ??
    modelUncheckedProblem(error, t) ??
    t("terminal.startFailed", { error })
  );
}
