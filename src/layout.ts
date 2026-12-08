// Adjustable layout: sidebar width, heights of the sidebar's groups, collapsed state, collapsed
// groups, folded sub-agent trees, font size, right panel (notes and changes), split view, the
// sizes of its panes and what each pane shows. Remembered per machine in localStorage; without
// storage, the defaults apply.

import type { MessageKey } from "./i18n";

export const SIDEBAR_WIDTH = { min: 305, max: 505, default: 320 } as const;
/** Same value as --sidebar-rail in styles.css. */
export const SIDEBAR_RAIL_WIDTH = 52;
/** Height of the open New session group, splitter to the bottom edge. */
export const FOOTER_HEIGHT = { min: 110, max: 960, default: 330 } as const;
/** Height of the open Second Brain group with its minimap. */
export const BRAIN_HEIGHT = { min: 104, max: 640, default: 172 } as const;
/**
 * Height of the open Recently opened group; its rows scroll within it. The minimum is its head and
 * one whole row, so no row shows cut in half.
 */
export const RECENT_HEIGHT = { min: 72, max: 480, default: 168 } as const;
/** At least this much room stays for the session list above the sidebar's groups. */
export const SESSION_LIST_MIN = 140;
export const FONT_SIZE = { min: 9, max: 28, default: 14 } as const;
/** Width of the right panel (notes, changes) next to the terminal. */
export const NOTES_WIDTH = { min: 305, max: 505, default: 380 } as const;

import { DEFAULT_BRAIN_DOCK, parseBrainDock, type BrainDock } from "./brainDock";
import { LINK_BOX_PREFIX } from "./linkBoxes";
import { parsePaneViews, type PaneViewsByLayout } from "./paneContent";
import { parsePaneRatios, parseSubAgentRatios, type PaneRatios } from "./paneRatios";
import { AGENT_GROUP_PREFIX, PROJECT_GROUP_PREFIX } from "./sessionGroups";
import { migrateLayoutId, type LayoutId, type Ratios } from "./snapLayouts";

const STORAGE_KEY = "hangar.layout";

/**
 * Collapsible groups of the sidebar with a fixed place. New ones are added here. The sessions sit
 * in one group per program or per project folder above them, folded by key
 * (`closedAgentGroups`); each grouping keeps its own folds. Layouts saved before
 * that also hold "sessions" and "worktrees"; reading drops them, so those programs start open.
 */
export const SIDEBAR_GROUPS = ["secondBrain", "recentlyOpened", "newSession"] as const;
export type SidebarGroup = (typeof SIDEBAR_GROUPS)[number];

export function isSidebarGroup(value: unknown): value is SidebarGroup {
  return SIDEBAR_GROUPS.some((group) => group === value);
}

export interface Layout {
  sidebarWidth: number;
  /** Height of the open New session group. */
  footerHeight: number;
  /** Height of the open Second Brain group. */
  brainHeight: number;
  /** Height of the open Recently opened group. */
  recentHeight: number;
  collapsed: boolean;
  /** Collapsed groups; only their title row remains. */
  closedGroups: SidebarGroup[];
  /**
   * Folded groups of the session list, by key (sessionGroups.ts sessionGroupKey), and folded link
   * group boxes (linkBoxes.ts `linkBoxKey`).
   */
  closedAgentGroups: string[];
  /**
   * Sessions whose sub-agent tree in the sidebar is folded, by workspace key (terminal.ts `key`,
   * the same across restarts). Open is the default, so only folds are stored.
   */
  closedSubAgentTrees: string[];
  /** The crew column beside the terminal is folded to a narrow strip (CrewColumn.tsx). */
  crewFolded: boolean;
  fontSize: number;
  /** Right panel visible next to the terminal. */
  sideOpen: boolean;
  /** Which tab the right panel shows. */
  sideTab: SideTab;
  notesWidth: number;
  /** Snap layout of the panes area (snapLayouts.ts). */
  snapLayout: LayoutId;
  /** Splitter positions per snap layout, kept when switching layouts (paneRatios.ts). */
  paneRatios: PaneRatios;
  /**
   * Panes of a snap layout that show the sub-agents or the second brain instead of a session,
   * per layout (paneContent.ts).
   */
  paneViews: PaneViewsByLayout;
  /** Splitter between the terminal and the sub-agent view; `null`: the preset (paneRatios.ts). */
  subAgentRatios: Ratios | null;
  /** The second brain's project and whether its minimap is docked (brainDock.ts). */
  brain: BrainDock;
}

export const DEFAULT_LAYOUT: Layout = {
  sidebarWidth: SIDEBAR_WIDTH.default,
  footerHeight: FOOTER_HEIGHT.default,
  brainHeight: BRAIN_HEIGHT.default,
  recentHeight: RECENT_HEIGHT.default,
  collapsed: false,
  closedGroups: [],
  closedAgentGroups: [],
  closedSubAgentTrees: [],
  crewFolded: false,
  fontSize: FONT_SIZE.default,
  sideOpen: false,
  sideTab: "notes",
  notesWidth: NOTES_WIDTH.default,
  snapLayout: "single",
  paneRatios: {},
  paneViews: {},
  subAgentRatios: null,
  brain: DEFAULT_BRAIN_DOCK,
};

export type SideTab = "notes" | "changes" | "files";

/** Names of the right panel's tabs, in the frame and as the detached window's title. */
export const SIDE_TAB_LABELS = {
  notes: "notes.title",
  changes: "changes.title",
  files: "files.title",
} as const satisfies Record<SideTab, MessageKey>;

export function isGroupOpen(layout: Layout, group: SidebarGroup): boolean {
  return !layout.closedGroups.includes(group);
}

/** The list without `item`; generic, so it stays right while SIDEBAR_GROUPS holds a single group. */
function without<T>(list: readonly T[], item: T): T[] {
  return list.filter((other) => other !== item);
}

/** Expands a group; unchanged when it is open already. */
export function openGroup(layout: Layout, group: SidebarGroup): Layout {
  return isGroupOpen(layout, group)
    ? layout
    : { ...layout, closedGroups: without(layout.closedGroups, group) };
}

/** Expands or collapses a group; the order of the list follows SIDEBAR_GROUPS. */
export function toggleGroup(layout: Layout, group: SidebarGroup): Layout {
  const closed = isGroupOpen(layout, group)
    ? [...layout.closedGroups, group]
    : without(layout.closedGroups, group);
  return { ...layout, closedGroups: SIDEBAR_GROUPS.filter((id) => closed.includes(id)) };
}

/** At most this many folded agent groups are remembered; the oldest ones go first. */
export const CLOSED_AGENT_GROUPS_MAX = 64;
const AGENT_GROUP_KEY_MAX = 200;

/** Folds or unfolds an agent group; the newest fold goes last. */
export function toggleAgentGroup(layout: Layout, key: string): Layout {
  const closed = layout.closedAgentGroups.includes(key)
    ? layout.closedAgentGroups.filter((other) => other !== key)
    : [...layout.closedAgentGroups, key].slice(-CLOSED_AGENT_GROUPS_MAX);
  return { ...layout, closedAgentGroups: closed };
}

/** Key prefix of the first agent groups, nested in a Sessions group before they became top level. */
const OLD_SESSIONS_PREFIX = "sessions:";

/**
 * A stored agent group key as it reads today, `null` to drop it. A program folded among the
 * ordinary sessions stays folded; its worktree fold is dropped, as those sessions now sit in the
 * same group and the ordinary sessions decide.
 */
function migrateAgentGroupKey(key: string): string | null {
  // Folded link group boxes (linkBoxes.ts `linkBoxKey`) are kept with the groups.
  for (const prefix of [AGENT_GROUP_PREFIX, PROJECT_GROUP_PREFIX, LINK_BOX_PREFIX]) {
    if (key.startsWith(prefix)) return key.length > prefix.length ? key : null;
  }
  if (key.startsWith(OLD_SESSIONS_PREFIX) && key.length > OLD_SESSIONS_PREFIX.length) {
    return `${AGENT_GROUP_PREFIX}${key.slice(OLD_SESSIONS_PREFIX.length)}`;
  }
  // Old "worktrees:" keys and anything unknown.
  return null;
}

/** Stored agent group keys: strings only, migrated, each once, short, at most the newest 64. */
export function parseClosedAgentGroups(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length > AGENT_GROUP_KEY_MAX) continue;
    const key = migrateAgentGroupKey(item);
    if (key !== null && !keys.includes(key)) keys.push(key);
  }
  return keys.slice(-CLOSED_AGENT_GROUPS_MAX);
}

/** At most this many folded sub-agent trees are remembered; the oldest fold goes first. */
export const CLOSED_SUB_AGENT_TREES_MAX = 64;
const SESSION_KEY_MAX = 200;

/** A session's sub-agent tree is open unless it was folded. */
export function isSubAgentTreeOpen(layout: Layout, key: string): boolean {
  return !layout.closedSubAgentTrees.includes(key);
}

/** Folds or unfolds a session's sub-agent tree; the newest fold goes last. */
export function toggleSubAgentTree(layout: Layout, key: string): Layout {
  const closed = isSubAgentTreeOpen(layout, key)
    ? [...layout.closedSubAgentTrees, key].slice(-CLOSED_SUB_AGENT_TREES_MAX)
    : layout.closedSubAgentTrees.filter((other) => other !== key);
  return { ...layout, closedSubAgentTrees: closed };
}

/** Drops a closed session's fold, so its key does not linger; unchanged when it had none. */
export function forgetSubAgentTree(layout: Layout, key: string): Layout {
  return isSubAgentTreeOpen(layout, key)
    ? layout
    : { ...layout, closedSubAgentTrees: layout.closedSubAgentTrees.filter((k) => k !== key) };
}

/** Stored folds: non-empty short strings, each once, at most the newest 64. */
export function parseClosedSubAgentTrees(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || item.length > SESSION_KEY_MAX) continue;
    if (!keys.includes(item)) keys.push(item);
  }
  return keys.slice(-CLOSED_SUB_AGENT_TREES_MAX);
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.round(value), min), Math.max(min, max));
}

export function clampSidebarWidth(width: number): number {
  return clamp(width, SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max);
}

/** Limits of each sidebar group's height while it is open. */
export const GROUP_HEIGHT = {
  secondBrain: BRAIN_HEIGHT,
  recentlyOpened: RECENT_HEIGHT,
  newSession: FOOTER_HEIGHT,
} as const satisfies Record<SidebarGroup, { min: number; max: number; default: number }>;

const HEIGHT_FIELD = {
  secondBrain: "brainHeight",
  recentlyOpened: "recentHeight",
  newSession: "footerHeight",
} as const satisfies Record<SidebarGroup, keyof Layout>;

/** Heights of open groups, by group; a group that is closed or not shown has none. */
export type GroupHeights = Partial<Record<SidebarGroup, number>>;

/** The remembered height of every group, whether open or not. */
export function groupHeights(layout: Layout): Record<SidebarGroup, number> {
  return {
    secondBrain: layout[HEIGHT_FIELD.secondBrain],
    recentlyOpened: layout[HEIGHT_FIELD.recentlyOpened],
    newSession: layout[HEIGHT_FIELD.newSession],
  };
}

/** Remembers the groups' heights; unchanged when they are the same. */
export function withGroupHeights(layout: Layout, heights: GroupHeights): Layout {
  let next = layout;
  for (const group of SIDEBAR_GROUPS) {
    const height = heights[group];
    const field = HEIGHT_FIELD[group];
    if (height !== undefined && next[field] !== height) next = { ...next, [field]: height };
  }
  return next;
}

/**
 * On a short window the groups give way in this order: Recently opened first, as it only repeats
 * what is at hand elsewhere, New session last, as it starts the work.
 */
export const SHRINK_ORDER = [
  "recentlyOpened",
  "secondBrain",
  "newSession",
] as const satisfies readonly SidebarGroup[];

/** Below its minimum, an open group still keeps its title row and a sliver of its body. */
export const GROUP_FLOOR = 40;

/**
 * A group's limits. `caps` holds the height of a group's whole content where it is measured
 * (Recently opened): the group never grows taller than its content, and a short content is its
 * minimum as well.
 */
export function groupLimits(
  group: SidebarGroup,
  caps: GroupHeights = {},
): { min: number; max: number } {
  const { min, max } = GROUP_HEIGHT[group];
  const cap = caps[group];
  if (cap === undefined || !Number.isFinite(cap)) return { min, max };
  const content = Math.max(0, Math.ceil(cap));
  return { min: Math.min(min, content), max: Math.min(max, content) };
}

function total(heights: GroupHeights): number {
  let sum = 0;
  for (const group of SIDEBAR_GROUPS) sum += heights[group] ?? 0;
  return sum;
}

function roomOf(room: number): number {
  return Number.isNaN(room) ? 0 : Math.max(0, Math.floor(room));
}

/**
 * The heights the open groups get when the window changes. `wanted` holds the remembered height
 * of each open group, `room` the height they may share without taking the session list below its
 * minimum (Infinity while the sidebar is not measured yet). Each group keeps its own limits; when
 * they do not fit together, the groups give way in SHRINK_ORDER, first down to their minimum,
 * then, in a very small window, down to GROUP_FLOOR. Only when even the floors do not fit do they
 * overflow.
 */
export function fitGroupHeights(
  wanted: GroupHeights,
  room: number,
  caps: GroupHeights = {},
): GroupHeights {
  const fitted: GroupHeights = {};
  for (const group of SIDEBAR_GROUPS) {
    const height = wanted[group];
    if (height === undefined) continue;
    const { min, max } = groupLimits(group, caps);
    fitted[group] = clamp(height, min, max);
  }
  let over = total(fitted) - roomOf(room);
  const floors = [
    (group: SidebarGroup) => groupLimits(group, caps).min,
    (group: SidebarGroup) => Math.min(GROUP_FLOOR, groupLimits(group, caps).min),
  ];
  for (const floor of floors) {
    for (const group of SHRINK_ORDER) {
      const height = fitted[group];
      if (over <= 0 || height === undefined) continue;
      const cut = Math.min(over, Math.max(0, height - floor(group)));
      fitted[group] = height - cut;
      over -= cut;
    }
  }
  return fitted;
}

/**
 * The heights after dragging the splitter on `group`'s top edge by `delta` (positive: up, the
 * group grows), computed from `start`, the heights shown when the drag began, so the line stays
 * under the pointer. Growing takes the session list's free room first (`room` minus the groups),
 * then the open group right above, down to its minimum; with neither left the line stops.
 * Shrinking gives the room to the session list. Groups below the line never change.
 */
export function dragGroupHeights(
  group: SidebarGroup,
  start: GroupHeights,
  delta: number,
  room: number,
  caps: GroupHeights = {},
): GroupHeights {
  const height = start[group];
  if (height === undefined || !Number.isFinite(delta)) return start;
  const { min, max } = groupLimits(group, caps);
  const step = Math.round(delta);
  if (step <= 0) {
    const next = Math.max(Math.min(min, height), height + step);
    return next === height ? start : { ...start, [group]: next };
  }
  const want = Math.min(Math.max(max, height), height + step) - height;
  if (want <= 0) return start;
  const fromList = Math.min(want, Math.max(0, roomOf(room) - total(start)));
  const index = SIDEBAR_GROUPS.indexOf(group);
  const above = SIDEBAR_GROUPS.slice(0, index)
    .reverse()
    .find((other) => start[other] !== undefined);
  const aboveHeight = above === undefined ? undefined : start[above];
  let fromAbove = 0;
  if (above !== undefined && aboveHeight !== undefined) {
    const floor = groupLimits(above, caps).min;
    fromAbove = Math.min(want - fromList, Math.max(0, aboveHeight - floor));
  }
  if (fromList + fromAbove === 0) return start;
  const next: GroupHeights = { ...start, [group]: height + fromList + fromAbove };
  if (above !== undefined && aboveHeight !== undefined && fromAbove > 0) {
    next[above] = aboveHeight - fromAbove;
  }
  return next;
}

export function clampFontSize(size: number): number {
  return clamp(size, FONT_SIZE.min, FONT_SIZE.max);
}

/** At least this much width stays for the terminal next to the notes panel. */
export const TERMINAL_MIN_WIDTH = 320;

/** `available`: width of the area right of the sidebar; the terminal keeps at least 320 px. */
export function clampNotesWidth(width: number, available = Infinity): number {
  return clamp(width, NOTES_WIDTH.min, Math.min(NOTES_WIDTH.max, available - TERMINAL_MIN_WIDTH));
}

/** Below this window width the right panel lies over the terminal, with a scrim. */
export const OVERLAY_BELOW = 900;
/** In overlay mode this much of the window stays visible left of the panel (click to close). */
export const OVERLAY_GAP = 48;

export interface NotesPlacement {
  /** `docked`: next to the terminal; `overlay`: over the window with a scrim. */
  mode: "docked" | "overlay";
  width: number;
}

/**
 * Where the right panel sits and how wide it is. `available` is the width right of the
 * sidebar, `windowWidth` the whole window. In a narrow window (below 900 px), or when terminal
 * (320 px) and panel (305 px) do not fit side by side, the panel lies over the window instead of
 * squeezing the terminal to a few columns; the remembered preferred width stays untouched.
 */
export function placeNotes(
  desired: number,
  available: number,
  windowWidth: number = Infinity,
): NotesPlacement {
  const room = Math.max(0, Math.floor(available));
  if (windowWidth >= OVERLAY_BELOW && room - TERMINAL_MIN_WIDTH >= NOTES_WIDTH.min) {
    return { mode: "docked", width: clampNotesWidth(desired, room) };
  }
  const window = Number.isFinite(windowWidth) ? Math.max(0, Math.floor(windowWidth)) : room;
  const limit = Math.max(Math.min(NOTES_WIDTH.min, window), window - OVERLAY_GAP);
  const width = Math.min(limit, clamp(desired, NOTES_WIDTH.min, NOTES_WIDTH.max));
  return { mode: "overlay", width };
}

function clampHeight(group: SidebarGroup, height: number): number {
  return clamp(height, GROUP_HEIGHT[group].min, GROUP_HEIGHT[group].max);
}

/** Reads the stored layout and replaces missing or invalid values with defaults. */
export function parseLayout(text: string | null): Layout {
  if (!text) return DEFAULT_LAYOUT;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_LAYOUT;
  }
  if (typeof raw !== "object" || raw === null) return DEFAULT_LAYOUT;
  const number = (key: string, fallback: number): number => {
    const value: unknown = key in raw ? Reflect.get(raw, key) : undefined;
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  };
  const collapsed: unknown = "collapsed" in raw ? raw.collapsed : undefined;
  const crewFolded: unknown = "crewFolded" in raw ? raw.crewFolded : undefined;
  const closed: unknown = "closedGroups" in raw ? raw.closedGroups : undefined;
  // Before 0.3 the panel only held notes and was stored as `notesOpen`.
  const sideOpen: unknown =
    "sideOpen" in raw ? raw.sideOpen : "notesOpen" in raw ? raw.notesOpen : undefined;
  const sideTab: unknown = "sideTab" in raw ? raw.sideTab : undefined;
  // Before 0.3 the layout was stored as `splitMode` ("single", "columns", "grid").
  const snapLayout =
    migrateLayoutId("snapLayout" in raw ? raw.snapLayout : undefined) ??
    migrateLayoutId("splitMode" in raw ? raw.splitMode : undefined);
  return {
    sidebarWidth: clampSidebarWidth(number("sidebarWidth", DEFAULT_LAYOUT.sidebarWidth)),
    // Layouts saved before the groups had their own heights read with the defaults.
    footerHeight: clampHeight("newSession", number("footerHeight", DEFAULT_LAYOUT.footerHeight)),
    brainHeight: clampHeight("secondBrain", number("brainHeight", DEFAULT_LAYOUT.brainHeight)),
    recentHeight: clampHeight(
      "recentlyOpened",
      number("recentHeight", DEFAULT_LAYOUT.recentHeight),
    ),
    collapsed: typeof collapsed === "boolean" ? collapsed : DEFAULT_LAYOUT.collapsed,
    closedGroups: Array.isArray(closed)
      ? SIDEBAR_GROUPS.filter((group) => closed.includes(group))
      : DEFAULT_LAYOUT.closedGroups,
    closedAgentGroups: parseClosedAgentGroups(
      "closedAgentGroups" in raw ? raw.closedAgentGroups : undefined,
    ),
    // Layouts saved before trees could fold start with every tree open.
    closedSubAgentTrees: parseClosedSubAgentTrees(
      "closedSubAgentTrees" in raw ? raw.closedSubAgentTrees : undefined,
    ),
    // Layouts saved before the crew could fold show it open.
    crewFolded: typeof crewFolded === "boolean" ? crewFolded : DEFAULT_LAYOUT.crewFolded,
    fontSize: clampFontSize(number("fontSize", DEFAULT_LAYOUT.fontSize)),
    sideOpen: typeof sideOpen === "boolean" ? sideOpen : DEFAULT_LAYOUT.sideOpen,
    sideTab: sideTab === "changes" || sideTab === "files" ? sideTab : "notes",
    notesWidth: clampNotesWidth(number("notesWidth", DEFAULT_LAYOUT.notesWidth)),
    snapLayout: snapLayout ?? DEFAULT_LAYOUT.snapLayout,
    paneRatios: parsePaneRatios("paneRatios" in raw ? raw.paneRatios : undefined),
    // Layouts saved before panes could show a view start with sessions in every pane.
    paneViews: parsePaneViews("paneViews" in raw ? raw.paneViews : undefined),
    subAgentRatios: parseSubAgentRatios("subAgentRatios" in raw ? raw.subAgentRatios : undefined),
    brain: parseBrainDock("brain" in raw ? raw.brain : undefined),
  };
}

export function loadLayout(): Layout {
  try {
    return parseLayout(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function saveLayout(layout: Layout): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Without storage, the default layout applies again on the next start.
  }
}
