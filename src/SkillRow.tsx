// One skill in Settings, Skills (ADR 0039). Closed, a row answers three questions: what the skill
// is (name and one line), which agents read it (their badges; dimmed where it is switched off)
// and whether it is on (the switch, or a word where there is none). A click on the row opens the
// rest below it: the switch per agent, its group, hints, where it lies and the tasks for an agent.

import { useId, type ReactNode } from "react";

import type { Profile } from "./api";
import { Badge } from "./Badge";
import { folderName } from "./folders";
import { shortAge } from "./format";
import { useT, type MessageKey } from "./i18n";
import { AlertIcon, ChevronIcon, FolderIcon } from "./icons";
import type { PopupItem } from "./PopupMenu";
import type { BadgeLook } from "./programPrefs";
import { Switch } from "./SettingsParts";
import { MenuButton } from "./SkillParts";
import {
  canUpdate,
  groupOf,
  installedReaders,
  needsCheck,
  onlyInProjects,
  overall,
  placeText,
  skillControl,
  skillTask,
  visibleSwitches,
  type Skill,
  type SkillControl,
  type SkillGroup,
  type SkillNote,
  type SkillTask,
  type SwitchState,
} from "./skills";

const NOTE_TEXTS: Record<SkillNote, MessageKey> = {
  scripts: "skills.note.scripts",
  allowedTools: "skills.note.allowedTools",
  hooks: "skills.note.hooks",
  noDescription: "skills.note.noDescription",
  nameMismatch: "skills.note.nameMismatch",
  managed: "skills.note.managed",
};

/** The word where a skill has no switch. */
const CONTROL_WORDS: Record<Exclude<SkillControl, "switch">, MessageKey> = {
  unread: "skills.stateUnread",
  plugin: "skills.statePlugin",
  managed: "skills.stateManaged",
  none: "skills.stateNone",
};

/** Badges in a closed row; the rest is a count, so the row stays one line. */
const MAX_BADGES = 4;

interface Props {
  skill: Skill;
  groups: readonly SkillGroup[];
  installed: ReadonlySet<string>;
  names: ReadonlyMap<string, string>;
  badgeFor: (profileId: string) => BadgeLook;
  /** UI language, for "last used". */
  language: string;
  now: number;
  /** The agent that gets the tasks; without one none are offered. */
  agent: Profile | undefined;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Why the last switch of this skill did not work. */
  error: string | null;
  /** Switches the skill in `program`, or in every program with a switch (`null`). */
  onSwitch: (program: string | null, enabled: boolean) => void;
  onGroup: (groupId: string | null) => void;
  onNewGroup: () => void;
  /** The form for a new group, while one is named for this skill. */
  groupForm: ReactNode;
  onTask: (task: SkillTask | null) => void;
}

export function SkillRow(props: Props) {
  const { skill, installed, names, badgeFor, open, onOpen, error, onSwitch } = props;
  const t = useT();
  const id = useId();
  const switches = visibleSwitches(skill, installed);
  const control = skillControl(skill, installed);
  const state = overall([skill], installed);
  const readers = installedReaders(skill, installed);
  const only = switches.length === 1 ? switches[0] : undefined;
  const programName = (program: string) => names.get(program) ?? program;
  const stateIn = (program: string) => switches.find((info) => info.program === program)?.state;
  const readBy =
    readers.length === 0
      ? t("skills.readByNone")
      : t("skills.readBy", { programs: readers.map(programName).join(", ") });
  const folders = onlyInProjects(skill);
  const quiet = state === "off" || control === "unread";
  const className = `skills-row${quiet ? " quiet" : ""}${open ? " open" : ""}`;

  return (
    <li className={className} data-skill={skill.name}>
      <div className="skills-row-line">
        <button
          type="button"
          className="skills-row-open"
          aria-expanded={open}
          aria-controls={open ? `${id}-details` : undefined}
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-chips ${id}-desc ${id}-agents`}
          onClick={() => {
            onOpen(!open);
          }}
        >
          <span className={open ? "look-chevron open" : "look-chevron"} aria-hidden="true">
            <ChevronIcon size={14} />
          </span>
          <span className="skills-row-text">
            <span className="skills-row-title">
              <span id={`${id}-name`} className="skills-name">
                {skill.name}
              </span>
              <span id={`${id}-chips`} className="skills-chips">
                {state === "mixed" && <span className="skills-chip">{t("skills.mixed")}</span>}
                {switches.some((info) => info.state === "limited") && (
                  <span className="skills-chip">{t("skills.limited")}</span>
                )}
                {needsCheck(skill) && (
                  <span className="skills-chip warn">
                    <AlertIcon size={12} />
                    {t("skills.check")}
                  </span>
                )}
                {folders.length > 0 && (
                  <span
                    className="skills-chip"
                    title={t("skills.scopeProject", { folder: folders.join(", ") })}
                  >
                    <FolderIcon size={12} />
                    {folders.map(folderName).join(", ")}
                  </span>
                )}
              </span>
            </span>
            <span id={`${id}-desc`} className={open ? "skills-desc open" : "skills-desc"}>
              {skill.description === "" ? t("skills.note.noDescription") : skill.description}
            </span>
          </span>
          <span className="skills-badges" title={readBy}>
            <span id={`${id}-agents`} className="sr-only">
              {readBy}
            </span>
            {readers.slice(0, MAX_BADGES).map((program) => (
              <span
                key={program}
                className={stateIn(program) === "off" ? "skills-badge off" : "skills-badge"}
                aria-hidden="true"
              >
                <Badge look={badgeFor(program)} />
              </span>
            ))}
            {readers.length > MAX_BADGES && (
              <span className="skills-badge-more" aria-hidden="true">
                +{readers.length - MAX_BADGES}
              </span>
            )}
          </span>
        </button>
        {control === "switch" ? (
          <label className="skills-switch">
            <Switch
              checked={state !== "off"}
              label={
                only === undefined
                  ? t("skills.switchAll", { skill: skill.name })
                  : t("skills.switchLabel", {
                      skill: skill.name,
                      program: programName(only.program),
                    })
              }
              onChange={(checked) => {
                onSwitch(null, checked);
              }}
            />
          </label>
        ) : (
          <span className="skills-word">{t(CONTROL_WORDS[control])}</span>
        )}
      </div>
      {error !== null && (
        <p className="error-text skills-row-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <div id={`${id}-details`} className="skills-details">
          <SkillDetails {...props} readers={readers} stateIn={stateIn} programName={programName} />
        </div>
      )}
    </li>
  );
}

function SkillDetails({
  skill,
  groups,
  badgeFor,
  language,
  now,
  agent,
  onSwitch,
  onGroup,
  onNewGroup,
  groupForm,
  onTask,
  installed,
  readers,
  stateIn,
  programName,
}: Props & {
  readers: readonly string[];
  stateIn: (program: string) => SwitchState | undefined;
  programName: (program: string) => string;
}) {
  const t = useT();
  const switchable = visibleSwitches(skill, installed).length > 0;
  const current = groupOf(groups, skill.name);
  const groupLabel = t("skills.groupChoose", { group: current?.name ?? t("skills.groupNone") });
  const limited = readers.some((program) => stateIn(program) === "limited");
  const hints: { key: string; text: string; warn: boolean }[] = [
    ...(skill.differs ? [{ key: "differs", text: t("skills.differs"), warn: true }] : []),
    ...(limited ? [{ key: "limited", text: t("skills.limitedHint"), warn: false }] : []),
    // A missing description already stands in its place in the row.
    ...skill.notes
      .filter((note) => note !== "noDescription")
      .map((note) => ({ key: note, text: t(NOTE_TEXTS[note]), warn: note === "nameMismatch" })),
  ];
  // A plugin's skill lies in the plugin's install, not below the home folder; the plugin line
  // names it instead of a made-up path.
  const places = skill.places
    .filter((place) => place.scope !== "plugin")
    .map((place) =>
      place.link === null
        ? placeText(place.folder, place.dir)
        : `${placeText(place.folder, place.dir)} (${t("skills.linkedTo", {
            place: placeText(place.link.folder, place.link.dir),
          })})`,
    );
  const facts: string[] = [];
  if (readers.length === 0) facts.push(t("skills.readByNone"));
  if (skill.origin?.kind === "plugin") {
    facts.push(t("skills.plugin", { plugin: skill.origin.detail ?? "" }));
  }
  if (skillControl(skill, installed) === "none" && !skill.notes.includes("nameMismatch")) {
    facts.push(t("skills.noSwitch"));
  }
  if (places.length > 0) facts.push(t("skills.place", { place: places.join(", ") }));
  if (skill.origin !== null && skill.origin.kind !== "plugin") {
    facts.push(t("skills.origin", { origin: skill.origin.detail ?? t("skills.originGit") }));
  }
  if (skill.usage !== null) {
    const { count, lastUsedAt } = skill.usage;
    facts.push(
      t("skills.usage", {
        count,
        when: lastUsedAt > 0 ? shortAge(lastUsedAt, now, language) : "-",
      }),
    );
  }
  if (switchable) facts.push(t("skills.switchScope"));
  const groupItems: PopupItem[] = [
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
    { type: "separator", key: "separator" },
    { type: "action", key: "new", label: `${t("skills.newGroup")} …`, run: onNewGroup },
  ];

  return (
    <>
      {readers.length > 0 && (
        <ul className="skills-agents">
          {readers.map((program) => {
            const state = stateIn(program);
            return (
              <li key={program} className="skills-agent">
                <Badge look={badgeFor(program)} />
                <span className="skills-agent-name">{programName(program)}</span>
                {/* With one agent the row's own switch says it all. */}
                {switchable &&
                  readers.length > 1 &&
                  (state === undefined ? (
                    <span className="skills-word">{t("skills.stateNone")}</span>
                  ) : (
                    <label className="skills-switch">
                      <Switch
                        checked={state !== "off"}
                        label={t("skills.switchLabel", {
                          skill: skill.name,
                          program: programName(program),
                        })}
                        onChange={(checked) => {
                          onSwitch(program, checked);
                        }}
                      />
                    </label>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
      {hints.length > 0 && (
        <ul className="skills-hints">
          {hints.map((hint) => (
            <li key={hint.key}>
              {hint.warn && <AlertIcon size={14} />}
              <span>{hint.text}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="skills-facts">
        {facts.map((fact) => (
          <p key={fact}>{fact}</p>
        ))}
      </div>
      {groupForm}
      <div className="skills-actions">
        <MenuButton
          className="secondary-button with-icon skills-group-button"
          label={groupLabel}
          items={groupItems}
        >
          <span>{groupLabel}</span>
          <span className="skills-menu-chevron" aria-hidden="true">
            <ChevronIcon size={12} />
          </span>
        </MenuButton>
        {skill.managed && agent !== undefined && (
          <>
            <button
              type="button"
              className="secondary-button with-icon"
              onClick={() => {
                onTask(skillTask("revise", agent.id, skill));
              }}
            >
              <span className="skills-badge" aria-hidden="true">
                <Badge look={badgeFor(agent.id)} />
              </span>
              {t("skills.revise")}
            </button>
            {canUpdate(skill) && (
              <button
                type="button"
                className="secondary-button with-icon"
                onClick={() => {
                  onTask(skillTask("update", agent.id, skill));
                }}
              >
                <span className="skills-badge" aria-hidden="true">
                  <Badge look={badgeFor(agent.id)} />
                </span>
                {t("skills.update")}
              </button>
            )}
          </>
        )}
      </div>
    </>
  );
}
