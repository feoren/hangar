import { describe, expect, it, vi } from "vitest";

import type { Profile } from "./api";
import { APPEARANCE_SETTINGS } from "./appearance";
import { createTranslator } from "./i18n";
import type { MenuGroup } from "./AppMenu";
import type { LauncherItem } from "./LauncherDialog";
import {
  buildLauncherItems,
  commitItems,
  fileItems,
  menuCommands,
  type LauncherContext,
} from "./launcherItems";
import { flatEntries, rankEntries } from "./launcher";
import type { SessionView } from "./sessions";
import { SETTING_IDS } from "./settingsCatalog";
import type { AgentDef } from "./subAgentLibrary";

function profile(id: string, teamCapable = false): Profile {
  return {
    teamCapable,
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
  };
}

function session(id: number): SessionView {
  return {
    id,
    profileId: "claude",
    title: `Claude ${String(id)}`,
    cwd: "C:\\src\\hangar",
    status: "running",
    exitCode: null,
    createdAt: 0,
  };
}

function context(patch: Partial<LauncherContext> = {}): LauncherContext {
  return {
    sessions: [],
    programName: () => undefined,
    startable: [profile("claude", true), profile("pwsh")],
    places: [
      { path: "C:\\src\\hangar", worktree: false },
      { path: "C:\\src\\notes", worktree: false },
    ],
    noteFolders: [],
    snippets: [{ id: "a", text: "Write tests" }],
    canInsert: false,
    snapLayout: "single",
    canBroadcast: false,
    changesOpen: false,
    t: createTranslator("en"),
    badge: () => null,
    notesIcon: null,
    activate: vi.fn(),
    start: vi.fn(),
    startAsTeam: vi.fn(),
    templates: [],
    templateIcon: null,
    startTemplate: vi.fn(),
    toggleChanges: vi.fn(),
    openNotes: vi.fn(),
    insertSnippet: vi.fn(),
    setSnapLayout: vi.fn(),
    openSnapPicker: null,
    openBroadcast: vi.fn(),
    subAgents: null,
    queue: null,
    agentCommands: null,
    openSettings: vi.fn(),
    menu: [],
    skipLabels: [],
    ...patch,
  };
}

describe("sub-agent starts", () => {
  const def = (name: string): AgentDef => ({
    name,
    description: `${name} work`,
    model: null,
    color: null,
    tools: [],
    scope: "global",
    folder: null,
    file: `${name}.md`,
  });

  it("offers each agent in each place, only for programs that take one", () => {
    const start = vi.fn();
    const claude = { ...profile("claude"), takesAgent: true };
    const items = buildLauncherItems(
      context({
        startable: [claude, profile("pwsh")],
        subAgentStarts: {
          defsFor: (folder) => (folder.endsWith("hangar") ? [def("backend"), def("tester")] : []),
          icon: () => null,
          origin: (def) => (def.scope === "project" ? "from project hangar" : null),
          start,
        },
      }),
    );
    const agents = items.filter((item) => item.key.startsWith("agent:"));
    expect(agents.map((item) => item.label)).toEqual([
      "Start claude as backend in hangar",
      "Start claude as tester in hangar",
    ]);
    expect(agents.every((item) => item.primary !== true)).toBe(true);
    expect(agents[0]?.keywords).toContain("backend work");
    agents[1]?.run();
    expect(start).toHaveBeenCalledWith(claude, "C:\\src\\hangar", "tester");
  });

  it("shows a session's own look where one is given, else its program's badge", () => {
    const sessions = [session(1)];
    const plain = buildLauncherItems(context({ sessions, badge: () => "badge" }));
    expect(plain.find((item) => item.key === "session:1")?.icon).toBe("badge");
    const looked = buildLauncherItems(
      context({ sessions, badge: () => "badge", sessionIcon: (s) => `look ${String(s.id)}` }),
    );
    expect(looked.find((item) => item.key === "session:1")?.icon).toBe("look 1");
  });

  it("offers none without the library", () => {
    const claude = { ...profile("claude"), takesAgent: true };
    const items = buildLauncherItems(context({ startable: [claude] }));
    expect(items.some((item) => item.key.startsWith("agent:"))).toBe(false);
  });
});

describe("quick access beyond sessions", () => {
  it("offers every settings section", () => {
    const openSettings = vi.fn();
    const items = buildLauncherItems(context({ openSettings }));
    const settings = items.filter((item) => item.section === "settings");
    expect(settings.map((item) => item.key)).toEqual([
      "settings:general",
      "settings:security",
      "settings:appearance",
      "settings:attention",
      "settings:programs",
      "settings:providers",
      "settings:subAgents",
      "settings:skills",
      "settings:snippets",
      "settings:dictation",
      "settings:account",
      "settings:updates",
    ]);
    settings[1]?.run();
    expect(openSettings).toHaveBeenCalledWith("security");
  });

  it("offers every single setting by its name, only when searched", () => {
    const openSetting = vi.fn();
    const items = buildLauncherItems(context({ openSetting }));
    const settings = items.filter((item) => item.key.startsWith("setting:"));
    expect(settings.length).toBe(SETTING_IDS.length);
    expect(settings.every((item) => item.primary !== true)).toBe(true);
    const ranked = flatEntries(rankEntries(items, "cursor"));
    const cursor = ranked.find((item) => item.key === "setting:cursor");
    expect(cursor?.detail).toBe("Settings › Appearance");
    cursor?.run();
    expect(openSetting).toHaveBeenCalledWith("cursor");
  });

  it("offers no single settings without a way to open them", () => {
    const items = buildLauncherItems(context());
    expect(items.some((item) => item.key.startsWith("setting:"))).toBe(false);
  });

  it("turns working menu entries into commands, once each", () => {
    const run = vi.fn();
    const t = createTranslator("en");
    const menu: MenuGroup[] = [
      {
        label: "File",
        items: [
          { type: "action", label: t("menu.launcher"), run },
          { type: "action", label: "Pick folder", run },
          { type: "separator" },
          { type: "action", label: "Restart", disabled: true, run },
          {
            type: "submenu",
            label: "New session",
            items: [{ type: "action", label: "Codex", run }],
          },
        ],
      },
      {
        label: "View",
        items: [
          { type: "action", label: "Overview of all sessions", shortcut: "Ctrl+Shift+M", run },
          // Already a command of its own and a layout offered as "View: …".
          { type: "action", label: t("changes.show"), run },
          { type: "action", label: "One session", run },
        ],
      },
    ];
    const items = buildLauncherItems(context({ menu, skipLabels: [t("menu.launcher")] }));
    const fromMenu = items.filter((item) => item.key.startsWith("menu:"));
    expect(fromMenu.map((item) => [item.label, item.detail])).toEqual([
      ["Pick folder", "File"],
      ["Codex", "File › New session"],
      ["Overview of all sessions", "Ctrl+Shift+M"],
    ]);
    expect(fromMenu.every((item) => item.section === "commands")).toBe(true);
  });

  it("finds the entries of submenus and says where a short name belongs", () => {
    const t = createTranslator("en");
    const run = vi.fn();
    const menu: MenuGroup[] = [
      {
        label: t("menu.view"),
        items: [
          {
            type: "submenu",
            label: t("rowLines.label"),
            items: [{ type: "action", label: t("rowLines.four"), run }],
          },
          {
            type: "submenu",
            label: t("settings.fontSize"),
            items: [
              { type: "action", label: t("menu.fontBigger"), shortcut: "Ctrl+Plus", run },
              { type: "action", label: t("menu.fontReset"), run },
            ],
          },
        ],
      },
    ];
    const items = buildLauncherItems(context({ menu }));
    const fromMenu = items.filter((item) => item.key.startsWith("menu:"));
    expect(fromMenu.map((item) => [item.label, item.detail, item.keywords])).toEqual([
      ["4 lines", "View › Lines per session", "View › Lines per session"],
      ["Larger text", "Ctrl+Plus", "View › Text size"],
      ["Default text size", "View › Text size", "View › Text size"],
    ]);
  });

  it("lists files, not folders, by name with their folder", () => {
    const open = vi.fn();
    const items = fileItems(
      [
        { path: "src", kind: "dir" },
        { path: "src/App.tsx", kind: "file" },
        { path: "README.md", kind: "file" },
      ],
      open,
      null,
    );
    expect(items.map((item) => [item.label, item.detail])).toEqual([
      ["App.tsx", "src"],
      ["README.md", undefined],
    ]);
    expect(items.every((item) => item.primary !== true)).toBe(true);
    items[0]?.run();
    expect(open).toHaveBeenCalledWith("src/App.tsx");
  });

  it("finds commits by subject and id", () => {
    const open = vi.fn();
    const sha = "a".repeat(40);
    const items = commitItems(
      [
        {
          sha,
          shortSha: "aaaaaaa",
          subject: "",
          author: "Ada",
          authoredAt: 0,
          pushed: true,
        },
      ],
      open,
      createTranslator("en"),
      null,
    );
    expect(items[0]?.label).toBe("(no subject)");
    expect(items[0]?.keywords).toContain(sha);
    items[0]?.run();
    expect(open).toHaveBeenCalledWith(sha);
  });

  it("leaves out everything of a disabled submenu", () => {
    const run = vi.fn();
    const commands = menuCommands([
      {
        label: "File",
        items: [
          {
            type: "submenu",
            label: "Export",
            disabled: true,
            items: [{ type: "action", label: "Text", run }],
          },
        ],
      },
    ]);
    expect(commands).toEqual([]);
  });
});

describe("buildLauncherItems", () => {
  it("makes programs in the current folder primary only while no session runs", () => {
    const empty = buildLauncherItems(context());
    const primaryStarts = empty.filter((item) => item.section === "start" && item.primary === true);
    expect(primaryStarts.map((item) => item.key)).toEqual([
      "start:claude:C:\\src\\hangar",
      "start:pwsh:C:\\src\\hangar",
    ]);

    const busy = buildLauncherItems(context({ sessions: [session(1)] }));
    expect(busy.some((item) => item.section === "start" && item.primary === true)).toBe(false);
    expect(busy.find((item) => item.key === "session:1")?.primary).toBe(true);
  });

  it("offers every program in every place", () => {
    const starts = buildLauncherItems(context()).filter((item) => item.section === "start");
    expect(starts).toHaveLength(4);
  });

  it("disables snippets without a running session and says why", () => {
    const off = buildLauncherItems(context()).find((item) => item.section === "snippets");
    expect(off?.disabled).toBe(true);
    expect(off?.detail).toBe(createTranslator("en")("launcher.noSession"));

    const on = buildLauncherItems(context({ canInsert: true })).find(
      (item) => item.section === "snippets",
    );
    expect(on?.disabled).toBe(false);
    expect(on?.detail).toBeUndefined();
  });

  it("disables broadcast without candidates and marks the current view", () => {
    const items = buildLauncherItems(context({ snapLayout: "mainStack" }));
    expect(items.find((item) => item.key === "broadcast")?.disabled).toBe(true);
    expect(items.find((item) => item.key === "view:mainStack")?.detail).toBe(
      createTranslator("en")("folders.current"),
    );
    expect(items.find((item) => item.key === "view:single")?.detail).toBeUndefined();
  });

  it("offers every snap layout and the picker only with a session", () => {
    const keys = buildLauncherItems(context())
      .filter((item) => item.key.startsWith("view:"))
      .map((item) => item.key);
    expect(keys).toEqual([
      "view:single",
      "view:pair",
      "view:triple",
      "view:mainStack",
      "view:quad",
      "view:rows",
    ]);
    expect(buildLauncherItems(context()).find((item) => item.key === "snap")?.disabled).toBe(true);
    const openSnapPicker = vi.fn();
    const ctx = context({ openSnapPicker });
    const snap = buildLauncherItems(ctx).find((item) => item.key === "snap");
    expect(snap?.disabled).toBe(false);
    snap?.run();
    expect(openSnapPicker).toHaveBeenCalledOnce();
  });

  it("skips note folders without notes", () => {
    const items = buildLauncherItems(
      context({
        noteFolders: [
          { path: null, folderKey: "general", noteCount: 0, updatedAt: null },
          { path: "C:\\src\\hangar", folderKey: "h", noteCount: 2, updatedAt: null },
        ],
      }),
    );
    expect(items.filter((item) => item.section === "notes").map((item) => item.key)).toEqual([
      "notes:h",
    ]);
  });

  it("offers team sessions only for git folders and team-capable programs, never as primary", () => {
    const plain = buildLauncherItems(context());
    expect(plain.some((item) => item.key.startsWith("team:"))).toBe(false);

    const ctx = context({
      places: [
        { path: "C:\\src\\hangar", worktree: true },
        { path: "C:\\src\\notes", worktree: false },
      ],
    });
    const items = buildLauncherItems(ctx).filter((item) => item.key.startsWith("team:"));
    // pwsh is a plain terminal: no team session for it.
    expect(items.map((item) => item.key)).toEqual(["team:claude:C:\\src\\hangar"]);
    expect(items.every((item) => item.primary !== true)).toBe(true);
    items[0]?.run();
    expect(ctx.startAsTeam).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claude" }),
      "C:\\src\\hangar",
    );
  });

  it("offers no team sessions without a team to be in (Free is for one person)", () => {
    const ctx = context({
      places: [{ path: "C:\\src\\hangar", worktree: true }],
      startAsTeam: null,
    });
    const items = buildLauncherItems(ctx);
    expect(items.some((item) => item.key.startsWith("team:"))).toBe(false);
    // Private starts stay.
    expect(items.some((item) => item.section === "start")).toBe(true);
  });

  it("offers each workspace template as a start that runs the whole set", () => {
    const ctx = context({
      templates: [
        {
          id: "template-1",
          name: "Review",
          sessions: [
            { profileId: "claude", folder: "C:\\src\\hangar", mode: "team" },
            { profileId: "pwsh", folder: "C:\\src\\hangar", mode: "private" },
          ],
        },
      ],
    });
    const items = buildLauncherItems(ctx).filter((item) => item.key.startsWith("template:"));
    expect(items).toHaveLength(1);
    expect(items[0]?.section).toBe("start");
    expect(items[0]?.primary).toBe(true);
    expect(items[0]?.label).toContain("Review");
    items[0]?.run();
    expect(ctx.startTemplate).toHaveBeenCalledWith("template-1");
  });

  it("names the changes command after the panel state", () => {
    const en = createTranslator("en");
    const closed = buildLauncherItems(context()).find((item) => item.key === "changes");
    expect(closed?.label).toBe(en("changes.show"));
    const open = buildLauncherItems(context({ changesOpen: true })).find(
      (item) => item.key === "changes",
    );
    expect(open?.label).toBe(en("changes.hide"));
  });

  it("runs the matching action", () => {
    const ctx = context({ sessions: [session(7)] });
    buildLauncherItems(ctx)
      .find((item) => item.key === "session:7")
      ?.run();
    expect(ctx.activate).toHaveBeenCalledWith(7);
  });

  it("offers the sub-agent view only for an active session that has sub-agents", () => {
    expect(buildLauncherItems(context()).some((item) => item.key === "subAgents")).toBe(false);
    const toggle = vi.fn();
    const show = buildLauncherItems(context({ subAgents: { shown: false, toggle } })).find(
      (item) => item.key === "subAgents",
    );
    expect(show?.label).toBe(createTranslator("en")("session.showSubAgents"));
    show?.run();
    expect(toggle).toHaveBeenCalledOnce();
    const hide = buildLauncherItems(context({ subAgents: { shown: true, toggle } })).find(
      (item) => item.key === "subAgents",
    );
    expect(hide?.label).toBe(createTranslator("en")("session.hideSubAgents"));
  });

  it("shows or hides the crew of the active session only where it has sub-agents", () => {
    expect(buildLauncherItems(context()).some((item) => item.key === "crew")).toBe(false);
    const toggle = vi.fn();
    const show = buildLauncherItems(context({ crew: { shown: false, toggle } })).find(
      (item) => item.key === "crew",
    );
    expect(show?.label).toBe(createTranslator("en")("crew.show"));
    show?.run();
    expect(toggle).toHaveBeenCalledOnce();
    const hide = buildLauncherItems(context({ crew: { shown: true, toggle } })).find(
      (item) => item.key === "crew",
    );
    expect(hide?.label).toBe(createTranslator("en")("crew.hide"));
  });

  it("offers the queued message for the active session only where the menu would", () => {
    const keys = (queue: Parameters<typeof context>[0]) =>
      buildLauncherItems(context(queue)).filter((item) => item.key === "queue");
    expect(keys({})).toEqual([]);
    const open = vi.fn();
    expect(keys({ queue: { offer: null, open } })).toEqual([]);
    const add = keys({ queue: { offer: "offer", open } })[0];
    expect(add?.label).toBe(createTranslator("en")("queue.add"));
    add?.run();
    expect(open).toHaveBeenCalledOnce();
    expect(keys({ queue: { offer: "queued", open } })[0]?.label).toBe(
      createTranslator("en")("queue.edit"),
    );
  });

  it("offers the active session's agent commands and nothing without them", () => {
    const commandKeys = (items: LauncherItem[]) =>
      items.filter((item) => item.key.startsWith("agent-command:")).map((item) => item.key);
    expect(commandKeys(buildLauncherItems(context()))).toEqual([]);
    const run = vi.fn();
    const compact = {
      labelKey: "compact",
      text: "/compact",
      submit: true,
      confirm: false,
    } as const;
    const own = { label: "Review", text: "/review", submit: true, confirm: false };
    const items = buildLauncherItems(
      context({
        agentCommands: {
          commands: [compact, own],
          sessionTitle: "hangar",
          programName: "Claude Code",
          run,
        },
      }),
    );
    expect(commandKeys(items)).toEqual(["agent-command:/compact", "agent-command:/review"]);
    const entry = items.find((item) => item.key === "agent-command:/compact");
    expect(entry?.label).toBe("Compact context");
    expect(entry?.detail).toBe("/compact · hangar");
    expect(entry?.section).toBe("commands");
    expect(entry?.keywords).toContain("Claude Code");
    entry?.run();
    expect(run).toHaveBeenCalledWith(compact);
    expect(items.find((item) => item.key === "agent-command:/review")?.label).toBe("Review");
  });
});

describe("appearances in quick access", () => {
  it("offers every appearance by name, marks the current one and stores a choice", () => {
    const choose = vi.fn();
    const items = buildLauncherItems(context({ appearance: { current: "fog", choose } }));
    const entries = items.filter((item) => item.key.startsWith("appearance:"));
    expect(entries.map((item) => item.key)).toEqual(
      APPEARANCE_SETTINGS.map((setting) => `appearance:${setting}`),
    );
    expect(entries.every((item) => item.section === "commands")).toBe(true);
    const fog = entries.find((item) => item.key === "appearance:fog");
    expect(fog?.label).toBe("Theme: Fog");
    expect(fog?.detail).toBe(createTranslator("en")("folders.current"));
    expect(entries.filter((item) => item.detail !== undefined)).toHaveLength(1);
    entries.find((item) => item.key === "appearance:midnight")?.run();
    expect(choose).toHaveBeenCalledWith("midnight");
  });

  it("finds them by searching for the theme", () => {
    const items = buildLauncherItems(
      context({ appearance: { current: "system", choose: vi.fn() } }),
    );
    const ranked = flatEntries(rankEntries(items, "theme paper"));
    expect(ranked[0]?.key).toBe("appearance:paper");
  });

  it("leaves out the app menu's appearance submenu, which the entries cover", () => {
    const t = createTranslator("en");
    const run = vi.fn();
    const menu: MenuGroup[] = [
      {
        label: "View",
        items: [
          {
            type: "submenu",
            label: t("settings.theme"),
            items: [{ type: "action", label: t("settings.themePaper"), run }],
          },
          { type: "action", label: "Zoom in", run },
        ],
      },
    ];
    const withAppearance = buildLauncherItems(
      context({ menu, appearance: { current: "system", choose: vi.fn() } }),
    );
    expect(withAppearance.some((item) => item.label === "Paper")).toBe(false);
    expect(withAppearance.some((item) => item.label === "Zoom in")).toBe(true);
    // Without the appearance entries the menu's own entry stays findable.
    expect(buildLauncherItems(context({ menu })).some((item) => item.label === "Paper")).toBe(true);
  });

  it("has none without the appearance in the context", () => {
    const items = buildLauncherItems(context());
    expect(items.some((item) => item.key.startsWith("appearance:"))).toBe(false);
  });
});
