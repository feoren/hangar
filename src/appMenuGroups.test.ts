import { describe, expect, it } from "vitest";

import type { MenuGroup, MenuItem } from "./AppMenu";
import { appMenuGroups, arrangeMenu, type AppMenuEntries } from "./appMenuGroups";
import { createTranslator } from "./i18n";
import { menuCommands } from "./launcherItems";

const t = createTranslator("en");
const run = () => undefined;

const action = (label: string): MenuItem => ({ type: "action", label, run });
const submenu = (label: string, items: MenuItem[]): MenuItem => ({ type: "submenu", label, items });

/** Every entry under its own ID, so the arrangement reads as IDs. */
const ALL: AppMenuEntries = {
  newSession: submenu("newSession", [action("Claude")]),
  newSessionWith: action("newSessionWith"),
  reopenRecent: action("reopenRecent"),
  issueSession: action("issueSession"),
  pickFolder: action("pickFolder"),
  rememberWork: action("rememberWork"),
  saveTemplate: action("saveTemplate"),
  settings: action("settings"),
  quit: action("quit"),
  copy: action("copy"),
  paste: action("paste"),
  selectAll: action("selectAll"),
  find: action("find"),
  searchAll: action("searchAll"),
  clear: action("clear"),
  renameSession: action("renameSession"),
  marker: action("marker"),
  pin: action("pin"),
  nextSession: action("nextSession"),
  prevSession: action("prevSession"),
  nextWaiting: action("nextWaiting"),
  exportSession: submenu("exportSession", [action("As text")]),
  restartSession: action("restartSession"),
  killProcess: action("killProcess"),
  closeSession: action("closeSession"),
  sidebar: action("sidebar"),
  notes: action("notes"),
  changes: action("changes"),
  brain: action("brain"),
  overview: action("overview"),
  projects: action("projects"),
  home: action("home"),
  calm: action("calm"),
  appearance: submenu("appearance", [action("Paper")]),
  snapLayouts: [action("snapLayouts 1"), action("snapLayouts 2")],
  chooseLayout: action("chooseLayout"),
  paneViews: [action("paneViews")],
  rowLines: submenu("rowLines", [action("4 lines")]),
  fontBigger: action("fontBigger"),
  fontSmaller: action("fontSmaller"),
  fontReset: action("fontReset"),
  resetLayout: action("resetLayout"),
  launcher: action("launcher"),
  snippets: action("snippets"),
  broadcast: action("broadcast"),
  quickNote: action("quickNote"),
  arena: action("arena"),
  gallery: action("gallery"),
  costs: action("costs"),
  review: action("review"),
  worktreeCleanup: action("worktreeCleanup"),
  checkUpdates: action("checkUpdates"),
  shortcuts: action("shortcuts"),
  whatsNew: action("whatsNew"),
  about: action("about"),
};

/** A menu as one line: names, "|" for a divider, a submenu's entries in brackets. */
function outline(items: readonly MenuItem[]): string {
  return items
    .map((item) => {
      if (item.type === "separator") return "|";
      return item.type === "submenu" ? `${item.label} [${outline(item.items)}]` : item.label;
    })
    .join(" ");
}

const outlines = (groups: readonly MenuGroup[]) =>
  Object.fromEntries(groups.map((group) => [group.label, outline(group.items)]));

describe("appMenuGroups", () => {
  it("puts every entry in its group, in order and parted by dividers", () => {
    const groups = appMenuGroups(ALL, t);
    expect(groups.map((group) => group.label)).toEqual([
      "File",
      "Edit",
      "Session",
      "View",
      "Tools",
      "Help",
    ]);
    expect(outlines(groups)).toEqual({
      File: "newSession [Claude] newSessionWith reopenRecent issueSession pickFolder | rememberWork saveTemplate | settings | quit",
      Edit: "copy paste selectAll | find searchAll clear",
      Session:
        "renameSession marker pin | nextSession prevSession nextWaiting | exportSession [As text] restartSession killProcess closeSession",
      View: "sidebar notes changes brain | overview projects home calm | appearance [Paper] Snap layouts [snapLayouts 1 snapLayouts 2 | chooseLayout paneViews] rowLines [4 lines] Text size [fontBigger fontSmaller fontReset] | resetLayout",
      Tools:
        "launcher snippets broadcast quickNote | arena gallery | costs review | worktreeCleanup",
      Help: "checkUpdates | shortcuts whatsNew about",
    });
  });

  it("shows every entry exactly once", () => {
    const wanted = Object.values(ALL).flatMap((entry) => {
      if (entry === null) return [];
      const items: readonly MenuItem[] = "type" in entry ? [entry] : entry;
      return menuCommands([{ label: "", items: [...items] }]).map((command) => command.label);
    });
    const shown = menuCommands(appMenuGroups(ALL, t)).map((command) => command.label);
    expect([...shown].sort()).toEqual([...wanted].sort());
    expect(new Set(shown).size).toBe(shown.length);
  });

  it("leaves no gap where conditional entries are missing", () => {
    const groups = appMenuGroups(
      {
        ...ALL,
        issueSession: null,
        brain: null,
        paneViews: [],
        arena: null,
        gallery: null,
        worktreeCleanup: null,
      },
      t,
    );
    const shown = outlines(groups);
    expect(shown.Tools).toBe("launcher snippets broadcast quickNote | costs review");
    expect(shown.View).toContain("sidebar notes changes | overview");
    expect(shown.View).toContain("[snapLayouts 1 snapLayouts 2 | chooseLayout]");
    expect(shown.File).toContain("reopenRecent pickFolder |");
  });
});

describe("arrangeMenu", () => {
  const LAYOUT = [
    { label: "menu.file", slots: ["a", "divider", { submenu: "snap.label", slots: ["b", "c"] }] },
    { label: "menu.edit", slots: ["d"] },
  ] as const;

  it("drops a submenu and a group without entries, with their dividers", () => {
    const groups = arrangeMenu<"a" | "b" | "c" | "d">(
      LAYOUT,
      { a: action("a"), b: null, c: [], d: null },
      t,
    );
    expect(outlines(groups)).toEqual({ File: "a" });
  });

  it("keeps a submenu with one entry left", () => {
    const groups = arrangeMenu<"a" | "b" | "c" | "d">(
      LAYOUT,
      { a: null, b: null, c: action("c"), d: null },
      t,
    );
    expect(outlines(groups)).toEqual({ File: "Snap layouts [c]" });
  });
});
