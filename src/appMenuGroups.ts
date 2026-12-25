// Which entry of the app menu (the three-line button) stands where. The arrangement is data: the
// groups with their submenus and dividers; App.tsx only says what each entry does. Every entry has
// exactly one place (appMenuGroups.test.ts). Pure.

import type { MenuGroup, MenuItem } from "./AppMenu";
import type { MessageKey, Translate } from "./i18n";

/** A divider between two parts of a menu. */
const DIVIDER = "divider";

/** A submenu that only gathers entries; its name is a text of its own. */
interface Submenu<Id extends string> {
  submenu: MessageKey;
  slots: readonly Slot<Id>[];
}

type Slot<Id extends string> = Id | typeof DIVIDER | Submenu<Id>;

export interface MenuLayoutGroup<Id extends string> {
  label: MessageKey;
  slots: readonly Slot<Id>[];
}

const APP_MENU_LAYOUT = [
  {
    label: "menu.file",
    slots: [
      "newSession",
      "newSessionWith",
      "reopenRecent",
      "issueSession",
      "pickFolder",
      DIVIDER,
      "rememberWork",
      "saveTemplate",
      DIVIDER,
      "settings",
      DIVIDER,
      "quit",
    ],
  },
  {
    label: "menu.edit",
    slots: ["copy", "paste", "selectAll", DIVIDER, "find", "searchAll", "clear"],
  },
  {
    label: "menu.session",
    slots: [
      "renameSession",
      "marker",
      "pin",
      DIVIDER,
      "nextSession",
      "prevSession",
      "nextWaiting",
      DIVIDER,
      "exportSession",
      "restartSession",
      "killProcess",
      "closeSession",
    ],
  },
  {
    label: "menu.view",
    slots: [
      "sidebar",
      "notes",
      "changes",
      "brain",
      DIVIDER,
      "overview",
      "projects",
      "home",
      "calm",
      DIVIDER,
      "appearance",
      {
        submenu: "snap.label",
        slots: ["snapLayouts", DIVIDER, "chooseLayout", "paneViews"],
      },
      "rowLines",
      { submenu: "settings.fontSize", slots: ["fontBigger", "fontSmaller", "fontReset"] },
      DIVIDER,
      "resetLayout",
    ],
  },
  {
    label: "menu.tools",
    slots: [
      "launcher",
      "snippets",
      "broadcast",
      "quickNote",
      DIVIDER,
      "arena",
      "gallery",
      DIVIDER,
      "costs",
      "review",
      DIVIDER,
      "worktreeCleanup",
    ],
  },
  {
    label: "menu.help",
    slots: ["checkUpdates", DIVIDER, "shortcuts", "whatsNew", "about"],
  },
] as const satisfies readonly MenuLayoutGroup<string>[];

type SlotsOf<Group> = Group extends { slots: readonly (infer S)[] } ? S : never;
type EntryOf<S> = S extends string ? Exclude<S, typeof DIVIDER> : EntryOf<SlotsOf<S>>;

/** Every entry the menu has a place for; App.tsx has to say what each one does. */
export type AppMenuEntryId = EntryOf<SlotsOf<(typeof APP_MENU_LAYOUT)[number]>>;

/**
 * What stands in an entry's place: one item, several (a list of choices), or `null` for nothing
 * right now (hidden, not greyed out).
 */
export type MenuEntry = MenuItem | readonly MenuItem[] | null;

/** What each entry of the app menu does right now. */
export type AppMenuEntries = Readonly<Record<AppMenuEntryId, MenuEntry>>;

/** Drops dividers at the ends and all but one of several in a row. */
export function tidyDividers<Item extends { type: string }>(items: readonly Item[]): Item[] {
  const out: Item[] = [];
  for (const item of items) {
    if (item.type === "separator" && (out.length === 0 || out.at(-1)?.type === "separator")) {
      continue;
    }
    out.push(item);
  }
  if (out.at(-1)?.type === "separator") out.pop();
  return out;
}

/**
 * The groups of `layout` filled with `entries`: missing ones leave no gap, no double divider and
 * no empty submenu or group behind.
 */
export function arrangeMenu<Id extends string>(
  layout: readonly MenuLayoutGroup<Id>[],
  entries: Readonly<Record<Id, MenuEntry>>,
  t: Translate,
): MenuGroup[] {
  const fill = (slots: readonly Slot<Id>[]): MenuItem[] =>
    tidyDividers(
      slots.flatMap((slot): readonly MenuItem[] => {
        if (typeof slot === "object") {
          const items = fill(slot.slots);
          return items.length === 0 ? [] : [{ type: "submenu", label: t(slot.submenu), items }];
        }
        if (slot === DIVIDER) return [{ type: "separator" }];
        const entry = entries[slot];
        if (entry === null) return [];
        return "type" in entry ? [entry] : entry;
      }),
    );
  return layout
    .map((group) => ({ label: t(group.label), items: fill(group.slots) }))
    .filter((group) => group.items.length > 0);
}

/** The app menu, from what each entry does right now. */
export function appMenuGroups(entries: AppMenuEntries, t: Translate): MenuGroup[] {
  return arrangeMenu<AppMenuEntryId>(APP_MENU_LAYOUT, entries, t);
}
