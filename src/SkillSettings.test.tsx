// @vitest-environment happy-dom

// Settings, "Skills": one line per skill with its agents and one switch, the rest on request, a
// filter beside the search, plugins' skills folded below the person's own, and the group chosen
// in an open skill, with the focus following the skill into its group.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { Profile } from "./api";
import { createTranslator, I18nContext } from "./i18n";
import { SkillSettings } from "./SkillSettings";

interface Mocks {
  library: Mock<(folders: readonly string[]) => Promise<unknown>>;
  enable: Mock<(program: string, names: readonly string[], enabled: boolean) => Promise<null>>;
  save: Mock<(groups: unknown) => Promise<unknown>>;
}

const mocks = vi.hoisted((): Mocks => ({ library: vi.fn(), enable: vi.fn(), save: vi.fn() }));

vi.mock("./api", () => ({
  api: {
    skillsLibrary: mocks.library,
    setSkillsEnabled: mocks.enable,
    saveSkillGroups: mocks.save,
  },
  errorText: (e: unknown) => String(e),
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.enable.mockReset().mockResolvedValue(null);
  mocks.save.mockReset().mockImplementation((groups) => Promise.resolve(groups));
  mocks.library.mockReset().mockResolvedValue(LIBRARY);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

const profile = (id: string, name: string, extra: Partial<Profile> = {}): Profile => ({
  id,
  name,
  command: id,
  args: [],
  cwd: null,
  icon: null,
  source: "catalog",
  installed: true,
  homepage: null,
  installHint: null,
  ...extra,
});
const PROFILES = [
  profile("claude", "Claude Code", { skillAgent: true }),
  profile("codex", "Codex CLI"),
];

const skill = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `About ${name}`,
  places: [{ scope: "global", folder: null, dir: ".claude/skills", readers: ["claude"] }],
  readers: ["claude"],
  switches: [{ program: "claude", state: "on" }],
  ...extra,
});
const LIBRARY = {
  skills: [
    skill("one"),
    skill("both", {
      readers: ["claude", "codex"],
      switches: [
        { program: "claude", state: "on" },
        { program: "codex", state: "off" },
      ],
      notes: ["scripts"],
    }),
    skill("quiet", { switches: [{ program: "claude", state: "off" }] }),
    skill("plug:in", {
      managed: false,
      switches: [],
      origin: { kind: "plugin", detail: "plug" },
    }),
  ],
  problems: [],
  groups: { groups: [{ id: "g1", name: "Work", skills: ["one"] }] },
};

async function render(profiles = PROFILES, onTask = vi.fn()) {
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <SkillSettings
          profiles={profiles}
          badgeFor={(id) => ({ kind: "letters", text: id.slice(0, 1), color: "#336699" })}
          language="en"
          onTask={onTask}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
  return onTask;
}

const row = (name: string) =>
  host.querySelector<HTMLElement>(`[data-skill="${name}"]`) ?? expect.fail(`no row ${name}`);
const rows = () =>
  [...host.querySelectorAll<HTMLElement>("[data-skill]")].map((element) => element.dataset.skill);
const labelled = (label: string) =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`) ?? expect.fail(`no ${label}`);
const byText = (selector: string, text: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find((one) =>
    one.textContent.includes(text),
  ) ?? expect.fail(`no ${text}`);

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}
const openRow = (name: string) =>
  click(row(name).querySelector<HTMLElement>(".skills-row-open") ?? expect.fail("no row button"));

async function choose(select: HTMLElement, value: string) {
  await act(async () => {
    if (!(select instanceof HTMLSelectElement)) expect.fail("no select");
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
}

describe("the list", () => {
  it("says when only a part of a group is on", async () => {
    mocks.library.mockResolvedValue({
      ...LIBRARY,
      groups: { groups: [{ id: "g1", name: "Work", skills: ["one", "quiet"] }] },
    });
    await render();
    const label = `${t("skills.groupSwitch", { group: "Work" })} (${t("skills.mixed")})`;
    expect(labelled(label).closest(".skills-switch")?.textContent).toContain(t("skills.mixed"));
  });

  it("says in one line what a skill does and which agents read it, the rest on request", async () => {
    await render();
    expect(row("both").textContent).toContain("About both");
    expect(row("both").textContent).toContain("Read by Claude Code, Codex CLI");
    expect(row("both").textContent).toContain(t("skills.mixed"));
    expect(row("both").textContent).not.toContain("comes with scripts");
    const button = row("both").querySelector(".skills-row-open");
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    await openRow("both");
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(row("both").textContent).toContain("comes with scripts");
    expect(row("both").textContent).toContain("~/.claude/skills");
    await openRow("both");
    expect(row("both").textContent).not.toContain("comes with scripts");
  });

  it("keeps plugins' skills folded below the person's own", async () => {
    await render();
    expect(rows()).toEqual(["one", "both", "quiet"]);
    await click(byText(".skills-section-open", t("skills.fromPlugins")));
    expect(rows()).toContain("plug:in");
    expect(row("plug:in").querySelector('[role="switch"]')).toBeNull();
    expect(row("plug:in").textContent).toContain(t("skills.statePlugin"));
  });

  it("filters by what is off and by agent, and leads back from an empty result", async () => {
    await render();
    const filter = labelled(t("skills.filter"));
    await choose(filter, "off");
    expect(rows()).toEqual(["quiet"]);
    await choose(filter, "agent:codex");
    expect(rows()).toEqual(["both"]);
    await choose(filter, "off");
    await click(labelled("quiet in Claude Code"));
    expect(rows()).toEqual([]);
    await click(byText(".skills-blank button", t("skills.all")));
    expect(rows()).toEqual(["one", "both", "quiet"]);
  });

  it("offers to read again after an error", async () => {
    mocks.library.mockRejectedValueOnce("denied");
    await render();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("denied");
    await click(byText("button", t("skills.reload")));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(rows()).toContain("one");
  });

  it("says what to do without any skill", async () => {
    mocks.library.mockResolvedValue({ skills: [], problems: [], groups: { groups: [] } });
    await render();
    expect(host.textContent).toContain(t("skills.empty"));
    expect(host.textContent).toContain(t("skills.emptyHelp"));
    expect(host.querySelector(".skills-bar")).toBeNull();
  });
});

describe("switching", () => {
  it("switches a skill in every agent from its line, or in one below", async () => {
    await render();
    await click(labelled("both in all agents"));
    expect(mocks.enable.mock.calls).toEqual([
      ["claude", ["both"], false],
      ["codex", ["both"], false],
    ]);
    mocks.enable.mockClear();
    await openRow("both");
    await click(labelled("both in Codex CLI"));
    expect(mocks.enable.mock.calls).toEqual([["codex", ["both"], true]]);
  });

  it("switches a whole group", async () => {
    await render();
    await click(labelled(t("skills.groupSwitch", { group: "Work" })));
    expect(mocks.enable.mock.calls).toEqual([["claude", ["one"], false]]);
  });

  it("says at the skill when a switch did not work", async () => {
    mocks.enable.mockRejectedValue("read-only");
    await render();
    await click(labelled("one in Claude Code"));
    expect(row("one").querySelector('[role="alert"]')?.textContent).toContain("read-only");
    expect(row("both").querySelector('[role="alert"]')).toBeNull();
  });
});

describe("groups", () => {
  it("moves a skill into a group and takes the focus along", async () => {
    await render();
    await openRow("both");
    await click(labelled(t("skills.groupChoose", { group: t("skills.groupNone") })));
    await click(byText('[role^="menuitem"]', "Work"));
    expect(mocks.save).toHaveBeenLastCalledWith({
      groups: [{ id: "g1", name: "Work", skills: ["one", "both"] }],
    });
    expect(row("both").contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Group: Work");
  });

  it("makes a new group right at the skill", async () => {
    await render();
    await openRow("quiet");
    await click(labelled(t("skills.groupChoose", { group: t("skills.groupNone") })));
    await click(byText('[role^="menuitem"]', t("skills.newGroup")));
    const field = row("quiet").querySelector("input.text-input");
    if (!(field instanceof HTMLInputElement)) expect.fail("no field");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        field,
        "Later",
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await click(byText("button", t("skills.groupAdd")));
    expect(mocks.save).toHaveBeenLastCalledWith({
      groups: [
        { id: "g1", name: "Work", skills: ["one"] },
        { id: "g2", name: "Later", skills: ["quiet"] },
      ],
    });
  });

  it("deletes a group from its menu; the skills stay", async () => {
    await render();
    await click(labelled(t("skills.groupMenu", { group: "Work" })));
    await click(byText('[role="menuitem"]', t("skills.groupDelete", { group: "Work" })));
    expect(mocks.save).toHaveBeenLastCalledWith({ groups: [] });
    expect(rows()).toContain("one");
  });
});

describe("saving groups", () => {
  it("shows the groups of the newest save when an older save answers last", async () => {
    await render();
    const answers: { groups: unknown; reply: (value: unknown) => void }[] = [];
    mocks.save.mockImplementation(
      (groups) =>
        new Promise((resolve) => {
          answers.push({ groups, reply: resolve });
        }),
    );
    await openRow("both");
    await click(labelled(t("skills.groupChoose", { group: t("skills.groupNone") })));
    await click(byText('[role^="menuitem"]', "Work"));
    await click(labelled(t("skills.groupMenu", { group: "Work" })));
    await click(byText('[role="menuitem"]', t("skills.groupDelete", { group: "Work" })));
    // Answer the newest question first and the oldest last, as a slow disk may.
    for (let round = 0; round < 5; round += 1) {
      const open = answers.splice(0).reverse();
      for (const answer of open) {
        await act(async () => {
          answer.reply(answer.groups);
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
    }
    expect(mocks.save.mock.lastCall?.[0]).toEqual({ groups: [] });
    expect(
      document.querySelector(`[aria-label="${t("skills.groupMenu", { group: "Work" })}"]`),
    ).toBeNull();
  });
});

describe("tasks for agents", () => {
  it("creates a skill behind one button", async () => {
    const onTask = await render();
    await click(byText(".skills-new-button", t("skills.new")));
    await click(byText(".skills-new button", t("skills.create")));
    expect(onTask).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "claude", prompt: "skillCreate", folder: null }),
    );
  });

  it("offers none without an agent that can do them", async () => {
    await render([profile("claude", "Claude Code")]);
    expect(host.querySelector(".skills-new-button")).toBeNull();
    expect(host.textContent).toContain(t("skills.noAgent"));
    await openRow("one");
    expect(row("one").textContent).not.toContain(t("skills.revise"));
  });
});
