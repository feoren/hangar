// Settings, Skills (ADR 0039): the agent skills on this computer as a calm list, grouped the way
// the person wants them. On top one sentence and "New skill"; below it search, filter, new group
// and reload; then one card per group with one line per skill (SkillRow.tsx), each with its
// switch. Reading and switching are the backend's; nothing here writes a skill file.

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { api, errorText, type Profile } from "./api";
import { folderName } from "./folders";
import { useT, type MessageKey } from "./i18n";
import { AlertIcon, ChevronIcon, MoreIcon, PlusIcon, RestartIcon, SearchIcon } from "./icons";
import type { BadgeLook } from "./programPrefs";
import { Advanced, Switch, useSettingAnchor } from "./SettingsParts";
import { GalleryLink } from "./GalleryLink";
import { onTaken } from "./galleryStore";
import { MenuButton, NameForm } from "./SkillParts";
import { SkillRow } from "./SkillRow";
import {
  ALL_SKILLS,
  EMPTY_SKILLS,
  addGroup,
  applyState,
  assign,
  createTask,
  filterValue,
  groupNameError,
  installedReaders,
  overall,
  parseFilter,
  parseSaved,
  parseSkills,
  placeText,
  removeGroup,
  renameGroup,
  sections,
  switchTargets,
  taskAgents,
  type Skill,
  type SkillFilter,
  type SkillGroup,
  type SkillProblemKind,
  type SkillSection,
  type SkillTask,
  type SkillsData,
} from "./skills";
import { libraryFolders } from "./subAgentLibraryStore";
import { useClock } from "./useClock";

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
  badgeFor: (profileId: string) => BadgeLook;
  /** UI language, for "last used". */
  language: string;
  /** Starts an agent session with a skill task; the app closes Settings. */
  onTask: (task: SkillTask) => void;
}

/** A group being named: the text so far and the skill it is made for (`null`: none). */
interface Naming {
  text: string;
  skill: string | null;
}

export function SkillSettings({ profiles, badgeFor, language, onTask }: Props) {
  const t = useT();
  const now = useClock(60_000);
  const [data, setData] = useState<SkillsData>(EMPTY_SKILLS);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** A switch that did not work: shown where it was clicked (a skill's or a section's key). */
  const [switchError, setSwitchError] = useState<{ at: string; text: string } | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SkillFilter>(ALL_SKILLS);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [openSkills, setOpenSkills] = useState<ReadonlySet<string>>(new Set());
  /** Sections the person folded or unfolded, by key. */
  const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(new Map());
  // A skill that changes its group moves to another card; the focus follows it.
  const list = useRef<HTMLDivElement>(null);
  const focusSkill = useRef<string | null>(null);

  useEffect(() => {
    const name = focusSkill.current;
    if (name === null) return;
    const row = [...(list.current?.querySelectorAll<HTMLElement>("[data-skill]") ?? [])].find(
      (element) => element.dataset.skill === name,
    );
    const button = row?.querySelector<HTMLElement>(".skills-group-button");
    if (button == null) return;
    focusSkill.current = null;
    button.focus();
  });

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
  // The choices of the filter: only programs some skill is for.
  const readers = useMemo(() => {
    const used = new Set(data.skills.flatMap((skill) => installedReaders(skill, installed)));
    return profiles.filter((profile) => used.has(profile.id));
  }, [data.skills, installed, profiles]);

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

  const groupSaves = useRef(0);
  const lastGroupSave = useRef<Promise<unknown>>(Promise.resolve());
  const saveGroups = (next: SkillGroup[]) => {
    setNotice(null);
    setData((current) => ({ ...current, groups: next }));
    // One save after the other: the file ends with the newest groups, and only their answer shows.
    groupSaves.current += 1;
    const mine = groupSaves.current;
    const save = lastGroupSave.current.then(() => api.saveSkillGroups({ groups: next }));
    lastGroupSave.current = save.catch(() => undefined);
    save
      .then((stored) => {
        const saved = parseSaved(stored);
        if (mine === groupSaves.current) {
          setData((current) => ({ ...current, groups: saved.groups, groupsDamaged: false }));
        }
        if (saved.backup !== null) setInfo(t("skills.groupsBackedUp", { file: saved.backup }));
      })
      .catch((e: unknown) => {
        setNotice(t("skills.saveFailed", { error: errorText(e) }));
        load();
      });
  };

  /** Switches `skills` in `program`, or in every program with a switch; `at`: where it shows. */
  const switchSkills = (
    at: string,
    skills: readonly Skill[],
    program: string | null,
    enabled: boolean,
  ) => {
    setSwitchError(null);
    for (const [target, targets] of switchTargets(skills, installed)) {
      if (program !== null && target !== program) continue;
      setData((current) => applyState(current, target, new Set(targets), enabled));
      api.setSkillsEnabled(target, targets, enabled).catch((e: unknown) => {
        setSwitchError({ at, text: t("skills.switchFailed", { error: errorText(e) }) });
        load();
      });
    }
  };

  const start = (task: SkillTask | null) => {
    if (task !== null) onTask(task);
  };

  const shown = sections(data.skills, data.groups, query, filter, installed);
  const total = data.skills.length;
  const searching = query.trim() !== "" || filter.kind !== "all";
  const hasOff = data.skills.some((skill) => overall([skill], installed) === "off");

  const nameProblem = (name: string, exceptId: string | null) => {
    const problem = groupNameError(data.groups, name, exceptId);
    return problem === null ? null : t(`skills.groupName.${problem}`);
  };

  const fold = (key: string, value: boolean) => {
    setFolded((current) => new Map(current).set(key, value));
  };
  const moveTo = (groups: readonly SkillGroup[], skill: string, groupId: string | null) => {
    focusSkill.current = skill;
    const plugin = data.skills.find((one) => one.name === skill)?.origin?.kind === "plugin";
    fold(groupId ?? (plugin ? "plugins" : "rest"), false);
    saveGroups(assign(groups, skill, groupId));
  };

  const commitNew = () => {
    if (naming === null) return;
    const next = addGroup(data.groups, naming.text);
    if (next === null) return;
    setNaming(null);
    if (naming.skill === null) saveGroups(next);
    else moveTo(next, naming.skill, next[next.length - 1]?.id ?? null);
  };
  const commitRename = () => {
    if (renaming === null) return;
    const next = renameGroup(data.groups, renaming.id, renaming.text);
    if (next === null) return;
    saveGroups(next);
    setRenaming(null);
  };
  const newGroupForm =
    naming === null ? null : (
      <NameForm
        value={naming.text}
        problem={naming.text === "" ? null : nameProblem(naming.text, null)}
        submitLabel={t("skills.groupAdd")}
        onChange={(text) => {
          setNaming({ ...naming, text });
        }}
        onSubmit={commitNew}
        onCancel={() => {
          focusSkill.current = naming.skill;
          setNaming(null);
        }}
      />
    );

  const sectionTitle = (section: SkillSection): string => {
    if (section.group !== null) return section.group.name;
    if (section.kind === "plugins") return t("skills.fromPlugins");
    // Without any group "No group" would say nothing.
    return t(data.groups.length === 0 ? "skills.all" : "skills.groupNone");
  };

  // A skill taken from the gallery lies in the global folder now.
  useEffect(
    () =>
      onTaken((entry) => {
        if (entry.kind === "skill") load();
      }),
    [load],
  );

  return (
    <>
      <GalleryLink kind="skill" />
      <NewSkill
        agents={agents}
        agent={agent}
        projects={projects}
        onAgent={setAgentId}
        onCreate={(scope) => {
          if (agent !== undefined) start(createTask(agent.id, scope));
        }}
      />

      {total > 0 && (
        <div className="skills-bar">
          <span className="skills-search">
            <SearchIcon />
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
          </span>
          <select
            className="select"
            aria-label={t("skills.filter")}
            value={filterValue(filter)}
            onChange={(event) => {
              setFilter(parseFilter(event.currentTarget.value));
            }}
          >
            <option value="all">{t("skills.all")}</option>
            {(hasOff || filter.kind === "off") && (
              <option value="off">{t("skills.filterOff")}</option>
            )}
            {readers.map((profile) => (
              <option key={profile.id} value={filterValue({ kind: "agent", program: profile.id })}>
                {t("skills.filterAgent", { program: profile.name })}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="secondary-button with-icon"
            onClick={() => {
              setNaming({ text: "", skill: null });
            }}
          >
            <PlusIcon size={14} /> {t("skills.newGroup")}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t("skills.reload")}
            title={t("skills.reload")}
            onClick={load}
          >
            <RestartIcon size={16} />
          </button>
        </div>
      )}

      {naming?.skill === null && newGroupForm}

      {data.groupsDamaged && <Message>{t("skills.groupsDamaged")}</Message>}
      {info !== null && (
        <p className="muted" role="status">
          {info}
        </p>
      )}
      {notice !== null && <Message alert>{notice}</Message>}
      {error !== null && (
        <Message alert>
          <span>{t("skills.error", { error })}</span>
          <button type="button" className="secondary-button" onClick={load}>
            {t("skills.reload")}
          </button>
        </Message>
      )}
      {!loaded && (
        <p className="skills-blank muted" role="status">
          {t("skills.loading")}
        </p>
      )}
      {loaded && error === null && total === 0 && (
        <div className="skills-blank">
          <p className="skills-blank-title">{t("skills.empty")}</p>
          {agent !== undefined && <p className="muted">{t("skills.emptyHelp")}</p>}
          <button type="button" className="link-button" onClick={load}>
            {t("skills.reload")}
          </button>
        </div>
      )}
      {total > 0 && shown.length === 0 && (
        <div className="skills-blank">
          <p className="skills-blank-title" role="status">
            {t("skills.noMatch")}
          </p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setQuery("");
              setFilter(ALL_SKILLS);
            }}
          >
            {t("skills.all")}
          </button>
        </div>
      )}

      <div ref={list} className="skills-sections">
        {shown.map((section) => {
          const { group } = section;
          const key = group?.id ?? section.kind;
          const title = sectionTitle(section);
          // Plugins' skills cannot be changed here: they wait folded below the person's own.
          const open =
            searching || !(folded.get(key) ?? (section.kind === "plugins" && shown.length > 1));
          return (
            <SectionCard
              key={key}
              title={title}
              count={section.skills.length}
              open={open}
              onOpen={
                searching
                  ? null
                  : (next) => {
                      fold(key, !next);
                    }
              }
              form={
                group !== null && renaming?.id === group.id ? (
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
                ) : null
              }
              menu={
                group === null ? null : (
                  <MenuButton
                    className="icon-button"
                    label={t("skills.groupMenu", { group: group.name })}
                    items={[
                      {
                        type: "action",
                        key: "rename",
                        label: t("skills.groupRename"),
                        run: () => {
                          setRenaming({ id: group.id, text: group.name });
                        },
                      },
                      {
                        type: "action",
                        key: "delete",
                        label: t("skills.groupDelete", { group: group.name }),
                        run: () => {
                          saveGroups(removeGroup(data.groups, group.id));
                        },
                      },
                    ]}
                  >
                    <MoreIcon size={16} />
                  </MenuButton>
                )
              }
              state={overall(section.skills, installed)}
              onSwitch={(enabled) => {
                switchSkills(key, section.skills, null, enabled);
              }}
              error={switchError?.at === key ? switchError.text : null}
            >
              {section.skills.map((skill) => (
                <SkillRow
                  key={skill.name}
                  skill={skill}
                  groups={data.groups}
                  installed={installed}
                  names={names}
                  badgeFor={badgeFor}
                  language={language}
                  now={now}
                  agent={agent}
                  open={openSkills.has(skill.name)}
                  onOpen={(next) => {
                    setOpenSkills((current) => {
                      const changed = new Set(current);
                      if (next) changed.add(skill.name);
                      else changed.delete(skill.name);
                      return changed;
                    });
                  }}
                  error={switchError?.at === `skill:${skill.name}` ? switchError.text : null}
                  onSwitch={(program, enabled) => {
                    switchSkills(`skill:${skill.name}`, [skill], program, enabled);
                  }}
                  onGroup={(groupId) => {
                    moveTo(data.groups, skill.name, groupId);
                  }}
                  onNewGroup={() => {
                    setNaming({ text: "", skill: skill.name });
                  }}
                  groupForm={naming?.skill === skill.name ? newGroupForm : null}
                  onTask={start}
                />
              ))}
            </SectionCard>
          );
        })}
      </div>

      {data.problems.length > 0 && (
        <Advanced summary={`${t("skills.problems")} (${String(data.problems.length)})`}>
          <ul className="skills-problems">
            {data.problems.map((problem) => (
              <li key={`${problem.folder ?? ""}|${problem.dir}|${problem.entry}`}>
                {placeText(problem.folder, problem.dir)}
                {" / "}
                <strong>{problem.entry}</strong>
                <span className="muted">{t(PROBLEM_TEXTS[problem.problem])}</span>
              </li>
            ))}
          </ul>
        </Advanced>
      )}
    </>
  );
}

/** What skills are, and a new one: the button opens the choice of agent and place below it. */
function NewSkill({
  agents,
  agent,
  projects,
  onAgent,
  onCreate,
}: {
  agents: readonly Profile[];
  agent: Profile | undefined;
  projects: readonly string[];
  onAgent: (id: string) => void;
  onCreate: (folder: string | null) => void;
}) {
  const t = useT();
  const id = useId();
  const anchor = useSettingAnchor("skillNew");
  const [clicked, setClicked] = useState<boolean | null>(null);
  const [scope, setScope] = useState("");
  const open = clicked ?? false;
  return (
    <div
      className={anchor.flash ? "skills-top setting-flash" : "skills-top"}
      data-setting="skillNew"
    >
      <div className="skills-top-line">
        <p className="muted">
          {t("skills.intro")}
          {agent === undefined && ` ${t("skills.noAgent")}`}
        </p>
        {agent !== undefined && (
          <button
            type="button"
            className="primary-button skills-new-button"
            aria-expanded={open}
            aria-controls={open ? `${id}-new` : undefined}
            onClick={() => {
              setClicked(!open);
            }}
          >
            <PlusIcon size={14} /> {t("skills.new")}
          </button>
        )}
      </div>
      {open && agent !== undefined && (
        <div
          id={`${id}-new`}
          className="setting-card skills-new"
          role="group"
          aria-label={t("skills.newWithAgent")}
        >
          <p>{t("skills.newHelp")}</p>
          <div className="skills-new-line">
            {agents.length > 1 && (
              <select
                className="select"
                aria-label={t("skills.agent")}
                value={agent.id}
                onChange={(event) => {
                  onAgent(event.currentTarget.value);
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
              onClick={() => {
                onCreate(scope === "" ? null : scope);
              }}
            >
              {t("skills.create")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Something that went wrong, with what to do about it. */
function Message({ alert = false, children }: { alert?: boolean; children: ReactNode }) {
  return (
    <div
      className={alert ? "skills-message alert" : "skills-message"}
      role={alert ? "alert" : undefined}
    >
      <AlertIcon size={16} />
      <div className="skills-message-text">{children}</div>
    </div>
  );
}

/** One group's card: its title folds it, its switch turns every skill in it on or off. */
function SectionCard({
  title,
  count,
  open,
  onOpen,
  form,
  menu,
  state,
  onSwitch,
  error,
  children,
}: {
  title: string;
  count: number;
  open: boolean;
  /** `null`: cannot be folded right now (a search shows its hits). */
  onOpen: ((open: boolean) => void) | null;
  /** The form that renames the group, in place of its title. */
  form: ReactNode;
  menu: ReactNode;
  state: "on" | "off" | "mixed" | null;
  onSwitch: (enabled: boolean) => void;
  error: string | null;
  children: ReactNode;
}) {
  const t = useT();
  const id = useId();
  const heading = (
    <>
      <span className="skills-section-name">{title}</span>
      <span className="skills-chip">{count}</span>
    </>
  );
  return (
    <section className="skills-section" aria-label={title}>
      <header className="skills-section-head">
        {form ?? (
          <h4 className="skills-section-title">
            {onOpen === null ? (
              <span className="skills-section-open">{heading}</span>
            ) : (
              <button
                type="button"
                className="skills-section-open"
                aria-expanded={open}
                aria-controls={open ? `${id}-list` : undefined}
                onClick={() => {
                  onOpen(!open);
                }}
              >
                <span className={open ? "look-chevron open" : "look-chevron"} aria-hidden="true">
                  <ChevronIcon size={14} />
                </span>
                {heading}
              </button>
            )}
          </h4>
        )}
        {form === null && menu}
        {form === null && state !== null && (
          <label className="skills-switch">
            <span aria-hidden="true">
              {t(state === "mixed" ? "skills.mixed" : "skills.groupAll")}
            </span>
            <Switch
              checked={state !== "off"}
              label={
                state === "mixed"
                  ? `${t("skills.groupSwitch", { group: title })} (${t("skills.mixed")})`
                  : t("skills.groupSwitch", { group: title })
              }
              onChange={onSwitch}
            />
          </label>
        )}
      </header>
      {error !== null && (
        <p className="error-text skills-row-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <div id={`${id}-list`} className={count === 0 ? "skills-card empty" : "skills-card"}>
          {count === 0 ? (
            <p className="muted">{t("skills.groupEmpty")}</p>
          ) : (
            <ul className="skills-list">{children}</ul>
          )}
        </div>
      )}
    </section>
  );
}
