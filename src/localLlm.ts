// Models per start and the local model servers (ADR 0022): which models a program offers, whether
// Ollama, LM Studio, Llama, Strata, Unsloth and Magnitude run on this computer and which models they
// hold, what the top bar says about them and which sections the start menu shows. Pure: the backend probes the servers
// (`local_llm.rs`), the window only reads its answer (useLocalLlm.ts).

import type {
  CloudProviderId,
  LocalServerId,
  ModelSource,
  Profile,
  ProfileModel,
  SessionInfo,
  SessionModel,
} from "./api";
import {
  isCloudProvider,
  profileRemoteEfforts,
  profileRemoteSources,
  PROVIDER_NAMES,
  type ProviderKeys,
  type RecentModels,
  type TopLists,
  type TopModels,
} from "./cloudModels";
import type { MessageKey, Translate } from "./i18n";
import { modelFileName } from "./localServers";

/** The servers in the order the top bar and the start menu show them. */
export const LOCAL_SERVERS: readonly LocalServerId[] = [
  "ollama",
  "lmstudio",
  "llamaapp",
  "strata",
  "unsloth",
  "magnitude",
];

/** The programs that can download a model from Hugging Face by themselves (modelHub.ts). */
export type InstallServer = "ollama" | "lmstudio" | "magnitude";

export function isInstallServer(id: LocalServerId): id is InstallServer {
  return id === "ollama" || id === "lmstudio" || id === "magnitude";
}

/**
 * The server when Hangar can download a model into it right now. One on another computer cannot
 * take a model from here (the traffic light judges this one), and Magnitude also needs its
 * command line tool.
 */
export function installTarget(id: LocalServerId, server: LocalServer): InstallServer | undefined {
  return isInstallServer(id) &&
    server.running &&
    server.custom !== true &&
    (id !== "magnitude" || server.installs === true)
    ? id
    : undefined;
}

/** The prefix of the models Ollama pulled from Hugging Face: the ones Hangar may remove. */
export const OLLAMA_HF_PREFIX = "hf.co/";

/**
 * Whether the name alone makes a model removable: one Ollama pulled from Hugging Face.
 * Magnitude's are marked by the backend ([`LocalModel.removable`]); LM Studio has none.
 */
export function removableModel(server: LocalServerId, id: string): boolean {
  return (
    server === "ollama" && id.startsWith(OLLAMA_HF_PREFIX) && id.length > OLLAMA_HF_PREFIX.length
  );
}

/** Product names; not translated. */
export const SERVER_NAMES: Readonly<Record<LocalServerId, string>> = {
  ollama: "Ollama",
  lmstudio: "LM Studio",
  // "llama.app" says which Llama is meant: the desktop app, not one of the Llama models.
  llamaapp: "Llama (llama.app)",
  strata: "Strata",
  unsloth: "Unsloth",
  magnitude: "Magnitude",
};

/** The stops of the traffic light next to a local model (model_fit.rs); `unknown`: no statement. */
export type FitLevel = "green" | "yellow" | "red" | "unknown";

/** Where a model lies, in bytes: video memory, main memory and the drive. Never all zero. */
export interface MemorySplit {
  vram: number;
  ram: number;
  disk: number;
}

/** Where a loaded model lies right now, as its server reports it. */
export interface LoadedMemory extends MemorySplit {
  context?: number;
}

/**
 * Whether a local model runs on this computer, as the backend estimated it: what it needs, the
 * video memory (VRAM) and the main memory (RAM) in bytes. Numbers are missing for `unknown`.
 */
export interface ModelFit {
  level: FitLevel;
  need?: number;
  vram?: number;
  ram?: number;
  /** Shared memory (Apple Silicon): `vram` is the GPU's share, there is no yellow. */
  unified?: true;
  /** Where the model would lie once loaded: an estimate; missing when nothing can be said. */
  split?: MemorySplit;
}

export const UNKNOWN_FIT: ModelFit = { level: "unknown" };

export interface LocalModel {
  id: string;
  label: string;
  /** A download of Magnitude's own, which it can delete again. */
  removable?: true;
  /** In memory right now, so it answers without a wait. */
  loaded: boolean;
  /** The size on disk in bytes, as the server reports it; missing when it does not. */
  size?: number;
  /** Missing: no statement (an older backend, or no size and hardware known). */
  fit?: ModelFit;
  /** Only while loaded, and only when the server reports it. */
  memory?: LoadedMemory;
}

/**
 * Why a server that is not running is more than "off" (Rust `Hint`): its program runs but the
 * server does not answer, or it was found and wants a key that is missing or was refused.
 */
export type ServerHint = "appOnly" | "keyMissing" | "keyRejected" | "keyAddress";

function isHint(value: unknown): value is ServerHint {
  return (
    value === "appOnly" ||
    value === "keyMissing" ||
    value === "keyRejected" ||
    value === "keyAddress"
  );
}

export interface LocalServer {
  running: boolean;
  models: LocalModel[];
  /** Only while the server is not running: what to say instead of "off". */
  hint?: ServerHint;
  /** The server does not run and Hangar can start it (local_start.rs). */
  startable?: true;
  /** Magnitude only: Hangar can download models through its command line tool. */
  installs?: true;
  /** The server's app is installed on this computer and Hangar can open it. */
  app?: true;
  /** A key is stored for the server (required for Unsloth, optional for the rest), never the key. */
  keyStored?: true;
  /**
   * The server answers only with its key: a program whose entry passes none (`localKeyless`) is
   * not offered for it.
   */
  keyNeeded?: true;
  /**
   * Settings name another address than the default (Settings > Providers); programs that reach
   * the server only at its default are not offered then. Missing: the default.
   */
  custom?: true;
}

export type LocalLlmState = Readonly<Record<LocalServerId, LocalServer>>;

/** As the backend bounds them (ADR 0022). */
const MAX_MODELS = 200;
const MAX_ID_CHARS = 160;
const MODEL_ID = /^[A-Za-z0-9._:/@+[\]-]+$/;

/** A reasoning effort as the backend accepts it (start_model.rs `valid_effort`). */
const EFFORT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function validEffort(value: unknown): value is string {
  return typeof value === "string" && EFFORT_ID.test(value);
}

/** The efforts the window names in its own words; any other is shown as the program names it. */
const EFFORT_TEXTS: ReadonlyMap<string, MessageKey> = new Map([
  ["low", "effort.low"],
  ["medium", "effort.medium"],
  ["high", "effort.high"],
  ["xhigh", "effort.xhigh"],
  ["max", "effort.max"],
  ["ultra", "effort.ultra"],
]);

/** "Hoch" for `high`; an effort Hangar has no word for reads as its id. */
export function effortLabel(effort: string, t: Translate): string {
  const key = EFFORT_TEXTS.get(effort);
  return key === undefined ? effort : t(key);
}

/** A model id as the backend accepts it: 1 to 160 safe characters, no leading `-`. */
export function validModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_CHARS &&
    !value.startsWith("-") &&
    MODEL_ID.test(value)
  );
}

function isServerId(value: unknown): value is LocalServerId {
  return LOCAL_SERVERS.some((id) => id === value);
}

function isSource(value: unknown): value is ModelSource {
  return value === "provider" || isServerId(value) || isCloudProvider(value);
}

/** The name a local server or cloud provider goes by; not translated. */
function sourceName(source: Exclude<ModelSource, "provider">): string {
  return isServerId(source) ? SERVER_NAMES[source] : PROVIDER_NAMES[source];
}

/** A byte count from the backend: a whole number, 0 only where the caller allows it. */
function bytes(value: unknown, zero = false): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    (value > 0 || (zero && value === 0))
    ? value
    : undefined;
}

/**
 * The traffic light as the backend sent it. A stop without its numbers (the tooltip names them) or
 * anything unclear is `unknown`, never a guess. 0 is a real figure for the video memory: no
 * graphics card was found.
 */
export function parseFit(value: unknown): ModelFit {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return UNKNOWN_FIT;
  const level = field(value, "level");
  const need = bytes(field(value, "need"));
  const vram = bytes(field(value, "vram"), true);
  const ram = bytes(field(value, "ram"));
  if (level !== "green" && level !== "yellow" && level !== "red") return UNKNOWN_FIT;
  if (need === undefined || vram === undefined || ram === undefined) {
    // Too big stays too big: Magnitude may say so without naming the need.
    return level === "red"
      ? {
          level,
          ...(need === undefined ? {} : { need }),
          ...(vram === undefined ? {} : { vram }),
          ...(ram === undefined ? {} : { ram }),
        }
      : UNKNOWN_FIT;
  }
  const split = parseSplit(field(value, "split"));
  return {
    level,
    need,
    vram,
    ram,
    ...(field(value, "unified") === true ? { unified: true as const } : {}),
    ...(split === undefined ? {} : { split }),
  };
}

/** A split as the backend sent it; one figure missing or wrong, or nothing at all, is no split. */
export function parseSplit(value: unknown): MemorySplit | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const vram = bytes(field(value, "vram"), true);
  const ram = bytes(field(value, "ram"), true);
  const disk = bytes(field(value, "disk"), true);
  if (vram === undefined || ram === undefined || disk === undefined) return undefined;
  return vram + ram + disk > 0 ? { vram, ram, disk } : undefined;
}

function parseMemory(value: unknown): LoadedMemory | undefined {
  const split = parseSplit(value);
  if (split === undefined || typeof value !== "object" || value === null) return split;
  const context = bytes(field(value, "context"));
  return context === undefined ? split : { ...split, context };
}

function field(value: object, name: string): unknown {
  return Reflect.get(value, name);
}

/** A shown name: trimmed, at most 160 characters; `fallback` when there is none. */
function labelOf(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  return text === "" ? fallback : Array.from(text).slice(0, MAX_ID_CHARS).join("");
}

/**
 * A session's model choice as the backend stores it; anything else is `null`. An effort that is
 * not valid costs only the effort, as in the backend (`start_model::lenient_stored`).
 */
export function parseSessionModel(value: unknown): SessionModel | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const source = field(value, "source");
  const id = field(value, "id");
  if (!isSource(source) || !validModelId(id)) return null;
  const effort = field(value, "effort");
  return validEffort(effort) ? { source, id, effort } : { source, id };
}

function parseServer(value: unknown): LocalServer | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const running = field(value, "running");
  const list = field(value, "models");
  if (typeof running !== "boolean") return null;
  const models: LocalModel[] = [];
  const seen = new Set<string>();
  if (running && Array.isArray(list)) {
    const items: readonly unknown[] = list;
    for (const item of items) {
      if (models.length >= MAX_MODELS) break;
      if (typeof item !== "object" || item === null) continue;
      const id = field(item, "id");
      if (!validModelId(id) || seen.has(id)) continue;
      seen.add(id);
      const fit = parseFit(field(item, "fit"));
      const size = bytes(field(item, "size"));
      const loaded = field(item, "loaded") === true;
      // A model that is not loaded lies nowhere, whatever a stale answer says.
      const memory = loaded ? parseMemory(field(item, "memory")) : undefined;
      models.push({
        id,
        label: labelOf(field(item, "label"), id),
        loaded,
        ...(field(item, "removable") === true ? { removable: true as const } : {}),
        ...(size === undefined ? {} : { size }),
        // No stop is the same as none sent: the model then reads as "size unknown".
        ...(fit.level === "unknown" ? {} : { fit }),
        ...(memory === undefined ? {} : { memory }),
      });
    }
  }
  const hint = field(value, "hint");
  const shownHint = !running && isHint(hint) ? hint : undefined;
  return {
    running,
    models,
    ...(field(value, "custom") === true ? { custom: true as const } : {}),
    ...(shownHint === undefined ? {} : { hint: shownHint }),
    // A server that only wants its key answers: there is nothing to start.
    ...(!running &&
    (shownHint === undefined || shownHint === "appOnly") &&
    field(value, "startable") === true
      ? { startable: true as const }
      : {}),
    ...(field(value, "installs") === true ? { installs: true as const } : {}),
    ...(field(value, "app") === true ? { app: true as const } : {}),
    ...(field(value, "keyStored") === true ? { keyStored: true as const } : {}),
    ...(field(value, "keyNeeded") === true ? { keyNeeded: true as const } : {}),
  };
}

/**
 * The answer of `local_llm_status` and the payload of `local-llm-changed`. A malformed server
 * counts as off; `null` only when the value is no state at all. Broken models are dropped, not the
 * server, and a server that is off holds no models.
 */
export function parseLocalLlmState(value: unknown): LocalLlmState | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const off: LocalServer = { running: false, models: [] };
  const ollama = parseServer(field(value, "ollama"));
  const lmstudio = parseServer(field(value, "lmstudio"));
  // A state from before a server existed lacks its key: that server counts as off.
  const llamaapp = parseServer(field(value, "llamaapp"));
  const strata = parseServer(field(value, "strata"));
  const unsloth = parseServer(field(value, "unsloth"));
  const magnitude = parseServer(field(value, "magnitude"));
  if (
    ollama === null &&
    lmstudio === null &&
    llamaapp === null &&
    strata === null &&
    unsloth === null &&
    magnitude === null
  ) {
    return null;
  }
  return {
    ollama: ollama ?? off,
    lmstudio: lmstudio ?? off,
    llamaapp: llamaapp ?? off,
    strata: strata ?? off,
    unsloth: unsloth ?? off,
    magnitude: magnitude ?? off,
  };
}

function sameSplit(a: LoadedMemory | undefined, b: LoadedMemory | undefined): boolean {
  return (
    a?.vram === b?.vram && a?.ram === b?.ram && a?.disk === b?.disk && a?.context === b?.context
  );
}

function sameFit(a: ModelFit | undefined, b: ModelFit | undefined): boolean {
  const left = a ?? UNKNOWN_FIT;
  const right = b ?? UNKNOWN_FIT;
  return (
    left.level === right.level &&
    left.need === right.need &&
    left.vram === right.vram &&
    left.ram === right.ram &&
    left.unified === right.unified &&
    sameSplit(left.split, right.split)
  );
}

function sameServer(a: LocalServer, b: LocalServer): boolean {
  return (
    a.running === b.running &&
    a.custom === b.custom &&
    a.hint === b.hint &&
    a.startable === b.startable &&
    a.installs === b.installs &&
    a.app === b.app &&
    a.keyStored === b.keyStored &&
    a.keyNeeded === b.keyNeeded &&
    a.models.length === b.models.length &&
    a.models.every((model, index) => {
      const other = b.models[index];
      return (
        other !== undefined &&
        model.id === other.id &&
        model.label === other.label &&
        model.loaded === other.loaded &&
        model.removable === other.removable &&
        model.size === other.size &&
        sameFit(model.fit, other.fit) &&
        sameSplit(model.memory, other.memory)
      );
    })
  );
}

export function sameLocalLlmState(a: LocalLlmState | null, b: LocalLlmState | null): boolean {
  if (a === null || b === null) return a === b;
  return LOCAL_SERVERS.every((id) => sameServer(a[id], b[id]));
}

/**
 * Holds the last state the backend sent; `null` until the first answer (outside Tauri for good),
 * so the top bar shows nothing rather than a guess. Listeners hear only real changes.
 */
export class LocalLlmStore {
  private current: LocalLlmState | null = null;
  private readonly listeners = new Set<() => void>();

  /** Takes a backend value; malformed values and unchanged states are ignored. */
  accept(value: unknown): void {
    const next = parseLocalLlmState(value);
    if (next === null || sameLocalLlmState(this.current, next)) return;
    this.current = next;
    for (const listener of this.listeners) listener();
  }

  state(): LocalLlmState | null {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** As the backend bounds them (start_model.rs `MAX_EFFORTS`). */
const MAX_EFFORTS = 12;

/** A model's efforts, valid and each once, and its default when that is one of them. */
function effortsOf(item: object): Pick<ProfileModel, "efforts" | "defaultEffort"> {
  const list = field(item, "efforts");
  if (!Array.isArray(list)) return {};
  const values: readonly unknown[] = list;
  const efforts: string[] = [];
  for (const value of values) {
    if (efforts.length >= MAX_EFFORTS) break;
    if (validEffort(value) && !efforts.includes(value)) efforts.push(value);
  }
  if (efforts.length === 0) return {};
  const fallback = field(item, "defaultEffort");
  return validEffort(fallback) && efforts.includes(fallback)
    ? { efforts, defaultEffort: fallback }
    : { efforts };
}

/** The program's vendor models, checked: valid ids, each once, a label to show, their efforts. */
export function profileModels(profile: Pick<Profile, "models">): ProfileModel[] {
  const list: unknown = profile.models;
  if (!Array.isArray(list)) return [];
  const items: readonly unknown[] = list;
  const models: ProfileModel[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const id = field(item, "id");
    if (!validModelId(id) || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: labelOf(field(item, "label"), id), ...effortsOf(item) });
  }
  return models;
}

/** The local servers the program can run against, in the top bar's order. */
export function profileLocalSources(profile: Pick<Profile, "localSources">): LocalServerId[] {
  const list: unknown = profile.localSources;
  if (!Array.isArray(list)) return [];
  const items: readonly unknown[] = list;
  return LOCAL_SERVERS.filter((id) => items.includes(id));
}

/**
 * The local servers the program can use right now: its `localSources`, without those it reaches
 * only at their default address while Settings name another one for them, and without those that
 * answer only with their key while the program passes none (`localKeyless`): only what works.
 */
function usableLocalSources(
  profile: Pick<Profile, "localSources" | "localDefaultOnly" | "localKeyless">,
  local: LocalLlmState,
): LocalServerId[] {
  const fixed: unknown = profile.localDefaultOnly;
  const defaultOnly: readonly unknown[] = Array.isArray(fixed) ? fixed : [];
  const passive: unknown = profile.localKeyless;
  const keyless: readonly unknown[] = Array.isArray(passive) ? passive : [];
  return profileLocalSources(profile).filter(
    (id) =>
      (local[id].custom !== true || !defaultOnly.includes(id)) &&
      (local[id].keyNeeded !== true || !keyless.includes(id)),
  );
}

/**
 * The friendly sentence for a server that is not running but has a hint, with what to do about
 * it: "LM Studio runs, but its server is off. Turn it on in LM Studio under Developer ...";
 * `null` without a hint. `withStart`: the place has a "Start server" button (the menu, Settings),
 * so the sentence may say it can be started there; a tooltip has none and must not promise it.
 */
export function hintText(
  id: LocalServerId,
  server: LocalServer,
  t: Translate,
  withStart = false,
): string | null {
  const name = SERVER_NAMES[id];
  switch (server.hint) {
    case "keyMissing":
      return t("localLlm.hint.keyMissing", { name });
    case "keyRejected":
      return t("localLlm.hint.keyRejected", { name });
    case "keyAddress":
      return t("localLlm.hint.keyAddress", { name });
    case "appOnly":
      if (id === "strata") return t("localLlm.hint.noModel", { name });
      if (id === "lmstudio") {
        return t(
          withStart && server.startable === true
            ? "localLlm.hint.startable"
            : "localLlm.hint.lmstudio",
          {
            name,
          },
        );
      }
      return t("localLlm.hint.appOnly", { name });
    default:
      return null;
  }
}

/**
 * Whether the server answers, with its models or with a question for its key (as the backend
 * judges a start, `answers` in commands.rs).
 */
export function serverAnswers(server: LocalServer): boolean {
  return server.running || (server.hint !== undefined && server.hint !== "appOnly");
}

/** What to say after a start that did not work; only LM Studio's app has a switch to name. */
export function startFailedText(id: LocalServerId, t: Translate): string {
  return t(id === "lmstudio" ? "localLlm.startFailedLmstudio" : "localLlm.startFailed", {
    name: SERVER_NAMES[id],
  });
}

/** "Ollama runs · 4 models" / "Ollama is off": the badge's tooltip and accessible name. */
export function serverText(id: LocalServerId, server: LocalServer, t: Translate): string {
  const name = SERVER_NAMES[id];
  if (!server.running) return hintText(id, server, t) ?? t("localLlm.off", { name });
  const count = server.models.length;
  const models =
    count === 0
      ? t("localLlm.noModels")
      : count === 1
        ? t("localLlm.oneModel")
        : t("localLlm.models", { count });
  return `${t("localLlm.on", { name })} · ${models}`;
}

export interface ModelEntry {
  model: SessionModel;
  label: string;
  loaded: boolean;
  /** A local model's size on disk in bytes, when its server reports it. */
  size?: number;
  /** A local model's traffic light; only local models have one. */
  fit?: ModelFit;
  /** Where a loaded local model lies, when its server reports it. */
  memory?: LoadedMemory;
  /** Its server has an address of its own: this computer's light may not be about it. */
  custom?: true;
  /** A model Hangar can remove again (Ollama from Hugging Face, Magnitude's own download). */
  removable?: true;
  /** The reasoning efforts a start can pick; empty: the model opens no submenu. */
  efforts: readonly string[];
  /** The effort the program uses on its own, when it says so. */
  defaultEffort: string | null;
}

export interface ModelSection {
  source: ModelSource;
  /** The program's name for its own models, else the server's or provider's name. */
  heading: string;
  entries: ModelEntry[];
  /** How many models the source holds, when the filter shows only some of them. */
  total?: number;
  /** A local server with an address of its own in Settings: maybe not on this computer. */
  custom?: true;
  /** A running Ollama or LM Studio on this computer: "Add model …" follows its models. */
  add?: InstallServer;
  /**
   * A server that is not running but has a hint (its program runs without it, or a key is
   * missing): the section holds no models, only the hint in the menu.
   */
  hint?: { server: LocalServerId; state: LocalServer };
  /** A limit of the program's starts with this section's models; the menu says it once. */
  note?: "isolated_start" | "own_key";
  /** A cloud provider with a key: "Search model …" follows the models picked last. */
  search?: boolean;
  /**
   * A cloud provider's top models, in rank order, offered in a submenu after the models picked
   * last; `list` says where they come from and as of when.
   */
  top?: { list: TopModels; entries: ModelEntry[] };
}

/**
 * What the menu knows about the cloud providers: stored keys, the models picked last and the top
 * models.
 */
export interface CloudMenuState {
  keys: ProviderKeys | null;
  recent: RecentModels;
  top?: TopLists;
}

/**
 * How a local model reads in the menu. Magnitude names a model without its quantization, so two
 * files of one model would look the same, and its ids are whole paths
 * ("hf:org/repo/Qwen3-Q4_K_M.gguf"): there the file name tells them apart. The other servers' own
 * names stay.
 */
export function localModelLabel(
  server: LocalServerId,
  model: LocalModel,
  all: readonly LocalModel[],
): string {
  if (server !== "magnitude") return model.label;
  const alone = (name: (other: LocalModel) => string) =>
    all.every((other) => other.id === model.id || name(other) !== name(model));
  if (model.label !== model.id && alone((other) => other.label)) return model.label;
  // The same file name from two repositories: only the whole id tells them apart.
  return alone((other) => modelFileName(other.id)) ? modelFileName(model.id) : model.id;
}

/**
 * What the "›" menu of a program row offers: the vendor's models first (headed by the program's
 * name), then each local server the program can use that runs and holds models, then each cloud
 * provider the program can use whose key is stored: its models picked last (with their reasoning
 * efforts where the model and the program take them), its top models once there is a list, and
 * the search. Without a key no cloud
 * section shows at all; the way in is Settings > Providers (ADR 0038). A local section without
 * entries is left out unless its server can take a model ("Add model …"); empty means the row
 * gets no "›". A server that does not run but has a hint ("LM Studio runs, but its server is off")
 * gets a section with that hint instead of models.
 */
export function modelSections(
  profile: Pick<
    Profile,
    | "name"
    | "models"
    | "localSources"
    | "localDefaultOnly"
    | "localKeyless"
    | "localNote"
    | "remoteSources"
    | "remoteNote"
    | "remoteEfforts"
  >,
  local: LocalLlmState | null,
  cloud: CloudMenuState | null = null,
): ModelSection[] {
  const sections: ModelSection[] = [];
  const own = profileModels(profile);
  if (own.length > 0) {
    sections.push({
      source: "provider",
      heading: profile.name,
      entries: own.map((model) => ({
        model: { source: "provider", id: model.id },
        label: model.label,
        loaded: false,
        efforts: model.efforts ?? [],
        defaultEffort: model.defaultEffort ?? null,
      })),
    });
  }
  for (const id of local === null ? [] : usableLocalSources(profile, local)) {
    const server = local?.[id];
    if (server === undefined) continue;
    const custom = server.custom === true ? { custom: true as const } : {};
    if (!server.running) {
      // Not running, but more than "off": the menu says so and what to do (hintText).
      if (server.hint !== undefined) {
        sections.push({
          source: id,
          heading: SERVER_NAMES[id],
          entries: [],
          ...custom,
          hint: { server: id, state: server },
        });
      }
      continue;
    }
    const add = installTarget(id, server);
    if (server.models.length === 0 && add === undefined) continue;
    sections.push({
      source: id,
      heading: SERVER_NAMES[id],
      entries: server.models.map((model) => ({
        model: { source: id, id: model.id },
        label: localModelLabel(id, model, server.models),
        loaded: model.loaded,
        ...(model.size === undefined ? {} : { size: model.size }),
        fit: model.fit ?? UNKNOWN_FIT,
        ...custom,
        ...(model.memory === undefined ? {} : { memory: model.memory }),
        ...(removableModel(id, model.id) || (id === "magnitude" && model.removable)
          ? { removable: true as const }
          : {}),
        efforts: [],
        defaultEffort: null,
      })),
      ...custom,
      ...(add === undefined ? {} : { add }),
      ...(profile.localNote === "isolated_start" ? { note: profile.localNote } : {}),
    });
  }
  // Unknown keys (no answer yet): nothing, rather than a guess.
  const keys = cloud?.keys ?? null;
  if (cloud === null || keys === null) return sections;
  const remoteEfforts = profileRemoteEfforts(profile);
  for (const id of profileRemoteSources(profile)) {
    if (!keys[id]) continue;
    sections.push({
      source: id,
      heading: PROVIDER_NAMES[id],
      entries: cloud.recent[id].map((model) => {
        const efforts = model.reasoning ? remoteEfforts : [];
        // The effort it was started with last time, while the program still offers it.
        const effort =
          model.effort !== undefined && efforts.includes(model.effort) ? model.effort : null;
        return {
          model:
            effort === null ? { source: id, id: model.id } : { source: id, id: model.id, effort },
          label: model.label,
          loaded: false,
          efforts,
          defaultEffort: null,
        };
      }),
      search: true,
      ...(profile.remoteNote === "own_key" ? { note: profile.remoteNote } : {}),
      ...topOf(cloud.top?.[id] ?? null, id, remoteEfforts),
    });
  }
  return sections;
}

/**
 * A cloud section's top models as entries: a click starts with the program's own effort, each
 * level sits in its submenu where the model reasons and the program takes efforts.
 */
function topOf(
  list: TopModels | null,
  source: CloudProviderId,
  remoteEfforts: readonly string[],
): Pick<ModelSection, "top"> {
  if (list === null || list.models.length === 0) return {};
  return {
    top: {
      list,
      entries: list.models.map((model) => ({
        model: { source, id: model.id },
        label: model.label,
        loaded: false,
        efforts: model.reasoning ? remoteEfforts : [],
        defaultEffort: null,
      })),
    },
  };
}

/** " · Hoch" for a choice with an effort, else nothing. */
function effortSuffix(model: SessionModel, t: Translate): string {
  return model.effort === undefined ? "" : ` · ${effortLabel(model.effort, t)}`;
}

/**
 * How a session's model reads in its peek: "Model: Opus 5.5" for a vendor model (its label when
 * the program still lists it), "Model: Opus 5.5 · High" with an effort, "Model: qwen3:8b ·
 * Ollama" for a local one, "Model: qwen/qwen3-coder · OpenRouter" for a cloud one. `null` without
 * a choice.
 */
export function modelNote(
  model: SessionModel | null | undefined,
  profile: Pick<Profile, "models"> | undefined,
  t: Translate,
): string | null {
  if (model === null || model === undefined) return null;
  if (model.source === "provider") {
    const label =
      (profile === undefined ? undefined : profileModels(profile).find((m) => m.id === model.id))
        ?.label ?? model.id;
    return t("model.note", { model: label + effortSuffix(model, t) });
  }
  return t("model.note", { model: `${model.id} · ${sourceName(model.source)}` });
}

/** Longest model name a badge shows; a longer one is cut at its end. */
const BADGE_CHARS = 22;

/**
 * The short text of a session's model badge: a vendor model's label ("Opus 5.5"), a local
 * model's own name without the folders before it and the file ending ("hf.co/org/Qwen3-Coder:Q4"
 * reads "Qwen3-Coder:Q4"), cut to [`BADGE_CHARS`]. A chosen effort follows the cut name, so it always
 * shows ("Opus · Hoch"). The full name stays in the tooltip (`modelNote`). `null` without a
 * choice.
 */
export function modelBadge(
  model: SessionModel | null | undefined,
  profile: Pick<Profile, "models"> | undefined,
  t: Translate,
): string | null {
  if (model === null || model === undefined) return null;
  const text =
    model.source === "provider"
      ? ((profile === undefined ? undefined : profileModels(profile).find((m) => m.id === model.id))
          ?.label ?? model.id)
      : modelFileName(model.id);
  // Model ids are ASCII by their rule (`validModelId`), labels come from the catalog.
  const name = text.length <= BADGE_CHARS ? text : `${text.slice(0, BADGE_CHARS - 1)}…`;
  return name + effortSuffix(model, t);
}

/**
 * The name of a model the transcript showed, for display: the program's own label for an id it
 * lists, "Opus 5.5" for `claude-opus-5-5` (a date suffix and the `[1m]` mark dropped), else the
 * id itself.
 */
export function seenModelName(id: string, profile: Pick<Profile, "models"> | undefined): string {
  const listed =
    profile === undefined ? undefined : profileModels(profile).find((m) => m.id === id);
  if (listed !== undefined) return listed.label;
  const claude = CLAUDE_MODEL.exec(id);
  if (claude !== null) {
    const [, family = "", major = "", minor] = claude;
    const name = family.charAt(0).toUpperCase() + family.slice(1);
    return `${name} ${major}${minor === undefined ? "" : `.${minor}`}`;
  }
  return modelFileName(id);
}

/** `claude-opus-5-5`, `claude-sonnet-4-5-20250929`, `claude-opus-5-5[1m]`: family, major, minor. */
const CLAUDE_MODEL =
  /^claude-(fable|mythos|opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/;

/** What a session row, its bar and a recent entry say about the model: a short text and a note. */
export interface ShownModel {
  text: string;
  title: string;
}

/**
 * The model to show for a session: the chosen one (`modelBadge`, `modelNote`, with its effort)
 * first; else the one its transcript showed (`seen`), by its friendly name. `null` when neither
 * is known, which is the case for programs whose model Hangar cannot read.
 */
export function shownModel(
  chosen: SessionModel | null | undefined,
  seen: string | null | undefined,
  profile: Pick<Profile, "models"> | undefined,
  t: Translate,
): ShownModel | null {
  const text = modelBadge(chosen, profile, t);
  if (text !== null) return { text, title: modelNote(chosen, profile, t) ?? text };
  if (seen === null || seen === undefined || !validModelId(seen)) return null;
  const name = seenModelName(seen, profile);
  const short = name.length <= BADGE_CHARS ? name : `${name.slice(0, BADGE_CHARS - 1)}…`;
  return { text: short, title: t("model.note", { model: name }) };
}

/**
 * The session as the backend answered, with the model it really started with. The backend's
 * answer wins, `null` included: a restore whose stored model is gone starts without it, and the
 * session must not keep claiming it. Only an answer without the field (an older backend) keeps
 * the one the window asked for.
 */
export function withModel(info: SessionInfo, asked: SessionModel | null): SessionInfo {
  return { ...info, model: info.model === undefined ? asked : parseSessionModel(info.model) };
}
