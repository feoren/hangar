// Settings, Skills (ADR 0039): the agent skills on this computer, grouped the way the person
// wants them, with a switch per program where the program has one, and agents as the workers for
// new, improved and updated skills. Reading and switching are the backend's; nothing here writes
// a skill file.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { api, errorText, type Profile } from "./api";
import { folderName } from "./folders";
import { shortAge } from "./format";
import { useT, type MessageKey } from "./i18n";
import { useClock } from "./useClock";
import { MoreIcon, PlusIcon, SearchIcon, TrashIcon } from "./icons";
import { PopupMenu, type PopupItem } from "./PopupMenu";
import { SettingRow, SettingsGroup, Switch } from "./SettingsParts";
import {
  EMPTY_SKILLS,
  addGroup,
  applyState,
  assign,
  canUpdate,
  createTask,
  groupNameError,
  groupOf,
  overall,
  parseSaved,
  parseSkills,
  removeGroup,
  renameGroup,
  sections,
  skillTask,
  switchTargets,
  taskAgents,
  visibleSwitches,
  type Skill,
  type SkillGroup,
  type SkillNote,
  type SkillProblemKind,
  type SkillTask,
  type SkillsData,
} from "./skills";
import { libraryFolders } from "./subAgentLibraryStore";

const NOTE_TEXTS: Record<SkillNote, MessageKey> = {
  scripts: "skills.note.scripts",
  allowedTools: "skills.note.allowedTools",
  hooks: "skills.note.hooks",
  noDescription: "skills.note.noDescription",
  nameMismatch: "skills.note.nameMismatch",
  managed: "skills.note.managed",
};

const PROBLEM_TEXTS: Record<SkillProblemKind, MessageKey> = {
  tooLarge: "skills.problem.tooLarge",
  notText: "skills.problem.notText",
  link: "skills.problem.link",
  unreadable: "skills.problem.unreadable",
  invalidName: "skills.problem.invalidName",
  tooMany: "skills.problem.tooMany",
};

interface Props {
  profiles: Profile[];
  /** UI language, for "last used". */
  language: string;
  /** Starts an agent session with a skill task; the app closes Settings. */
  onTask: (task: SkillTask) => void;
}

export function SkillSettings({ profiles, language, onTask }: Props) {
  const t = useT();
  const now = useClock(60_000);
  const [data, setData] = useState<SkillsData>(EMPTY_SKILLS);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [agentId, setAgentId] = useState<string | null>(null);
  const [scope, setScope] = useState("");
  const [naming, setNaming] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);

  const installed = useMemo(
    () => new Set(profiles.filter((profile) => profile.installed).map((profile) => profile.id)),
    [profiles],
  );
  const agents = useMemo(() => taskAgents(profiles), [profiles]);
  const agent = agents.find((candidate) => candidate.id === agentId) ?? agents[0];
  const names = useMemo(
    () => new Map(profiles.map((profile) => [profile.id, profile.name])),
    [profiles],
  );
  const projects = useMemo(
    () =>
      [...new Set(data.skills.flatMap((skill) => skill.places.map((place) => place.folder)))]
        .filter((folder): folder is string => folder !== null)
        .concat(libraryFolders().filter((folder) => folder !== ""))
        .filter((folder, index, all) => all.indexOf(folder) === index),
    [data.skills],
  );

  const load = useCallback(() => {
    api
      .skillsLibrary(libraryFolders())
      .then((value) => {
        const parsed = parseSkills(value);
        if (parsed === null) throw new Error(t("error.unknown"));
        setData(parsed);
        setError(null);
      })
      .catch((e: unknown) => {
        setError(errorText(e));
      })
      .finally(() => {
        setLoaded(true);
      });
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  const saveGroups = (next: SkillGroup[]) => {
    setData((current) => ({ ...current, groups: next }));
    api
      .saveSkillGroups({ groups: next })
      .then((stored) => {
        const saved = parseSaved(stored);
        setData((current) => ({ ...current, groups: saved.groups, groupsDamaged: false }));
        if (saved.backup !== null) setInfo(t("skills.groupsBackedUp", { file: saved.backup }));
      })
      .catch((e: unknown) => {
        setNotice(t("skills.saveFailed", { error: errorText(e) }));
        load();
      });
  };

  const toggle = (program: string, targets: readonly string[], enabled: boolean) => {
    setNotice(null);
    setData((current) => applyState(current, program, new Set(targets), enabled));
    api.setSkillsEnabled(program, targets, enabled).catch((e: unknown) => {
      setNotice(t("skills.switchFailed", { error: errorText(e) }));
      load();
    });
  };

  const toggleMany = (skills: readonly Skill[], enabled: boolean) => {
    for (const [program, targets] of switchTargets(skills, installed)) {
      toggle(program, targets, enabled);
    }
  };

  const start = (task: SkillTask | null) => {
    if (task !== null) onTask(task);
  };

  const shown = sections(data.skills, data.groups, query);
  const hasSwitches = data.skills.some((skill) => visibleSwitches(skill, installed).length > 0);
  const total = data.skills.length;

  const nameProblem = (name: string, exceptId: string | null) => {
    const problem = groupNameError(data.groups, name, exceptId);
    return problem === null ? null : t(`skills.groupName.${problem}`);
  };

  const commitNew = () => {
    if (naming === null) return;
    const next = addGroup(data.groups, naming);
    if (next === null) return;
    saveGroups(next);
    setNaming(null);
  };
  const commitRename = () => {
    if (renaming === null) return;
    const next = renameGroup(data.groups, renaming.id, renaming.text);
    if (next === null) return;
    saveGroups(next);
    setRenaming(null);
  };

  return (
    <>
      <SettingsGroup description={t("skills.intro")}>
        <SettingRow
          setting="skillNew"
          label={t("skills.newWithAgent")}
          help={agents.length === 0 ? t("skills.noAgent") : undefined}
          control={() => (
            <div className="skills-new">
              {agents.length > 1 && (
                <select
                  className="select"
                  aria-label={t("skills.agent")}
                  value={agent?.id ?? ""}
                  onChange={(event) => {
                    setAgentId(event.currentTarget.value);
                  }}
                >
                  {agents.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name}
                    </option>
                  ))}
                </select>
              )}
              {projects.length > 0 && (
                <select
                  className="select"
                  aria-label={t("skills.scope")}
                  value={scope}
                  onChange={(event) => {
                    setScope(event.currentTarget.value);
                  }}
                >
                  <option value="">{t("skills.scopeGlobal")}</option>
                  {projects.map((folder) => (
                    <option key={folder} value={folder}>
                      {t("skills.scopeProject", { folder: folderName(folder) })}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                className="primary-button"
                disabled={agent === undefined}
                onClick={() => {
                  if (agent !== undefined) start(createTask(agent.id, scope === "" ? null : scope));
                }}
              >
                {t("skills.create")}
              </button>
            </div>
          )}
        />
      </SettingsGroup>

      <div className="skills-bar">
        <label className="skills-search">
          <SearchIcon aria-hidden="true" />
          <input
            type="search"
            className="text-input"
            placeholder={t("skills.search")}
            aria-label={t("skills.search")}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
            }}
          />
        </label>
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            setNaming("");
          }}
        >
          <PlusIcon aria-hidden="true" /> {t("skills.newGroup")}
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            load();
          }}
        >
          {t("skills.reload")}
        </button>
      </div>

      {hasSwitches && <p className="muted skills-scope">{t("skills.switchScope")}</p>}

      {naming !== null && (
        <NameForm
          value={naming}
          problem={naming === "" ? null : nameProblem(naming, null)}
          submitLabel={t("skills.groupAdd")}
          onChange={setNaming}
          onSubmit={commitNew}
          onCancel={() => {
            setNaming(null);
          }}
        />
      )}

      {data.groupsDamaged && <p className="error-text">{t("skills.groupsDamaged")}</p>}
      {info !== null && <p className="muted">{info}</p>}
      {error !== null && <p className="error-text">{t("skills.error", { error })}</p>}
      {notice !== null && <p className="error-text">{notice}</p>}
      {!loaded && <p className="muted">{t("skills.loading")}</p>}
      {loaded && error === null && total === 0 && <p className="muted">{t("skills.empty")}</p>}
      {total > 0 && shown.length === 0 && <p className="muted">{t("skills.noMatch")}</p>}

      {shown.map((section) => {
        const group = section.group;
        const state = overall(section.skills, installed);
        const title = group?.name ?? t("skills.groupNone");
        return (
          <section key={group?.id ?? "none"} className="skills-section" aria-label={title}>
            <header className="skills-section-head">
              {group !== null && renaming?.id === group.id ? (
                <NameForm
                  value={renaming.text}
                  problem={nameProblem(renaming.text, group.id)}
                  submitLabel={t("skills.save")}
                  onChange={(text) => {
                    setRenaming({ id: group.id, text });
                  }}
                  onSubmit={commitRename}
                  onCancel={() => {
                    setRenaming(null);
                  }}
                />
              ) : (
                <h4 className="skills-section-title">
                  {title} <span className="skills-chip">{section.skills.length}</span>
                </h4>
              )}
              <span className="skills-section-actions">
                {state !== null && (
                  <label className="skills-switch">
                    <span>{t("skills.groupAll")}</span>
                    <Switch
                      checked={state !== "off"}
                      label={t("skills.groupSwitch", { group: title })}
                      onChange={(checked) => {
                        toggleMany(section.skills, checked);
                      }}
                    />
                  </label>
                )}
                {group !== null && renaming?.id !== group.id && (
                  <>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => {
                        setRenaming({ id: group.id, text: group.name });
                      }}
                    >
                      {t("skills.groupRename")}
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t("skills.groupDelete", { group: group.name })}
                      title={t("skills.groupDelete", { group: group.name })}
                      onClick={() => {
                        saveGroups(removeGroup(data.groups, group.id));
                      }}
                    >
                      <TrashIcon aria-hidden="true" />
                    </button>
                  </>
                )}
              </span>
            </header>
            {section.skills.length === 0 && group !== null && (
              <p className="muted skills-empty">{t("skills.groupEmpty")}</p>
            )}
            <ul className="skills-list">
              {section.skills.map((skill) => (
                <SkillRow
                  key={skill.name}
                  skill={skill}
                  groups={data.groups}
                  installed={installed}
                  names={names}
                  language={language}
                  now={now}
                  agent={agent}
                  onToggle={toggle}
                  onGroup={(id) => {
                    saveGroups(assign(data.groups, skill.name, id));
                  }}
                  onTask={start}
                />
              ))}
            </ul>
          </section>
        );
      })}

      {data.problems.length > 0 && (
        <SettingsGroup title={t("skills.problems")}>
          <ul className="skills-problems">
            {data.problems.map((problem) => (
              <li key={`${problem.folder ?? ""}|${problem.dir}|${problem.entry}`}>
                <span className="mono">{placeText(problem.folder, problem.dir)}</span>
                {" / "}
                <span className="mono">{problem.entry}</span>
                {": "}
                {t(PROBLEM_TEXTS[problem.problem])}
              </li>
            ))}
          </ul>
        </SettingsGroup>
      )}
    </>
  );
}

function placeText(folder: string | null, dir: string): string {
  return folder === null ? `~/${dir}` : `${folderName(folder)}/${dir}`;
}

function SkillRow({
  skill,
  groups,
  installed,
  names,
  language,
  now,
  agent,
  onToggle,
  onGroup,
  onTask,
}: {
  skill: Skill;
  groups: readonly SkillGroup[];
  installed: ReadonlySet<string>;
  names: ReadonlyMap<string, string>;
  language: string;
  now: number;
  agent: Profile | undefined;
  onToggle: (program: string, names: readonly string[], enabled: boolean) => void;
  onGroup: (groupId: string | null) => void;
  onTask: (task: SkillTask | null) => void;
}) {
  const t = useT();
  const switches = visibleSwitches(skill, installed);
  const readers = skill.readers.filter((id) => installed.has(id)).map((id) => names.get(id) ?? id);
  const plugin = skill.origin?.kind === "plugin" ? (skill.origin.detail ?? "") : null;
  const current = groupOf(groups, skill.name);
  // A plugin's skill lies in the plugin's install, not below the home folder; the plugin line
  // below names it instead of a made-up path.
  const paths = skill.places
    .filter((place) => place.scope !== "plugin")
    .map((place) =>
      place.link === null
        ? placeText(place.folder, place.dir)
        : `${placeText(place.folder, place.dir)} (${t("skills.linkedTo", {
            place: placeText(place.link.folder, place.link.dir),
          })})`,
    );
  const flags: string[] = [
    ...(skill.differs ? [t("skills.differs")] : []),
    ...skill.notes.map((note) => t(NOTE_TEXTS[note])),
  ];
  return (
    <li className="skills-row">
      <div className="skills-row-main">
        <div className="skills-row-title">
          <span className="skills-name">{skill.name}</span>
          {switches.some((info) => info.state === "limited") && (
            <span className="skills-chip" title={t("skills.limitedHint")}>
              {t("skills.limited")}
            </span>
          )}
        </div>
        {skill.description !== "" && (
          <p className="skills-desc" title={skill.description}>
            {skill.description}
          </p>
        )}
        <p className="muted skills-meta">
          {readers.length > 0
            ? t("skills.readBy", { programs: readers.join(", ") })
            : t("skills.readByNone")}
          {paths.length > 0 && ` · ${paths.join(", ")}`}
        </p>
        {flags.length > 0 && <p className="skills-flags">{flags.join(" · ")}</p>}
        {skill.usage !== null && (
          <p className="muted skills-meta">
            {t("skills.usage", {
              count: skill.usage.count,
              when:
                skill.usage.lastUsedAt > 0 ? shortAge(skill.usage.lastUsedAt, now, language) : "-",
            })}
          </p>
        )}
        {plugin !== null && <p className="muted skills-meta">{t("skills.plugin", { plugin })}</p>}
        {skill.managed &&
          switches.length === 0 &&
          readers.length > 0 &&
          !skill.notes.includes("nameMismatch") &&
          !skill.notes.includes("managed") && (
            <p className="muted skills-meta">{t("skills.noSwitch")}</p>
          )}
        {skill.origin !== null && skill.origin.kind !== "plugin" && (
          <p className="muted skills-meta">
            {t("skills.origin", {
              origin: skill.origin.detail ?? t("skills.originGit"),
            })}
          </p>
        )}
      </div>
      <div className="skills-row-side">
        <div className="skills-switches">
          {switches.map((info) => (
            <label key={info.program} className="skills-switch">
              <span>{names.get(info.program) ?? info.program}</span>
              <Switch
                checked={info.state !== "off"}
                label={t("skills.switchLabel", {
                  skill: skill.name,
                  program: names.get(info.program) ?? info.program,
                })}
                onChange={(checked) => {
                  onToggle(info.program, [skill.name], checked);
                }}
              />
            </label>
          ))}
        </div>
        <RowMenu
          skill={skill}
          groups={groups}
          current={current}
          agent={agent}
          onGroup={onGroup}
          onTask={onTask}
        />
      </div>
    </li>
  );
}

/** A group's name: the field with its problem as text the field points to, and a way out. */
function NameForm({
  value,
  problem,
  submitLabel,
  onChange,
  onSubmit,
  onCancel,
}: {
  value: string;
  problem: string | null;
  submitLabel: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const problemId = useId();
  return (
    <form
      className="skills-name-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem === null && value.trim() !== "") onSubmit();
      }}
    >
      <input
        className="text-input"
        autoFocus
        aria-label={t("skills.groupNameLabel")}
        placeholder={t("skills.groupNameLabel")}
        aria-invalid={problem !== null}
        aria-describedby={problem === null ? undefined : problemId}
        value={value}
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <button
        type="submit"
        className="primary-button"
        disabled={problem !== null || value.trim() === ""}
      >
        {submitLabel}
      </button>
      <button type="button" className="secondary-button" onClick={onCancel}>
        {t("common.cancel")}
      </button>
      {problem !== null && (
        <span id={problemId} className="error-text">
          {problem}
        </span>
      )}
    </form>
  );
}

/** The one small button of a row: the group to put the skill in and the agent tasks. */
function RowMenu({
  skill,
  groups,
  current,
  agent,
  onGroup,
  onTask,
}: {
  skill: Skill;
  groups: readonly SkillGroup[];
  current: SkillGroup | null;
  agent: Profile | undefined;
  onGroup: (groupId: string | null) => void;
  onTask: (task: SkillTask | null) => void;
}) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number; above: number } | null>(null);
  const items: PopupItem[] = [
    { type: "heading", key: "heading", label: t("skills.menuGroup") },
    {
      type: "action",
      key: "none",
      label: t("skills.groupNone"),
      current: current === null,
      run: () => {
        onGroup(null);
      },
    },
    ...groups.map((group): PopupItem => ({
      type: "action",
      key: `group-${group.id}`,
      label: group.name,
      current: current?.id === group.id,
      run: () => {
        onGroup(group.id);
      },
    })),
  ];
  if (skill.managed && agent !== undefined) {
    items.push({ type: "separator", key: "separator" });
    items.push({
      type: "action",
      key: "revise",
      label: t("skills.revise"),
      run: () => {
        onTask(skillTask("revise", agent.id, skill));
      },
    });
    if (canUpdate(skill)) {
      items.push({
        type: "action",
        key: "update",
        label: t("skills.update"),
        run: () => {
          onTask(skillTask("update", agent.id, skill));
        },
      });
    }
  }
  const label = t("skills.menu", { skill: skill.name });
  return (
    <>
      <button
        ref={button}
        type="button"
        className="icon-button"
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={label}
        title={label}
        onClick={() => {
          if (at !== null) {
            setAt(null);
            return;
          }
          const rect = button.current?.getBoundingClientRect();
          if (rect !== undefined) setAt({ x: rect.left, y: rect.bottom, above: rect.top });
        }}
      >
        <MoreIcon aria-hidden="true" />
      </button>
      {at !== null && (
        <PopupMenu
          items={items}
          label={label}
          position={{ x: at.x, y: at.y }}
          flipAbove={at.above}
          anchor={button}
          onClose={(reason) => {
            setAt(null);
            if (reason === "dismiss") button.current?.focus();
          }}
        />
      )}
    </>
  );
}
