// Settings > Providers, the table "Which agent can use which models": reads the catalog's answer
// (Rust `ModelSupport`, model_sources.rs) per program and sorts the rows. The window decides
// nothing about any agent; it only shows what the backend says and falls back to "not checked"
// for anything it does not recognize.

import type { ModelSupport, NoReason, Profile, SourceSupport } from "./api";
import { PROVIDER_NAMES } from "./cloudModels";
import type { MessageKey } from "./i18n";
import { SERVER_NAMES } from "./localLlm";

/** The columns, in the order the start menu lists the sources. */
export const MODEL_SOURCES = [
  "openrouter",
  "ollama",
  "lmstudio",
  "llamaapp",
  "strata",
  "unsloth",
  "magnitude",
] as const;
export type ModelSourceId = (typeof MODEL_SOURCES)[number];

/** Product names; not translated. */
export const SOURCE_NAMES: Readonly<Record<ModelSourceId, string>> = {
  openrouter: PROVIDER_NAMES.openrouter,
  ollama: SERVER_NAMES.ollama,
  lmstudio: SERVER_NAMES.lmstudio,
  llamaapp: SERVER_NAMES.llamaapp,
  strata: SERVER_NAMES.strata,
  unsloth: SERVER_NAMES.unsloth,
  magnitude: SERVER_NAMES.magnitude,
};

/** The text of each reason the catalog can name. */
export const REASON_KEYS: Readonly<Record<NoReason, MessageKey>> = {
  own_models_only: "providers.reason.own_models_only",
  config_file_only: "providers.reason.config_file_only",
  login_required: "providers.reason.login_required",
  no_model_per_start: "providers.reason.no_model_per_start",
  key_as_argument_only: "providers.reason.key_as_argument_only",
  other_protocol: "providers.reason.other_protocol",
  writes_user_settings: "providers.reason.writes_user_settings",
  resume_keeps_model: "providers.reason.resume_keeps_model",
  keeps_first_settings: "providers.reason.keeps_first_settings",
  sub_agents_switch_model: "providers.reason.sub_agents_switch_model",
  needs_newer_version: "providers.reason.needs_newer_version",
};

function isReason(value: unknown): value is NoReason {
  return typeof value === "string" && Object.hasOwn(REASON_KEYS, value);
}

const UNCHECKED: SourceSupport = { state: "unchecked" };

/** One source's answer; anything unknown (an older or newer backend) counts as not checked. */
export function parseSourceSupport(value: unknown): SourceSupport {
  if (typeof value !== "object" || value === null) return UNCHECKED;
  const state: unknown = Reflect.get(value, "state");
  if (state === "yes") return { state: "yes" };
  const reason: unknown = Reflect.get(value, "reason");
  if (state === "no" && isReason(reason)) return { state: "no", reason };
  return UNCHECKED;
}

/** The program's seven answers, or `null` when the catalog does not know the program. */
export function profileModelSupport(profile: {
  readonly modelSupport?: unknown;
}): ModelSupport | null {
  const value: unknown = profile.modelSupport;
  if (typeof value !== "object" || value === null) return null;
  return {
    openrouter: parseSourceSupport(Reflect.get(value, "openrouter")),
    ollama: parseSourceSupport(Reflect.get(value, "ollama")),
    lmstudio: parseSourceSupport(Reflect.get(value, "lmstudio")),
    llamaapp: parseSourceSupport(Reflect.get(value, "llamaapp")),
    strata: parseSourceSupport(Reflect.get(value, "strata")),
    unsloth: parseSourceSupport(Reflect.get(value, "unsloth")),
    magnitude: parseSourceSupport(Reflect.get(value, "magnitude")),
  };
}

export interface SupportRow {
  id: string;
  name: string;
  support: ModelSupport;
}

/**
 * The table's rows in the list's own order: programs found on this machine first, the others
 * apart. Programs the catalog does not know are left out.
 */
export function supportRows(
  profiles: readonly Pick<Profile, "id" | "name" | "installed" | "modelSupport">[],
): { installed: SupportRow[]; other: SupportRow[] } {
  const installed: SupportRow[] = [];
  const other: SupportRow[] = [];
  for (const profile of profiles) {
    const support = profileModelSupport(profile);
    if (support === null) continue;
    (profile.installed ? installed : other).push({ id: profile.id, name: profile.name, support });
  }
  return { installed, other };
}
