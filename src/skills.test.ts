import { describe, expect, it } from "vitest";

import type { Profile } from "./api";
import {
  addGroup,
  assign,
  canUpdate,
  createTask,
  groupNameError,
  overall,
  parseSkills,
  removeGroup,
  renameGroup,
  sections,
  skillTask,
  switchTargets,
  taskAgents,
  type Skill,
  type SkillGroup,
} from "./skills";

function skill(name: string, extra: Partial<Skill> = {}): Skill {
  return {
    name,
    description: `${name} description`,
    places: [
      { scope: "global", folder: null, dir: ".claude/skills", readers: ["claude"], link: null },
    ],
    readers: ["claude"],
    notes: [],
    differs: false,
    managed: true,
    origin: null,
    switches: [{ program: "claude", state: "on" }],
    usage: null,
    ...extra,
  };
}

const group = (id: string, name: string, skills: string[]): SkillGroup => ({ id, name, skills });
const installed = new Set(["claude", "codex"]);

describe("parseSkills", () => {
  it("takes a backend answer and drops what is malformed", () => {
    const parsed = parseSkills({
      skills: [
        {
          name: "a",
          description: "d",
          places: [{ scope: "global", folder: null, dir: ".claude/skills", readers: ["claude"] }],
          readers: ["claude"],
          notes: ["scripts", "unknown"],
          differs: true,
          managed: true,
          origin: { kind: "git", detail: null },
          switches: [
            { program: "claude", state: "off" },
            { program: "x", state: "weird" },
          ],
          usage: { count: 3, lastUsedAt: 5 },
        },
        { name: 5 },
      ],
      problems: [
        { scope: "global", folder: null, dir: "d", entry: "e", problem: "link" },
        { scope: "nope" },
      ],
      groups: { groups: [{ id: "g1", name: "Office", skills: ["a"] }, { id: 3 }] },
    });
    expect(parsed?.skills).toHaveLength(1);
    expect(parsed?.skills[0]?.notes).toEqual(["scripts"]);
    expect(parsed?.skills[0]?.switches).toEqual([{ program: "claude", state: "off" }]);
    expect(parsed?.problems).toHaveLength(1);
    expect(parsed?.groups).toEqual([{ id: "g1", name: "Office", skills: ["a"] }]);
    expect(parsed?.groupsDamaged).toBe(false);
    expect(parseSkills(null)).toBeNull();
    expect(parseSkills({})).toBeNull();
  });
});

describe("sections", () => {
  const skills = [skill("alpha"), skill("beta"), skill("gamma")];
  const groups = [group("g1", "Work", ["beta"]), group("g2", "Empty", [])];

  it("lists groups in order and the rest last", () => {
    const shown = sections(skills, groups, "");
    expect(shown.map((section) => section.group?.name ?? null)).toEqual(["Work", "Empty", null]);
    expect(shown[2]?.skills.map((s) => s.name)).toEqual(["alpha", "gamma"]);
  });

  it("shows only blocks with hits while searching, by name or description", () => {
    expect(sections(skills, groups, "BET").map((s) => s.group?.id)).toEqual(["g1"]);
    expect(sections(skills, groups, "gamma desc")[0]?.skills[0]?.name).toBe("gamma");
    expect(sections(skills, groups, "zzz")).toEqual([]);
  });

  it("keeps a missing skill out of the list but in its group", () => {
    const shown = sections([skill("alpha")], [group("g1", "Work", ["gone"])], "");
    expect(shown[0]?.skills).toEqual([]);
  });
});

describe("groups", () => {
  it("moves a skill to one group only", () => {
    const groups = [group("g1", "A", ["x"]), group("g2", "B", [])];
    expect(assign(groups, "x", "g2").map((g) => g.skills)).toEqual([[], ["x"]]);
    expect(assign(groups, "x", null).map((g) => g.skills)).toEqual([[], []]);
  });

  it("checks names: empty, long, taken in any case", () => {
    const groups = [group("g1", "Office", [])];
    expect(groupNameError(groups, "  ")).toBe("empty");
    expect(groupNameError(groups, "x".repeat(41))).toBe("long");
    expect(groupNameError(groups, "office")).toBe("taken");
    expect(groupNameError(groups, "office", "g1")).toBeNull();
    expect(groupNameError(groups, "Code")).toBeNull();
  });

  it("adds, renames and removes", () => {
    const added = addGroup([group("g1", "A", [])], " B ");
    expect(added?.map((g) => [g.id, g.name])).toEqual([
      ["g1", "A"],
      ["g2", "B"],
    ]);
    expect(addGroup([group("g1", "A", [])], "a")).toBeNull();
    expect(renameGroup(added ?? [], "g2", "C")?.[1]?.name).toBe("C");
    expect(renameGroup(added ?? [], "g2", "A")).toBeNull();
    expect(removeGroup(added ?? [], "g1").map((g) => g.id)).toEqual(["g2"]);
    const full = Array.from({ length: 50 }, (_, i) => group(`g${String(i)}`, `n${String(i)}`, []));
    expect(addGroup(full, "one more")).toBeNull();
  });
});

describe("switches", () => {
  const skills = [
    skill("a", {
      switches: [
        { program: "claude", state: "on" },
        { program: "codex", state: "off" },
      ],
    }),
    skill("b"),
    skill("plugin:p", { managed: false }),
  ];

  const skillAt = (index: number): Skill => skills[index] ?? skill("missing");

  it("collects the names per installed program", () => {
    expect([...switchTargets(skills, installed)]).toEqual([
      ["claude", ["a", "b"]],
      ["codex", ["a"]],
    ]);
    expect([...switchTargets(skills, new Set(["claude"]))]).toEqual([["claude", ["a", "b"]]]);
  });

  it("sums a group up", () => {
    expect(overall([skillAt(1)], installed)).toBe("on");
    expect(overall([skillAt(0)], installed)).toBe("mixed");
    expect(overall([skillAt(0)], new Set(["codex"]))).toBe("off");
    expect(overall([skillAt(2)], installed)).toBeNull();
  });
});

describe("tasks for agents", () => {
  const profile = (id: string, extra: Partial<Profile> = {}): Profile => ({
    id,
    name: id,
    command: id,
    args: [],
    cwd: null,
    icon: null,
    source: "catalog",
    installed: true,
    homepage: null,
    installHint: null,
    skillAgent: true,
    ...extra,
  });

  it("offers installed programs that can run one, Claude Code first", () => {
    const list = [
      profile("codex"),
      profile("gemini", { skillAgent: false }),
      profile("claude"),
      profile("aider", { installed: false }),
    ];
    expect(taskAgents(list).map((p) => p.id)).toEqual(["claude", "codex"]);
  });

  it("names a new skill's place and an existing one's folder", () => {
    expect(createTask("claude", null)).toEqual({
      profileId: "claude",
      prompt: "skillCreate",
      skill: { name: null, dir: null, project: false },
      folder: null,
    });
    expect(createTask("claude", "C:/work/app").skill.project).toBe(true);
    const project = skill("p", {
      places: [
        { scope: "project", folder: "C:/work/app", dir: ".claude/skills", readers: [], link: null },
      ],
    });
    expect(skillTask("revise", "claude", project)).toEqual({
      profileId: "claude",
      prompt: "skillRevise",
      skill: { name: "p", dir: ".claude/skills", project: true },
      folder: "C:/work/app",
    });
    expect(skillTask("update", "claude", skill("g"))?.folder).toBeNull();
    expect(skillTask("revise", "claude", skill("x", { managed: false }))).toBeNull();
  });

  it("updates only skills with a source that are no plugin's", () => {
    expect(canUpdate(skill("a"))).toBe(false);
    expect(canUpdate(skill("a", { origin: { kind: "git", detail: null } }))).toBe(true);
    expect(canUpdate(skill("a", { origin: { kind: "plugin", detail: "p" }, managed: false }))).toBe(
      false,
    );
  });
});
