// Model presets of a program row in "New session": "Fast and cheap", "Thorough" and "Local and
// private" pick a model and effort with one click; afterwards the session is changed like any
// other (/model in the program). The presets are data (modelPresets.json): per program the
// models and efforts to prefer, in order. A preset is only offered when the program really has
// what it names right now, so nothing here can start a model that is not on the menu: the pick is
// always one of the entries `modelSections` already lists (localLlm.ts). The local preset names
// no model: it takes the first model a running local server holds (a loaded one first), never a
// cloud provider.

import data from "./modelPresets.json";

import type { SessionModel } from "./api";
import type { MessageKey } from "./i18n";
import { LOCAL_SERVERS, type ModelEntry, type ModelSection } from "./localLlm";

/** The presets the window can name; an id in the data that is not here is ignored. */
export const PRESET_NAMES: Readonly<Record<string, MessageKey>> = {
  fast: "preset.fast",
  thorough: "preset.thorough",
  local: "preset.local",
};

interface ProgramPreference {
  /** Model ids to try in order. */
  models: readonly string[];
  /** Efforts to try in order; the first one the model offers is used, none: the program's own. */
  efforts: readonly string[];
}

interface PresetDefinition {
  id: string;
  /** Per program id; missing: the preset has nothing for provider models. Never set for `local`. */
  programs: ReadonlyMap<string, ProgramPreference>;
}

/** A preset that can start now. */
export interface ModelPreset {
  id: string;
  nameKey: MessageKey;
  model: SessionModel;
  /** The model's shown name, for the row's detail. */
  modelLabel: string;
}

function field(value: object, name: string): unknown {
  return Reflect.get(value, name);
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const items: readonly unknown[] = value;
  return items.filter((item): item is string => typeof item === "string");
}

/** The data checked: unknown shapes and ids are dropped, not trusted. */
export function parsePresets(value: unknown): PresetDefinition[] {
  if (typeof value !== "object" || value === null) return [];
  const list: unknown = field(value, "presets");
  if (!Array.isArray(list)) return [];
  const items: readonly unknown[] = list;
  const result: PresetDefinition[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const id = field(item, "id");
    if (typeof id !== "string" || !(id in PRESET_NAMES)) continue;
    const programs = new Map<string, ProgramPreference>();
    const raw: unknown = field(item, "programs");
    if (typeof raw === "object" && raw !== null) {
      for (const program of Object.keys(raw)) {
        const preference: unknown = field(raw, program);
        if (typeof preference !== "object" || preference === null) continue;
        const models = strings(field(preference, "models"));
        if (models.length === 0) continue;
        programs.set(program, { models, efforts: strings(field(preference, "efforts")) });
      }
    }
    result.push({ id, programs });
  }
  return result;
}

const DEFINITIONS = parsePresets(data);

function providerPick(
  entries: readonly ModelEntry[],
  preference: ProgramPreference,
): { model: SessionModel; label: string } | null {
  for (const id of preference.models) {
    const entry = entries.find((candidate) => candidate.model.id === id);
    if (entry === undefined) continue;
    const effort = preference.efforts.find((level) => entry.efforts.includes(level));
    return {
      model: effort === undefined ? entry.model : { ...entry.model, effort },
      label: entry.label,
    };
  }
  return null;
}

function localPick(sections: readonly ModelSection[]): ModelEntry | null {
  for (const section of sections) {
    if (!LOCAL_SERVERS.some((id) => id === section.source)) continue;
    // An embedding model cannot chat; the name is the only sign the servers' lists give.
    const chat = section.entries.filter((candidate) => !/embed/i.test(candidate.model.id));
    const entry = chat.find((candidate) => candidate.loaded) ?? chat[0];
    if (entry !== undefined) return entry;
  }
  return null;
}

/**
 * The presets a program row can offer now, in the data's order. Provider presets need the
 * program's own models (as `modelSections` lists them), the local one a running server with a
 * model. Fewer than two models in all: none, a preset would only repeat the one entry.
 */
export function modelPresets(programId: string, sections: readonly ModelSection[]): ModelPreset[] {
  if (sections.reduce((count, section) => count + section.entries.length, 0) < 2) return [];
  const own = sections.find((section) => section.source === "provider")?.entries ?? [];
  const presets: ModelPreset[] = [];
  for (const definition of DEFINITIONS) {
    const nameKey = PRESET_NAMES[definition.id];
    if (nameKey === undefined) continue;
    if (definition.id === "local") {
      const entry = localPick(sections);
      if (entry !== null) {
        presets.push({ id: definition.id, nameKey, model: entry.model, modelLabel: entry.label });
      }
      continue;
    }
    const preference = definition.programs.get(programId);
    const pick = preference === undefined ? null : providerPick(own, preference);
    if (pick !== null) {
      presets.push({ id: definition.id, nameKey, model: pick.model, modelLabel: pick.label });
    }
  }
  return presets;
}
