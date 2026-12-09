// The skills area (ADR 0039): agent skills found on this computer, the person's groups and the
// tasks an agent can do with them. Pure: the backend scans and switches (skills.rs,
// skill_switch.rs) and keeps the groups (skill_groups.rs); this module checks its answers and
// decides what the window shows. Contract: docs/wiki/pages/syntheses/skills-area.md.

import type { Profile, SkillRef, StartPrompt } from "./api";
import { folderName } from "./folders";

export type SkillScope = "global" | "project" | "plugin";
export type SkillNote =
  "scripts" | "allowedTools" | "hooks" | "noDescription" | "nameMismatch" | "managed";
export type SwitchState = "on" | "off" | "limited";
export type SkillProblemKind =
  "tooLarge" | "notText" | "link" | "unreadable" | "invalidName" | "tooMany";

const SCOPES: readonly SkillScope[] = ["global", "project", "plugin"];
const NOTES: readonly SkillNote[] = [
  "scripts",
  "allowedTools",
  "hooks",
  "noDescription",
  "nameMismatch",
  "managed",
];
const STATES: readonly SwitchState[] = ["on", "off", "limited"];
const PROBLEMS: readonly SkillProblemKind[] = [
  "tooLarge",
  "notText",
  "link",
  "unreadable",
  "invalidName",
  "tooMany",
];

/** Rust `Place`: one folder a skill lies in. */
export interface SkillPlace {
  scope: SkillScope;
  folder: string | null;
  dir: string;
  readers: string[];
  /** The skill's folder here is a link into this other skills folder. */
  link: { folder: string | null; dir: string } | null;
}

export interface SkillOrigin {
  kind: "frontmatter" | "git" | "plugin";
  detail: string | null;
}

export interface SkillSwitchInfo {
  program: string;
  state: SwitchState;
}

/** Claude Code's own count, read from its file. */
export interface SkillUsage {
  count: number;
  lastUsedAt: number;
}

/** Rust `Skill`. */
export interface Skill {
  name: string;
  description: string;
  places: SkillPlace[];
  readers: string[];
  notes: SkillNote[];
  differs: boolean;
  managed: boolean;
  origin: SkillOrigin | null;
  switches: SkillSwitchInfo[];
  usage: SkillUsage | null;
}

export interface SkillProblem {
  scope: SkillScope;
  folder: string | null;
  dir: string;
  entry: string;
  problem: SkillProblemKind;
}

/** Rust `Group`: the person's own order, kept by Hangar. */
export interface SkillGroup {
  id: string;
  name: string;
  skills: string[];
}

export interface SkillsData {
  skills: Skill[];
  problems: SkillProblem[];
  groups: SkillGroup[];
  /** The groups file was damaged: the next save sets it aside. */
  groupsDamaged: boolean;
}

export const EMPTY_SKILLS: SkillsData = {
  skills: [],
  problems: [],
  groups: [],
  groupsDamaged: false,
};

export const MAX_GROUPS = 50;
export const MAX_GROUP_NAME = 40;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function oneOf<T extends string>(value: unknown, list: readonly T[]): T | null {
  return list.find((item) => item === value) ?? null;
}

function parsePlace(value: unknown): SkillPlace | null {
  if (!isRecord(value)) return null;
  const scope = oneOf(value["scope"], SCOPES);
  if (scope === null || typeof value["dir"] !== "string") return null;
  return {
    scope,
    folder: typeof value["folder"] === "string" ? value["folder"] : null,
    dir: value["dir"],
    readers: strings(value["readers"]),
    link: parseLink(value["link"]),
  };
}

function parseLink(value: unknown): SkillPlace["link"] {
  if (!isRecord(value) || typeof value["dir"] !== "string") return null;
  return {
    folder: typeof value["folder"] === "string" ? value["folder"] : null,
    dir: value["dir"],
  };
}

function parseOrigin(value: unknown): SkillOrigin | null {
  if (!isRecord(value)) return null;
  const kind = oneOf(value["kind"], ["frontmatter", "git", "plugin"] as const);
  if (kind === null) return null;
  return { kind, detail: typeof value["detail"] === "string" ? value["detail"] : null };
}

function parseSkill(value: unknown): Skill | null {
  if (!isRecord(value) || typeof value["name"] !== "string") return null;
  const places = Array.isArray(value["places"])
    ? value["places"].map(parsePlace).filter((place): place is SkillPlace => place !== null)
    : [];
  const switches = Array.isArray(value["switches"])
    ? value["switches"].flatMap((item): SkillSwitchInfo[] => {
        if (!isRecord(item) || typeof item["program"] !== "string") return [];
        const state = oneOf(item["state"], STATES);
        return state === null ? [] : [{ program: item["program"], state }];
      })
    : [];
  const usage = value["usage"];
  return {
    name: value["name"],
    description: typeof value["description"] === "string" ? value["description"] : "",
    places,
    readers: strings(value["readers"]),
    notes: strings(value["notes"]).flatMap((note) => oneOf(note, NOTES) ?? []),
    differs: value["differs"] === true,
    managed: value["managed"] !== false,
    origin: parseOrigin(value["origin"]),
    switches,
    usage:
      isRecord(usage) &&
      typeof usage["count"] === "number" &&
      typeof usage["lastUsedAt"] === "number"
        ? { count: usage["count"], lastUsedAt: usage["lastUsedAt"] }
        : null,
  };
}

function parseProblem(value: unknown): SkillProblem | null {
  if (!isRecord(value)) return null;
  const scope = oneOf(value["scope"], SCOPES);
  const problem = oneOf(value["problem"], PROBLEMS);
  if (
    scope === null ||
    problem === null ||
    typeof value["dir"] !== "string" ||
    typeof value["entry"] !== "string"
  ) {
    return null;
  }
  return {
    scope,
    folder: typeof value["folder"] === "string" ? value["folder"] : null,
    dir: value["dir"],
    entry: value["entry"],
    problem,
  };
}

export function parseGroups(value: unknown): SkillGroup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): SkillGroup[] => {
    if (!isRecord(item) || typeof item["id"] !== "string" || typeof item["name"] !== "string") {
      return [];
    }
    return [{ id: item["id"], name: item["name"], skills: strings(item["skills"]) }];
  });
}

/**
 * The answer of `save_skill_groups`: what the backend stored, and the name a damaged groups file
 * was set aside under (`null` when there was none).
 */
export function parseSaved(value: unknown): { groups: SkillGroup[]; backup: string | null } {
  if (!isRecord(value)) return { groups: [], backup: null };
  return {
    groups: parseGroups(value["groups"]),
    backup: typeof value["backup"] === "string" ? value["backup"] : null,
  };
}

/** The backend's `skills_library` answer; `null` when it is not one. */
export function parseSkills(value: unknown): SkillsData | null {
  if (!isRecord(value) || !Array.isArray(value["skills"])) return null;
  return {
    skills: value["skills"].map(parseSkill).filter((skill): skill is Skill => skill !== null),
    problems: Array.isArray(value["problems"])
      ? value["problems"]
          .map(parseProblem)
          .filter((problem): problem is SkillProblem => problem !== null)
      : [],
    groups: isRecord(value["groups"]) ? parseGroups(value["groups"]["groups"]) : [],
    groupsDamaged: value["groupsDamaged"] === true,
  };
}

// ---------------------------------------------------------------------------------------------
// Places

/** A skills folder as the person knows it: below the home folder or a project's. */
export function placeText(folder: string | null, dir: string): string {
  return folder === null ? `~/${dir}` : `${folderName(folder)}/${dir}`;
}

// ---------------------------------------------------------------------------------------------
// Groups

/** One block of the list: a group, the skills without one, or the plugins' skills without one. */
export interface SkillSection {
  kind: "group" | "rest" | "plugins";
  group: SkillGroup | null;
  skills: Skill[];
}

function matches(skill: Skill, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return (
    skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle)
  );
}

/** What the list shows: every skill, those switched off, or those one program reads. */
export type SkillFilter = { kind: "all" } | { kind: "off" } | { kind: "agent"; program: string };

export const ALL_SKILLS: SkillFilter = { kind: "all" };

/** The filter as the value of a choice, and back; an unknown value shows every skill. */
export function filterValue(filter: SkillFilter): string {
  return filter.kind === "agent" ? `agent:${filter.program}` : filter.kind;
}

export function parseFilter(value: string): SkillFilter {
  if (value === "off") return { kind: "off" };
  return value.startsWith("agent:")
    ? { kind: "agent", program: value.slice("agent:".length) }
    : ALL_SKILLS;
}

function passes(skill: Skill, filter: SkillFilter, installed: ReadonlySet<string>): boolean {
  switch (filter.kind) {
    case "all":
      return true;
    case "off":
      return overall([skill], installed) === "off";
    case "agent":
      return skill.readers.includes(filter.program);
  }
}

/**
 * The list by group, in the person's order, then "without group", plugins last. Without a search
 * or filter every group shows, also an empty one, so it can be filled or deleted; with one only
 * blocks with hits.
 */
export function sections(
  skills: readonly Skill[],
  groups: readonly SkillGroup[],
  query: string,
  filter: SkillFilter = ALL_SKILLS,
  installed: ReadonlySet<string> = new Set(),
): SkillSection[] {
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  const searching = query.trim() !== "" || filter.kind !== "all";
  const fits = (skill: Skill) => matches(skill, query) && passes(skill, filter, installed);
  const taken = new Set<string>();
  const out: SkillSection[] = [];
  for (const group of groups) {
    const members = group.skills
      .map((name) => byName.get(name))
      .filter((skill): skill is Skill => skill !== undefined);
    for (const skill of members) taken.add(skill.name);
    const shown = members.filter(fits);
    if (!searching || shown.length > 0) out.push({ kind: "group", group, skills: shown });
  }
  const rest = skills.filter((skill) => !taken.has(skill.name) && fits(skill));
  const own = rest.filter((skill) => !fromPlugin(skill));
  const plugins = rest.filter(fromPlugin);
  if (own.length > 0) out.push({ kind: "rest", group: null, skills: own });
  if (plugins.length > 0) out.push({ kind: "plugins", group: null, skills: plugins });
  return out;
}

function fromPlugin(skill: Skill): boolean {
  return skill.origin?.kind === "plugin";
}

export function groupOf(groups: readonly SkillGroup[], name: string): SkillGroup | null {
  return groups.find((group) => group.skills.includes(name)) ?? null;
}

/** The skill in `groupId` (and in no other group); `null` takes it out of every group. */
export function assign(
  groups: readonly SkillGroup[],
  name: string,
  groupId: string | null,
): SkillGroup[] {
  return groups.map((group) => {
    const rest = group.skills.filter((skill) => skill !== name);
    return group.id === groupId
      ? { ...group, skills: [...rest, name] }
      : { ...group, skills: rest };
  });
}

/** A group name that fits: trimmed, 1 to 40 characters, not used yet (any case). */
export function groupNameError(
  groups: readonly SkillGroup[],
  name: string,
  exceptId: string | null = null,
): "empty" | "long" | "taken" | null {
  const trimmed = name.trim();
  if (trimmed === "") return "empty";
  if (Array.from(trimmed).length > MAX_GROUP_NAME) return "long";
  const folded = trimmed.toLowerCase();
  if (groups.some((group) => group.id !== exceptId && group.name.toLowerCase() === folded)) {
    return "taken";
  }
  return null;
}

function nextGroupId(groups: readonly SkillGroup[]): string {
  const used = new Set(groups.map((group) => group.id));
  let n = groups.length + 1;
  while (used.has(`g${String(n)}`)) n += 1;
  return `g${String(n)}`;
}

/** The list with a new group at its end; `null` when the name or the count does not fit. */
export function addGroup(groups: readonly SkillGroup[], name: string): SkillGroup[] | null {
  if (groups.length >= MAX_GROUPS || groupNameError(groups, name) !== null) return null;
  return [...groups, { id: nextGroupId(groups), name: name.trim(), skills: [] }];
}

export function renameGroup(
  groups: readonly SkillGroup[],
  id: string,
  name: string,
): SkillGroup[] | null {
  if (groupNameError(groups, name, id) !== null) return null;
  return groups.map((group) => (group.id === id ? { ...group, name: name.trim() } : group));
}

export function removeGroup(groups: readonly SkillGroup[], id: string): SkillGroup[] {
  return groups.filter((group) => group.id !== id);
}

// ---------------------------------------------------------------------------------------------
// Switches

/** The switches of programs that are installed: only those can matter to the person. */
export function visibleSwitches(skill: Skill, installed: ReadonlySet<string>): SkillSwitchInfo[] {
  return skill.managed ? skill.switches.filter((info) => installed.has(info.program)) : [];
}

/** Per program, the names of the skills that program can switch; for one call each. */
export function switchTargets(
  skills: readonly Skill[],
  installed: ReadonlySet<string>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const skill of skills) {
    for (const info of visibleSwitches(skill, installed)) {
      out.set(info.program, [...(out.get(info.program) ?? []), skill.name]);
    }
  }
  return out;
}

/** `on`, `off` or `mixed` over every switch of `skills`; `null` when none has a switch. */
export function overall(
  skills: readonly Skill[],
  installed: ReadonlySet<string>,
): "on" | "off" | "mixed" | null {
  const states = skills.flatMap((skill) =>
    visibleSwitches(skill, installed).map((info) => info.state !== "off"),
  );
  if (states.length === 0) return null;
  if (states.every(Boolean)) return "on";
  return states.some(Boolean) ? "mixed" : "off";
}

/**
 * What a skill shows where its switch belongs: the switch, or why there is none. `unread`: no
 * installed program reads it; `plugin`: its plugin manages it; `managed`: the organization does;
 * `none`: the programs that read it have no switch for it.
 */
export type SkillControl = "switch" | "unread" | "plugin" | "managed" | "none";

export function skillControl(skill: Skill, installed: ReadonlySet<string>): SkillControl {
  if (visibleSwitches(skill, installed).length > 0) return "switch";
  if (installedReaders(skill, installed).length === 0) return "unread";
  if (fromPlugin(skill)) return "plugin";
  return skill.notes.includes("managed") ? "managed" : "none";
}

/** The installed programs that read the skill. */
export function installedReaders(skill: Skill, installed: ReadonlySet<string>): string[] {
  return skill.readers.filter((program) => installed.has(program));
}

/** Something about the skill the person may want to put right. */
export function needsCheck(skill: Skill): boolean {
  return skill.differs || skill.notes.includes("nameMismatch");
}

/** The project folders of a skill that applies only there; empty when it applies everywhere. */
export function onlyInProjects(skill: Skill): string[] {
  if (skill.places.some((place) => place.scope !== "project")) return [];
  return [...new Set(skill.places.flatMap((place) => place.folder ?? []))];
}

/** The state after a click: the switch of a skill that is not off turns it off. */
export function applyState(
  data: SkillsData,
  program: string,
  names: ReadonlySet<string>,
  enabled: boolean,
): SkillsData {
  return {
    ...data,
    skills: data.skills.map((skill) =>
      names.has(skill.name)
        ? {
            ...skill,
            switches: skill.switches.map((info) =>
              info.program === program ? { ...info, state: enabled ? "on" : "off" } : info,
            ),
          }
        : skill,
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// Tasks for agents

export type SkillTaskKind = "create" | "revise" | "update";

/** What the window asks the app to start: the backend fills the prompt from checked values. */
export interface SkillTask {
  profileId: string;
  prompt: StartPrompt;
  skill: SkillRef;
  /** The project folder to start in; `null`: the default folder. */
  folder: string | null;
}

const PROMPTS: Record<SkillTaskKind, StartPrompt> = {
  create: "skillCreate",
  revise: "skillRevise",
  update: "skillUpdate",
};

/** The installed programs that can run a skill task, Claude Code first. */
export function taskAgents(profiles: readonly Profile[]): Profile[] {
  return profiles
    .filter((profile) => profile.installed && profile.skillAgent === true)
    .sort((a, b) => Number(b.id === "claude") - Number(a.id === "claude"));
}

/** A new skill, for all projects (`folder` null) or one project folder. */
export function createTask(profileId: string, folder: string | null): SkillTask {
  return {
    profileId,
    prompt: PROMPTS.create,
    skill: { name: null, dir: null, project: folder !== null },
    folder,
  };
}

/** Improving or updating `skill` where it lies first (a project's or the global one). */
export function skillTask(
  kind: "revise" | "update",
  profileId: string,
  skill: Skill,
): SkillTask | null {
  const place = skill.places.find((one) => one.scope !== "plugin");
  if (place === undefined || !skill.managed) return null;
  const project = place.scope === "project";
  if (project && place.folder === null) return null;
  return {
    profileId,
    prompt: PROMPTS[kind],
    skill: { name: skill.name, dir: place.dir, project },
    folder: project ? place.folder : null,
  };
}

/** "Update with agent" needs a source the skill names or a git checkout; a plugin updates itself. */
export function canUpdate(skill: Skill): boolean {
  return (
    skill.managed &&
    skill.origin !== null &&
    skill.origin.kind !== "plugin" &&
    skill.places.some((place) => place.scope !== "plugin")
  );
}
