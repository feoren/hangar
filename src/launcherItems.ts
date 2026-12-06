// Entries of quick access (Ctrl+Shift+P). Pure: everything it needs comes in through the context,
// so the rules for which entries are primary (shown without a query) and which are disabled can
// be tested without React.

import type { ReactNode } from "react";

import { commandLauncherItems } from "./agentCommands";
import type { AppearanceSetting } from "./appearance";
import { appearanceCommands } from "./appearanceMenu";
import type { AgentCommand, NoteFolder, PathEntry, Profile } from "./api";
import type { MenuGroup, MenuItem } from "./AppMenu";
import { folderName } from "./folders";
import { teamCapable } from "./startMode";
import { shortPath } from "./format";
import type { CommitSummary } from "./gitHistory";
import type { AgentDef } from "./subAgentLibrary";
import type { Translate } from "./i18n";
import type { LauncherItem } from "./LauncherDialog";
import type { NoteFolderInfo } from "./notes";
import type { QueueOffer } from "./sessionMenu";
import type { SessionView } from "./sessions";
import { plainText, SETTINGS_CATALOG, type SettingId } from "./settingsCatalog";
import { SECTION_NAMES, SETTINGS_SECTIONS, type SettingsSection } from "./settingsSections";
import { snippetLabel, type Snippet } from "./snippets";
import { LAYOUT_IDS, LAYOUT_NAMES, type LayoutId } from "./snapLayouts";
import type { WorkspaceTemplate } from "./templates";

/** A working entry of the app menu, as a command of quick access. */
export interface MenuCommand {
  label: string;
  /** Menu and submenu names above the entry, e.g. ["View"]. */
  path: string[];
  shortcut?: string;
  run: () => void;
}

/**
 * The entries of the app menu that can run right now, in menu order. Disabled entries are left
 * out: quick access shows only what works.
 */
export function menuCommands(groups: readonly MenuGroup[]): MenuCommand[] {
  const commands: MenuCommand[] = [];
  const walk = (items: readonly MenuItem[], path: string[]) => {
    for (const item of items) {
      if (item.type === "separator" || item.disabled === true) continue;
      if (item.type === "submenu") {
        walk(item.items, [...path, item.label]);
        continue;
      }
      commands.push({
        label: item.label,
        path,
        ...(item.shortcut === undefined ? {} : { shortcut: item.shortcut }),
        run: item.run,
      });
    }
  };
  for (const group of groups) walk(group.items, [group.label]);
  return commands;
}

/** Files (no folders) of the active session's path index; found only by searching. */
export function fileItems(
  entries: readonly PathEntry[],
  open: (path: string) => void,
  icon: ReactNode,
): LauncherItem[] {
  return entries
    .filter((entry) => entry.kind === "file")
    .map((entry) => {
      const slash = entry.path.lastIndexOf("/");
      const name = entry.path.slice(slash + 1);
      return {
        key: `file:${entry.path}`,
        section: "files",
        label: name,
        ...(slash < 0 ? {} : { detail: entry.path.slice(0, slash) }),
        icon,
        run: () => {
          open(entry.path);
        },
      };
    });
}

/** Recent commits of the active session's folder; found by subject, id or author. */
export function commitItems(
  commits: readonly CommitSummary[],
  open: (sha: string) => void,
  t: Translate,
  icon: ReactNode,
): LauncherItem[] {
  return commits.map((commit) => ({
    key: `commit:${commit.sha}`,
    section: "commits",
    label: commit.subject === "" ? t("history.noSubject") : commit.subject,
    detail: commit.shortSha,
    keywords: `${commit.sha} ${commit.author}`,
    icon,
    run: () => {
      open(commit.sha);
    },
  }));
}

export interface LauncherContext {
  sessions: readonly SessionView[];
  /** Program name per profile ID, a search keyword for its sessions. */
  programName: (profileId: string) => string | undefined;
  startable: readonly Profile[];
  /**
   * Folders to start in, each once (`startPlaces`): the start target first, then running
   * projects, favorites and recent folders. `worktree`: the folder lies in a git repository.
   */
  places: readonly { path: string; worktree: boolean }[];
  noteFolders: readonly NoteFolderInfo[];
  snippets: readonly Snippet[];
  /** A snippet can go into the visible session (its process runs). */
  canInsert: boolean;
  snapLayout: LayoutId;
  canBroadcast: boolean;
  changesOpen: boolean;
  t: Translate;
  badge: (profileId: string) => ReactNode;
  /** A session's look (SessionLook.tsx: a sub-agent session wears its figure); missing: `badge`. */
  sessionIcon?: (session: SessionView) => ReactNode;
  notesIcon: ReactNode;
  activate: (id: number) => void;
  start: (profile: Profile, folder: string) => void;
  /**
   * A team session (startMode.ts): its own worktree, the agent gate, visible to the team. `null`
   * without a team to be in (teamPlan.ts): no team entries then.
   */
  startAsTeam: ((profile: Profile, folder: string) => void) | null;
  /**
   * Starting Claude Code as a sub-agent definition (subAgentLibrary.ts): the definitions a session
   * in `folder` can run as, each with its figure. Missing: no such entries.
   */
  subAgentStarts?: {
    defsFor: (folder: string) => readonly AgentDef[];
    icon: (def: AgentDef) => ReactNode;
    /** A project definition's origin in words, `null` for a global one. */
    origin: (def: AgentDef) => string | null;
    start: (profile: Profile, folder: string, agent: string) => void;
  };
  /** Workspace templates: each starts its whole set of sessions. */
  templates: readonly WorkspaceTemplate[];
  templateIcon: ReactNode;
  startTemplate: (id: string) => void;
  toggleChanges: () => void;
  openNotes: (folder: NoteFolder) => void;
  insertSnippet: (snippet: Snippet) => void;
  setSnapLayout: (layout: LayoutId) => void;
  /** Opens the layout picker for the active session; `null` without sessions. */
  openSnapPicker: (() => void) | null;
  openBroadcast: () => void;
  /**
   * Sub-agent view of the active session: `null` when it has no sub-agents and no view is open;
   * `shown` makes the entry hide the view.
   */
  subAgents: { shown: boolean; toggle: () => void } | null;
  /** The crew column of the active session (only with sub-agents): show or hide it. */
  crew?: { shown: boolean; toggle: () => void } | null;
  /**
   * The active session's queued message (sessionMenu.ts queueOffer): `offer` queues one, `queued`
   * edits it; `null` hides the entry (no working agent session, or attention off).
   */
  queue: { offer: QueueOffer; open: () => void } | null;
  /**
   * The active session's agent commands (agentCommands.ts `sessionCommands`); `null` when it
   * offers none. `run` sends one, asking first where the command says so.
   */
  agentCommands: {
    commands: readonly AgentCommand[];
    sessionTitle: string;
    programName: string;
    run: (command: AgentCommand) => void;
  } | null;
  /** Opens the Settings dialog on this section. */
  openSettings: (section: SettingsSection) => void;
  /** Opens the Settings dialog on this one setting, which lights up there. */
  openSetting?: (setting: SettingId) => void;
  /**
   * The appearance (ADR 0043): one entry per choice, "Theme: Paper", which stores it at once.
   * Missing: no such entries.
   */
  appearance?: { current: AppearanceSetting; choose: (setting: AppearanceSetting) => void };
  /** The app menu: its working entries become commands, so every action can be found here. */
  menu: readonly MenuGroup[];
  /** Labels of menu entries that quick access leaves out (e.g. the one that opens it). */
  skipLabels: readonly string[];
}

export function buildLauncherItems(ctx: LauncherContext): LauncherItem[] {
  const { t } = ctx;
  const items: LauncherItem[] = [];
  for (const session of ctx.sessions) {
    items.push({
      key: `session:${String(session.id)}`,
      section: "sessions",
      label: [session.marker?.emoji, session.title].filter(Boolean).join(" "),
      detail: shortPath(session.cwd),
      keywords: [ctx.programName(session.profileId) ?? "", session.cwd].join(" "),
      primary: true,
      icon: ctx.sessionIcon?.(session) ?? ctx.badge(session.profileId),
      run: () => {
        ctx.activate(session.id);
      },
    });
  }
  // Templates first among the starts: one entry starts a whole set of sessions.
  for (const template of ctx.templates) {
    items.push({
      key: `template:${template.id}`,
      section: "start",
      label: t("templates.startNamed", { name: template.name }),
      detail: t("templates.count", { count: template.sessions.length }),
      keywords: `template workspace ${template.sessions.map((entry) => entry.folder).join(" ")}`,
      primary: true,
      icon: ctx.templateIcon,
      run: () => {
        ctx.startTemplate(template.id);
      },
    });
  }
  // Program in project: the start target first, then running projects, favorites, recent.
  const target = ctx.places[0]?.path ?? null;
  for (const place of ctx.places) {
    for (const profile of ctx.startable) {
      items.push({
        key: `start:${profile.id}:${place.path}`,
        section: "start",
        label: t("launcher.startIn", { program: profile.name, folder: folderName(place.path) }),
        detail: shortPath(place.path),
        keywords: place.path,
        // Without sessions, the programs in the target folder are the obvious next step.
        primary: ctx.sessions.length === 0 && place.path === target,
        icon: ctx.badge(profile.id),
        run: () => {
          ctx.start(profile, place.path);
        },
      });
    }
  }
  // Sub-agent starts: found by searching for the agent, its description or the folder.
  const agentStarts = ctx.subAgentStarts;
  if (agentStarts !== undefined) {
    for (const place of ctx.places) {
      for (const profile of ctx.startable) {
        if (profile.takesAgent !== true) continue;
        for (const def of agentStarts.defsFor(place.path)) {
          // A project's own definition says so: it may override the global one.
          const origin = agentStarts.origin(def);
          items.push({
            key: `agent:${profile.id}:${def.name}:${place.path}`,
            section: "start",
            label: t("subAgentLib.startAsIn", {
              program: profile.name,
              agent: def.name,
              folder: folderName(place.path),
            }),
            detail:
              origin === null ? shortPath(place.path) : `${origin} · ${shortPath(place.path)}`,
            keywords: `${place.path} sub-agent subagent ${def.description.slice(0, 200)}`,
            icon: agentStarts.icon(def),
            run: () => {
              agentStarts.start(profile, place.path, def.name);
            },
          });
        }
      }
    }
  }
  // Team sessions only where git allows a worktree and only for programs that can be one, and
  // only for people in a team.
  const startAsTeam = ctx.startAsTeam;
  for (const place of startAsTeam === null ? [] : ctx.places) {
    if (!place.worktree) continue;
    for (const profile of ctx.startable) {
      if (!teamCapable(profile)) continue;
      items.push({
        key: `team:${profile.id}:${place.path}`,
        section: "start",
        label: t("launcher.startAsTeam", {
          program: profile.name,
          folder: folderName(place.path),
        }),
        detail: shortPath(place.path),
        keywords: `${place.path} team worktree git`,
        icon: ctx.badge(profile.id),
        run: () => {
          startAsTeam?.(profile, place.path);
        },
      });
    }
  }
  for (const info of ctx.noteFolders) {
    if (info.noteCount === 0) continue;
    const folder: NoteFolder = { path: info.path };
    const label = info.path === null ? t("notes.general") : folderName(info.path);
    items.push({
      key: `notes:${info.folderKey}`,
      section: "notes",
      label: t("launcher.notesIn", { folder: label }),
      ...(info.path === null ? {} : { detail: shortPath(info.path) }),
      icon: ctx.notesIcon,
      run: () => {
        ctx.openNotes(folder);
      },
    });
  }
  for (const snippet of ctx.snippets) {
    items.push({
      key: `snippet:${snippet.id}`,
      section: "snippets",
      label: snippetLabel(snippet),
      keywords: snippet.text.slice(0, 200),
      primary: true,
      disabled: !ctx.canInsert,
      ...(ctx.canInsert ? {} : { detail: t("launcher.noSession") }),
      run: () => {
        ctx.insertSnippet(snippet);
      },
    });
  }
  const openSnapPicker = ctx.openSnapPicker;
  items.push({
    key: "snap",
    section: "commands",
    label: t("snap.choose"),
    keywords: "layout snap split",
    primary: true,
    disabled: openSnapPicker === null,
    run: () => {
      openSnapPicker?.();
    },
  });
  for (const layout of LAYOUT_IDS) {
    items.push({
      key: `view:${layout}`,
      section: "commands",
      label: t("launcher.view", { mode: t(LAYOUT_NAMES[layout]) }),
      ...(layout === ctx.snapLayout ? { detail: t("folders.current") } : {}),
      keywords: "layout snap split",
      run: () => {
        ctx.setSnapLayout(layout);
      },
    });
  }
  const subAgents = ctx.subAgents;
  if (subAgents !== null) {
    items.push({
      key: "subAgents",
      section: "commands",
      label: subAgents.shown ? t("session.hideSubAgents") : t("session.showSubAgents"),
      keywords: "agents subagents task",
      primary: true,
      run: subAgents.toggle,
    });
  }
  const crew = ctx.crew ?? null;
  if (crew !== null) {
    items.push({
      key: "crew",
      section: "commands",
      label: crew.shown ? t("crew.hide") : t("crew.show"),
      keywords: "crew column figures sub-agents subagents",
      run: crew.toggle,
    });
  }
  const queue = ctx.queue;
  if (queue !== null && queue.offer !== null) {
    items.push({
      key: "queue",
      section: "commands",
      label: queue.offer === "offer" ? t("queue.add") : t("queue.edit"),
      keywords: "queue next later message prompt",
      run: queue.open,
    });
  }
  const agentCommands = ctx.agentCommands;
  if (agentCommands !== null) {
    items.push(
      ...commandLauncherItems(
        agentCommands.commands,
        { sessionTitle: agentCommands.sessionTitle, programName: agentCommands.programName },
        t,
        agentCommands.run,
      ),
    );
  }
  items.push({
    key: "changes",
    section: "commands",
    label: ctx.changesOpen ? t("changes.hide") : t("changes.show"),
    keywords: "git diff",
    run: ctx.toggleChanges,
  });
  items.push({
    key: "broadcast",
    section: "commands",
    label: t("menu.broadcast"),
    primary: true,
    disabled: !ctx.canBroadcast,
    run: ctx.openBroadcast,
  });
  // Appearances by name, found by searching ("theme", "dark", "paper"); the current one says so.
  const appearance = ctx.appearance;
  for (const command of appearance === undefined ? [] : appearanceCommands(t, appearance.current)) {
    items.push({
      key: command.id,
      section: "commands",
      label: command.label,
      ...(command.current ? { detail: t("folders.current") } : {}),
      keywords: "theme appearance color light dark",
      run: () => {
        appearance?.choose(command.setting);
      },
    });
  }
  for (const section of SETTINGS_SECTIONS) {
    items.push({
      key: `settings:${section}`,
      section: "settings",
      label: t(SECTION_NAMES[section]),
      detail: t("settings.title"),
      run: () => {
        ctx.openSettings(section);
      },
    });
  }
  // Every single setting, found by its name; the section says where it lives. Only by searching:
  // there are many, and without a query the list stays short.
  const openSetting = ctx.openSetting;
  for (const entry of openSetting === undefined ? [] : SETTINGS_CATALOG) {
    items.push({
      key: `setting:${entry.id}`,
      section: "settings",
      label: plainText(t(entry.label)),
      detail: `${t("settings.title")} › ${t(SECTION_NAMES[entry.section])}`,
      keywords: (entry.keywords ?? []).map((key) => plainText(t(key))).join(" "),
      run: () => {
        openSetting?.(entry.id);
      },
    });
  }
  // Every other menu entry that works right now. Entries the commands above already cover (same
  // label, or a layout already offered as "View: …") appear once.
  const known = new Set([
    ...items.filter((item) => item.section === "commands").map((item) => item.label),
    ...LAYOUT_IDS.map((layout) => t(LAYOUT_NAMES[layout])),
    ...ctx.skipLabels,
  ]);
  // The app menu's appearance submenu is covered by the entries above, under clearer names.
  const appearanceMenu = appearance === undefined ? null : t("settings.theme");
  for (const command of menuCommands(ctx.menu)) {
    if (known.has(command.label)) continue;
    if (appearanceMenu !== null && command.path.at(-1) === appearanceMenu) continue;
    known.add(command.label);
    const path = command.path.join(" › ");
    items.push({
      key: `menu:${path}:${command.label}`,
      section: "commands",
      label: command.label,
      detail: command.shortcut ?? path,
      keywords: path,
      run: command.run,
    });
  }
  return items;
}
