// Every setting the Settings dialog shows, with its section, name and help, so the dialog's search
// and quick access can find a single setting and jump to it (ADR 0041). A row in the dialog names
// its entry (`setting` prop in SettingsParts.tsx); settingsCatalog.test.ts checks that every entry
// has its row. The essential settings below are all the dialog shows until "Show all settings"
// is on.

import type { MessageKey, Translate } from "./i18n";
import { SECTION_NAMES, SETTINGS_SECTIONS, type SettingsSection } from "./settingsSections";

interface EntryDef {
  section: SettingsSection;
  label: MessageKey;
  help?: MessageKey;
  /** Further texts that find it, e.g. the names of its choices. */
  keywords?: readonly MessageKey[];
  /**
   * The setting it sits under or depends on: a jump goes there when the row itself is not on the
   * page (its switch is off), and simple mode reveals it along with the row. An id of this catalog
   * (settingsCatalog.test.ts); a plain string here, since the ids come from the catalog itself.
   */
  parent?: string;
}

/** In the dialog's order, section by section. */
const CATALOG = {
  // General
  language: { section: "general", label: "settings.language", help: "settings.languageHelp" },
  calmMode: { section: "general", label: "settings.calmMode", help: "settings.calmModeHelp" },
  keepInTray: { section: "general", label: "settings.keepInTray", help: "settings.keepInTrayHelp" },
  restoreSessions: {
    section: "general",
    label: "settings.restoreSessions",
    help: "settings.restoreSessionsHelp",
  },
  scrollbackLines: {
    section: "general",
    label: "settings.scrollbackLines",
    parent: "restoreSessions",
  },
  clearScrollbacks: {
    section: "general",
    label: "settings.clearScrollbacks",
    help: "settings.clearScrollbacksHelp",
    parent: "restoreSessions",
  },
  showResources: {
    section: "general",
    label: "settings.showResources",
    help: "settings.showResourcesHelp",
  },
  cpuLimit: { section: "general", label: "limits.cpu", help: "limits.cpuHelp" },
  memoryLimit: { section: "general", label: "limits.memory", help: "limits.memoryHelp" },
  powerSaving: {
    section: "general",
    label: "settings.powerSaving",
    help: "settings.powerSavingHelp",
  },
  dailyBudget: { section: "general", label: "costs.budget", help: "costs.budgetHelp" },
  budgetEarly: {
    section: "general",
    label: "costs.earlyWarning",
    help: "costs.earlyHelp",
    parent: "dailyBudget",
  },
  sessionCostLimit: {
    section: "general",
    label: "costs.sessionLimit",
    help: "costs.sessionLimitHelp",
  },
  morningReview: { section: "general", label: "morning.setting", help: "morning.settingHelp" },
  notesOpenIn: {
    section: "general",
    label: "settings.notesOpenIn",
    help: "settings.notesOpenInHelp",
  },
  notesHide: { section: "general", label: "settings.notesHide", help: "settings.notesHideHelp" },
  usageStats: { section: "general", label: "usage.setting", help: "usage.settingHelp" },
  keepClosed: { section: "general", label: "settings.keepClosed", help: "settings.keepClosedHelp" },
  clearClosed: {
    section: "general",
    label: "settings.clearClosed",
    help: "settings.clearClosedHelp",
    parent: "keepClosed",
  },

  // Security
  warnMultilinePaste: {
    section: "security",
    label: "settings.warnMultilinePaste",
    help: "settings.warnMultilinePasteHelp",
  },
  claims: { section: "security", label: "settings.claims", help: "settings.claimsHelp" },
  gate: {
    section: "security",
    label: "settings.gate",
    help: "settings.gateHelp",
    parent: "claims",
  },
  commandGuard: {
    section: "security",
    label: "settings.commandGuard",
    help: "settings.commandGuardHelp",
    parent: "gate",
  },
  kimiHook: {
    section: "security",
    label: "settings.kimiHook",
    help: "settings.kimiHookHelp",
  },
  gateRules: {
    section: "security",
    label: "settings.gateRules",
    help: "settings.gateRulesHelp",
    parent: "gate",
  },

  // Appearance
  theme: {
    section: "appearance",
    label: "settings.theme",
    help: "settings.themeHelp",
    keywords: [
      "settings.themeLight",
      "settings.themePaper",
      "settings.themeSage",
      "settings.themeBlossom",
      "settings.themeFog",
      "settings.themeTwilight",
      "settings.themeOcean",
      "settings.themePlum",
      "settings.themeEspresso",
      "settings.themeDark",
      "settings.themeMidnight",
      "settings.themeContrast",
    ],
  },
  // Shown while "System" is chosen: what it shows for a light and for a dark system.
  lightAppearance: {
    section: "appearance",
    label: "settings.systemLight",
    keywords: ["settings.themeSystem"],
    parent: "theme",
  },
  darkAppearance: {
    section: "appearance",
    label: "settings.systemDark",
    keywords: ["settings.themeSystem"],
    parent: "theme",
  },
  accent: {
    section: "appearance",
    label: "settings.accent",
    help: "settings.accentHelp",
    keywords: [
      "settings.accentBlue",
      "settings.accentGreen",
      "settings.accentViolet",
      "settings.accentOrange",
      "settings.accentPink",
    ],
  },
  secondBrain: {
    section: "appearance",
    label: "settings.secondBrain",
    help: "settings.secondBrainHelp",
  },
  brainDrawing: {
    section: "appearance",
    label: "settings.brainDrawing",
    help: "settings.brainDrawingHelp",
    keywords: ["brain.drawing.bodies", "brain.drawing.points"],
    parent: "secondBrain",
  },
  brainShape: {
    section: "appearance",
    label: "settings.brainShape",
    help: "settings.brainShapeHelp",
    parent: "secondBrain",
  },
  brainDesign: {
    section: "appearance",
    label: "settings.brainDesign",
    help: "settings.brainDesignHelp",
    parent: "secondBrain",
  },
  brainSpin: {
    section: "appearance",
    label: "settings.brainSpin",
    help: "settings.brainSpinHelp",
    parent: "secondBrain",
  },
  brainSpinSpeed: { section: "appearance", label: "brain.spinSpeed", parent: "brainSpin" },
  terminalScheme: {
    section: "appearance",
    label: "settings.colorScheme",
    help: "settings.colorSchemeHelp",
    keywords: ["settings.terminal"],
  },
  terminalFont: { section: "appearance", label: "settings.font", help: "settings.fontHelp" },
  fontSize: { section: "appearance", label: "settings.fontSize", keywords: ["settings.font"] },
  cursor: { section: "appearance", label: "settings.cursor", keywords: ["settings.cursorBlink"] },
  sessionGrouping: { section: "appearance", label: "sidebar.groupBy", help: "sidebar.groupByHelp" },
  treeFlow: { section: "appearance", label: "treeFlow.enabled", help: "treeFlow.enabledHelp" },
  rowLayout: { section: "appearance", label: "settings.rowStyleEdit" },
  modelGroups: {
    section: "appearance",
    label: "settings.modelGroups",
    help: "settings.modelGroupsHelp",
    keywords: [
      "settings.modelGroups.bar",
      "settings.modelGroups.boxes",
      "settings.modelGroups.colors",
    ],
  },
  drivePlace: {
    section: "appearance",
    label: "settings.drivePlace",
    help: "settings.drivePlaceHelp",
  },
  notePlace: { section: "appearance", label: "settings.notePlace", help: "settings.notePlaceHelp" },
  viewerTheme: { section: "appearance", label: "settings.viewer", help: "settings.viewerHelp" },
  resetLayout: {
    section: "appearance",
    label: "settings.resetLayout",
    help: "settings.resetLayoutHelp",
  },

  // Notifications
  attentionEnabled: {
    section: "attention",
    label: "settings.attentionEnabled",
    help: "settings.attentionHelp",
  },
  taskbarFlash: {
    section: "attention",
    label: "settings.taskbarFlash",
    help: "settings.taskbarFlashHelp",
    parent: "attentionEnabled",
  },
  notifyDesktop: {
    section: "attention",
    label: "settings.notifyDesktop",
    help: "settings.notifyDesktopHelp",
    parent: "attentionEnabled",
  },
  chime: {
    section: "attention",
    label: "settings.chime",
    help: "settings.chimeHelp",
    parent: "attentionEnabled",
  },
  chimeVolume: { section: "attention", label: "settings.chimeVolume", parent: "chime" },
  speech: {
    section: "attention",
    label: "speech.enabled",
    help: "speech.enabledHelp",
    keywords: ["speech.voice"],
    parent: "attentionEnabled",
  },
  quietHours: {
    section: "attention",
    label: "settings.quietHours",
    help: "settings.quietHoursHelp",
  },
  phonePush: {
    section: "attention",
    label: "push.heading",
    help: "push.help",
    parent: "attentionEnabled",
  },
  stateLooks: { section: "attention", label: "look.heading", help: "look.help" },
  quietTime: {
    section: "attention",
    label: "settings.quietTime",
    help: "settings.quietTimeHelp",
    parent: "attentionEnabled",
  },
  stallTime: {
    section: "attention",
    label: "settings.stallTime",
    help: "settings.stallHelp",
    parent: "attentionEnabled",
  },
  waitTime: {
    section: "attention",
    label: "settings.waitTime",
    help: "settings.waitHelp",
    parent: "attentionEnabled",
  },

  // Programs
  programList: {
    section: "programs",
    label: "settings.installedPrograms",
    help: "settings.installedHelp",
    keywords: ["profile.new", "settings.showInSidebar"],
  },
  showVersions: {
    section: "programs",
    label: "settings.showVersions",
    help: "settings.showVersionsHelp",
  },
  showIcons: { section: "programs", label: "settings.showIcons" },
  hangarMd: { section: "programs", label: "settings.hangarMd", help: "settings.hangarMdHelp" },
  statusLine: {
    section: "programs",
    label: "settings.statusLine",
    help: "settings.statusLineHelp",
  },
  hangarBar: { section: "programs", label: "settings.hangarBar", help: "settings.hangarBarHelp" },
  availablePrograms: {
    section: "programs",
    label: "settings.available",
    help: "settings.availableHelp",
  },
  worktreeUpstreamCheck: {
    section: "programs",
    label: "settings.worktreeUpstreamCheck",
    help: "settings.worktreeUpstreamCheckHelp",
  },
  profileFile: {
    section: "programs",
    label: "settings.profileFile",
    help: "settings.profileFileHelp",
  },

  // Providers
  localServers: {
    section: "providers",
    label: "providers.localTitle",
    help: "providers.localHelp",
  },
  providerKey: { section: "providers", label: "providers.key", help: "providers.openrouterHelp" },
  modelSources: {
    section: "providers",
    label: "providers.matrixTitle",
    help: "providers.matrixHelp",
  },

  // Sub-agents
  crewColumn: {
    section: "subAgents",
    label: "settings.crewColumn",
    help: "settings.crewColumnHelp",
  },
  crewSize: {
    section: "subAgents",
    label: "settings.crewSize",
    help: "settings.crewSizeHelp",
    keywords: ["settings.crewSize.figures", "settings.crewSize.cards", "settings.crewSize.rows"],
    parent: "crewColumn",
  },
  crewSide: {
    section: "subAgents",
    label: "settings.crewSide",
    keywords: ["settings.crewSide.left", "settings.crewSide.right"],
    parent: "crewColumn",
  },
  crewCalm: {
    section: "subAgents",
    label: "settings.crewCalm",
    help: "settings.crewCalmHelp",
    parent: "crewColumn",
  },
  subAgentExcerpts: {
    section: "subAgents",
    label: "settings.subAgentExcerpts",
    help: "settings.subAgentExcerptsHelp",
  },
  figureMotion: {
    section: "subAgents",
    label: "settings.figureMotion",
    help: "settings.figureMotionHelp",
  },
  subAgentModels: { section: "subAgents", label: "subAgentLib.defaults" },
  subAgentFiles: {
    section: "subAgents",
    label: "subAgentLib.provideBundled",
    help: "subAgentLib.provideBundledHelp",
    keywords: ["subAgentLib.files"],
  },

  // Skills
  skillNew: { section: "skills", label: "skills.newWithAgent", help: "skills.intro" },

  // Dictation
  dictationEnabled: {
    section: "dictation",
    label: "dictation.enabled",
    help: "dictation.enabledHelp",
  },
  dictationKey: { section: "dictation", label: "dictation.key", parent: "dictationEnabled" },
  dictationLanguage: {
    section: "dictation",
    label: "dictation.language",
    help: "dictation.languageHelp",
    parent: "dictationEnabled",
  },
  dictationModel: { section: "dictation", label: "dictation.model", parent: "dictationEnabled" },

  // Account
  accountServer: { section: "account", label: "account.server", help: "account.intro" },
  settingsSync: { section: "account", label: "sync.title", help: "sync.help" },

  // Updates
  hangarUpdate: { section: "updates", label: "menu.checkUpdates", keywords: ["settings.checkNow"] },
  autoUpdate: { section: "updates", label: "settings.autoUpdate", help: "settings.autoUpdateHelp" },
  licenses: { section: "updates", label: "settings.licenses", help: "settings.licensesHelp" },
  checkProgramUpdates: {
    section: "updates",
    label: "settings.checkProgramUpdates",
    help: "settings.checkProgramUpdatesHelp",
  },
  family: { section: "updates", label: "family.title" },
} as const satisfies Record<string, EntryDef>;

export type SettingId = keyof typeof CATALOG;

export interface SettingEntry {
  id: SettingId;
  section: SettingsSection;
  label: MessageKey;
  help?: MessageKey;
  keywords?: readonly MessageKey[];
  parent?: SettingId;
}

export function isSettingId(value: unknown): value is SettingId {
  return typeof value === "string" && Object.hasOwn(CATALOG, value);
}

export const SETTING_IDS: readonly SettingId[] = Object.keys(CATALOG).filter(isSettingId);

export function settingEntry(id: SettingId): SettingEntry {
  const { parent, ...entry }: EntryDef = CATALOG[id];
  return isSettingId(parent) ? { id, ...entry, parent } : { id, ...entry };
}

export const SETTINGS_CATALOG: readonly SettingEntry[] = SETTING_IDS.map(settingEntry);

/**
 * What the dialog shows until "Show all settings" is on: what a newcomer looks for in the first
 * weeks, one place for each everyday question. Everything else stays one switch or one search
 * away. The order follows the dialog.
 */
export const ESSENTIAL_SETTINGS: readonly SettingId[] = [
  // "Which language", "what happens when I close the window", "do my sessions come back".
  "language",
  "keepInTray",
  "restoreSessions",
  // The look people change first: light or dark, the terminal's colors and its text size.
  "theme",
  "terminalScheme",
  "fontSize",
  // How Hangar tells you an agent waits: the master switch, the desktop notice and the chime.
  "attentionEnabled",
  "notifyDesktop",
  "chime",
  // Which programs show in the sidebar (and adding one), and which others could be installed.
  "programList",
  "availablePrograms",
  // Dictation on or off; its model belongs to it, since the switch alone records nothing.
  "dictationEnabled",
  "dictationModel",
  // Local model servers: where Ollama, LM Studio and the others listen and their API keys.
  "localServers",
  // Hangar's version with "Check now", and automatic updates.
  "hangarUpdate",
  "autoUpdate",
];

const ESSENTIAL = new Set<SettingId>(ESSENTIAL_SETTINGS);

export function isEssential(id: SettingId): boolean {
  return ESSENTIAL.has(id);
}

/** Sections that hold an essential setting; simple mode lists only these (and the open one). */
export const SIMPLE_SECTIONS: readonly SettingsSection[] = SETTINGS_SECTIONS.filter((section) =>
  ESSENTIAL_SETTINGS.some((id) => CATALOG[id].section === section),
);

/** Whether simple mode trims `section` to its essential settings; the others show in full. */
export function trimmedInSimpleMode(section: SettingsSection): boolean {
  return SIMPLE_SECTIONS.includes(section);
}

/** The sections the tab list shows: all, or in simple mode the trimmed ones and the open one. */
export function listedSections(
  showAll: boolean,
  current: SettingsSection,
): readonly SettingsSection[] {
  if (showAll) return SETTINGS_SECTIONS;
  return SETTINGS_SECTIONS.filter(
    (section) => section === current || SIMPLE_SECTIONS.includes(section),
  );
}

/** The setting and the ones it sits under, nearest first. */
export function settingChain(id: SettingId): SettingId[] {
  const chain: SettingId[] = [];
  let current: SettingId | undefined = id;
  while (current !== undefined && !chain.includes(current)) {
    chain.push(current);
    current = settingEntry(current).parent;
  }
  return chain;
}

/**
 * Whether a row shows. Without simple mode every row does, and so does everything inside a row
 * that shows (`inside`: the settings below a switch belong to it). In simple mode a row shows
 * when it is essential or was jumped to (`revealed`); a row without an entry does not.
 */
export function settingShown(
  simple: boolean,
  revealed: ReadonlySet<SettingId>,
  inside: boolean,
  setting: SettingId | undefined,
): boolean {
  if (!simple || inside) return true;
  if (setting === undefined) return false;
  return isEssential(setting) || revealed.has(setting);
}

export type SettingsHit =
  | { kind: "section"; section: SettingsSection; label: string; positions: number[] }
  | {
      kind: "setting";
      id: SettingId;
      section: SettingsSection;
      label: string;
      /** The help line, shown below the name. */
      help: string;
      /** Matched characters of the label, for highlighting; empty when the help matched. */
      positions: number[];
    };

/** At most this many hits: a search that finds more is too short to mean one setting. */
export const SEARCH_LIMIT = 30;

/** A match in a name ranks above any match that only the help or the keywords hold. */
const NAME_SCORE = 10;

/** A text for display and search: placeholders like `{shortcut}` and a trailing "…" removed. */
export function plainText(text: string): string {
  return text
    .replace(/\s*\{\w+\}/g, "")
    .replace(/\s*(…|\.\.\.)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Lowercase per UTF-16 unit, so indices stay aligned with the text even where a lowercase form is
 * longer (Turkish dotted I), as in fuzzy.ts.
 */
function fold(text: string): string {
  let folded = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    const lower = char.toLowerCase();
    folded += lower.length === 1 ? lower : char;
  }
  return folded;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

function startsWord(text: string, index: number): boolean {
  return index === 0 || !WORD_CHAR.test(text[index - 1] ?? "");
}

/**
 * Where every word of the query stands in the text, preferring the start of a word, and how well:
 * the text's start counts most, a word's start more than its middle. `null` when a word is
 * missing. Whole words rather than letters in order: a settings name is a short sentence, and
 * scattered letters ("sound" in "Show CPU and GPU") would only add noise.
 */
export function wordMatch(
  words: readonly string[],
  text: string,
): { score: number; positions: number[] } | null {
  const folded = fold(text);
  let score = 0;
  const positions = new Set<number>();
  for (const word of words) {
    let first = -1;
    let best = -1;
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + 1)) {
      if (first < 0) first = at;
      if (startsWord(folded, at)) {
        best = at;
        break;
      }
    }
    const at = best >= 0 ? best : first;
    if (at < 0) return null;
    score += at === 0 ? 3 : best >= 0 ? 2 : 1;
    for (let offset = 0; offset < word.length; offset += 1) positions.add(at + offset);
  }
  return { score, positions: [...positions].sort((a, b) => a - b) };
}

/**
 * Sections and settings for the query: a section by its name, a setting by its name, or else by
 * its help and keywords. Every word of the query has to appear; a name match ranks first, the
 * start of a word above its middle. Best first; an empty query finds nothing. `absent`: settings
 * this computer does not offer, never found.
 */
export function searchSettings(
  query: string,
  t: Translate,
  absent: ReadonlySet<SettingId> = new Set(),
): SettingsHit[] {
  const words = fold(query.trim())
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) return [];
  const scored: { hit: SettingsHit; score: number; index: number }[] = [];
  SETTINGS_SECTIONS.forEach((section, index) => {
    const label = t(SECTION_NAMES[section]);
    const match = wordMatch(words, label);
    if (match !== null) {
      scored.push({
        hit: { kind: "section", section, label, positions: match.positions },
        score: NAME_SCORE + match.score,
        index,
      });
    }
  });
  SETTINGS_CATALOG.forEach((entry, position) => {
    if (absent.has(entry.id)) return;
    const label = plainText(t(entry.label));
    const rawHelp = entry.help === undefined ? "" : t(entry.help);
    // A help that names a key or a program through a placeholder reads oddly without it: it is
    // searched, but not shown.
    const help = rawHelp.includes("{") ? "" : plainText(rawHelp);
    const index = SETTINGS_SECTIONS.length + position;
    const hit = { kind: "setting" as const, id: entry.id, section: entry.section, label, help };
    const named = wordMatch(words, label);
    if (named !== null) {
      scored.push({
        hit: { ...hit, positions: named.positions },
        score: NAME_SCORE + named.score,
        index,
      });
      return;
    }
    // Name, help and keywords together: "font size" finds "Text size" with its keyword "Font".
    const extra = (entry.keywords ?? []).map((key) => plainText(t(key)));
    const described = wordMatch(words, [label, plainText(rawHelp), ...extra].join(" "));
    if (described !== null) {
      scored.push({ hit: { ...hit, positions: [] }, score: described.score, index });
    }
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, SEARCH_LIMIT).map((item) => item.hit);
}
