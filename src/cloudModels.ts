// Cloud providers as a model source (ADR 0038): whether a provider's key is stored, the
// provider's models for the start menu's search, the models picked last and the search filter.
// Pure: the backend keeps the key in the keychain and fetches the list (`cloud_models.rs`); the
// window only ever learns whether a key is stored.

import type { CloudProviderId, Profile } from "./api";
import type { Translate } from "./i18n";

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
 * The notice a session shows when its start failed: for a missing cloud key a sentence that says
 * what to do, for anything else the backend's reason.
 */
export function startProblem(error: string, t: Translate): string {
  const provider = missingKeyProvider(error);
  return provider === null
    ? t("terminal.startFailed", { error })
    : t("terminal.cloudKeyMissing", { provider: PROVIDER_NAMES[provider] });
}
