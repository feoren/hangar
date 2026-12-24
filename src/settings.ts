// App settings (language, appearance, attention, program details, updates).
// Layout and font size live separately in layout.ts. Stored per machine in localStorage; if storage
// is missing or its content is invalid, the defaults apply. The security switches (claims, gate,
// command guard), the protected settings (paste warning, automatic updates, HANGAR.md,
// Hangar's status line, snippets), the notice settings (session restore, attention, taskbar flash, desktop
// notifications, chime, quiet hours, daily budget) and whether the dictation key is on are the exception: the panel and file viewer windows share
// this localStorage, so the backend keeps them for the main window alone (mainStore.ts); they are
// neither read from nor written to localStorage here.

import { DEFAULT_EARLY_PERCENT, parseBudget } from "./costs";
import { DEFAULT_DICTATION, parseDictationPrefs, type DictationPrefs } from "./dictation";
import { DEFAULT_DOT_ANIMATION, parseDotAnimation, type DotAnimation } from "./dotAnimation";
import {
  DEFAULT_CREW_SIDE,
  DEFAULT_CREW_SIZE,
  parseCrewSide,
  parseCrewSize,
  type CrewSide,
  type CrewSize,
} from "./crew";
import { DEFAULT_FIGURE_MOTION, parseFigureMotion, type FigureMotion } from "./figureMotion";
import { clamp } from "./layout";
import { isLanguage, type Language } from "./i18n";
import { DEFAULT_PROGRAM_PREFS, parseProgramPrefs, type ProgramPrefs } from "./programPrefs";
import { DEFAULT_MODEL_GROUPS, parseModelGroups, type ModelGroups } from "./modelGroups";
import type { RowLineCount } from "./rowLayout";
import { DEFAULT_ROW_LAYOUTS, DEFAULT_ROW_LINES, parseRowLines, type RowLayouts } from "./rowLines";
import { DEFAULT_DRIVE_PLACE, parseDrivePlace, type DrivePlace } from "./hangarDrive";
import { DEFAULT_NOTE_PLACE, parseNotePlace, type NotePlace } from "./hangarNote";
import {
  DEFAULT_NOTES_OPEN_IN,
  parseNotesOpenIn,
  parseNotesPanelHidden,
  type NotesOpenIn,
} from "./notesMode";
import {
  DEFAULT_ACCENT,
  DEFAULT_SYSTEM_PAIR,
  parseAccent,
  parseAppearanceSetting,
  parsePairAppearance,
  type Accent,
  type Appearance,
  type AppearanceSetting,
} from "./appearance";
import { DEFAULT_DESIGN, parseBrainDesign, type BrainDesign } from "./brainDesign";
import { DEFAULT_DRAWING, parseBrainDrawing, type BrainDrawing } from "./brainDrawing";
import { DEFAULT_SHAPE, parseBrainShape, type BrainShape } from "./brainShape";
import { DEFAULT_TREE_FLOW, parseTreeFlow, type TreeFlowPrefs } from "./treeFlow";
import { defaultSnippets, parseSnippets, type Snippet } from "./snippets";
import {
  DEFAULT_TERMINAL_LOOK,
  parseColorScheme,
  isCursorStyle,
  isTerminalFont,
  type ColorScheme,
  type CursorStyle,
  type TerminalFont,
} from "./terminalLook";
import { DEFAULT_QUIET_HOURS, parseQuietHours, type QuietHours } from "./quietHours";
import { DEFAULT_SPEECH, parseSpeechPrefs, type SpeechPrefs } from "./speakQuestions";
import { isSessionGrouping, type SessionGrouping } from "./sessionGroups";
import { clampStallMinutes, STALL_MINUTES } from "./stall";
import { clampWaitMinutes, WAIT_MINUTES } from "./waitHint";
import { DEFAULT_LOOKS, parseStateLooks, type StateLooks } from "./stateLook";
import { DEFAULT_VIEWER_THEME, parseViewerTheme, type ViewerTheme } from "./viewerThemes";

export const SETTINGS_STORAGE_KEY = "hangar.settings";

/** Settings the backend keeps (mainStore.ts), never localStorage. */
export const SECURITY_SWITCH_KEYS = [
  "claimsEnabled",
  "gateEnabled",
  "commandGuardEnabled",
] as const;

export type SecuritySwitchKey = (typeof SECURITY_SWITCH_KEYS)[number];

/** The security switches as the backend stores them (`main_store.rs`). */
export type SecuritySwitches = Record<SecuritySwitchKey, boolean>;

/**
 * Settings that decide what reaches an agent or the machine, kept by the backend (mainStore.ts):
 * a viewer that could write them could switch the paste warning or updates off, or plant a
 * snippet that is later pasted into an agent session.
 */
export const PROTECTED_KEYS = [
  "warnMultilinePaste",
  "autoUpdate",
  "hangarMd",
  "statusLine",
  "snippets",
] as const;

export type ProtectedKey = (typeof PROTECTED_KEYS)[number];

/** The protected settings as the backend stores them (`main_store.rs`, `ProtectedSettings`). */
export type ProtectedSettings = Pick<Settings, ProtectedKey>;

/**
 * Settings that decide whether sessions come back and whether a session that waits for the
 * person or a budget that was reached shows itself, kept by the backend with the start
 * preferences (mainStore.ts `MainPrefs`): a viewer that could write them could silence the
 * notices of an agent asking for approval, turn the restore off, or set the budget out of reach.
 */
export const NOTICE_KEYS = [
  "restoreSessions",
  "attentionEnabled",
  "taskbarFlash",
  "notifyDesktop",
  "chime",
  "quietHours",
  "dailyBudget",
  "budgetEarlyPercent",
  "morningReview",
] as const;

export type NoticeKey = (typeof NOTICE_KEYS)[number];

/** The notice settings as the backend stores them (`main_store.rs`, `MainPrefs`). */
export type NoticeSettings = Pick<Settings, NoticeKey>;

/**
 * Whether holding the dictation key opens the microphone, kept by the backend with the start
 * preferences (mainStore.ts `MainPrefs`): a viewer that could write it could turn the key on, so
 * that the next press of the dictation key opens the microphone instead of reaching the program.
 */
export const DICTATION_KEY = "dictationEnabled";

/** Every setting the backend keeps and localStorage never holds. */
export const BACKEND_KEYS: readonly string[] = [
  ...SECURITY_SWITCH_KEYS,
  ...PROTECTED_KEYS,
  ...NOTICE_KEYS,
  DICTATION_KEY,
];

export const QUIET_SECONDS = { min: 1, max: 30, default: 3 } as const;
/**
 * Scrollback per session: xterm holds this many lines and this many are saved.
 * Every line costs memory (10,000 lines are about 34 MB per terminal), hence 5000 as the default.
 */
export const SCROLLBACK_LINES = { min: 500, max: 10_000, step: 500, default: 5000 } as const;

/** How fast the second brain turns, in percent of the pace it was made for. */
export const BRAIN_SPIN = { min: 25, max: 300, step: 25, default: 100 } as const;

/** Chime volume in percent; quiet by default, a hint and not an alarm. */
export const CHIME_VOLUME = { min: 5, max: 100, step: 5, default: 40 } as const;

export interface Settings {
  language: Language;
  /**
   * Appearance (appearance.ts); "system" shows `lightAppearance` or `darkAppearance` as the
   * operating system is light or dark, also at runtime. Named `theme` since the time it held
   * only light, dark and system, which keep their meaning.
   */
  theme: AppearanceSetting;
  /** What "System" shows while the operating system is light: a light appearance. */
  lightAppearance: Appearance;
  /** What "System" shows while the operating system is dark: a dark appearance. */
  darkAppearance: Appearance;
  /** Buttons, focus, selection and links, in every appearance. */
  accent: Accent;
  attentionEnabled: boolean;
  /** Color and pulse of each session state in the sidebar (stateLook.ts). */
  looks: StateLooks;
  /** How the dots of a working session move (dotAnimation.ts). */
  dotAnimation: DotAnimation;
  /**
   * How a session row in the sidebar lays out its facts, one layout per line count: the row
   * builder (rowLayout.ts, rowLines.ts).
   */
  rowLayouts: RowLayouts;
  /** The line count whose layout the sidebar shows (rowLines.ts). */
  rowLines: RowLineCount;
  /** The animated flow on the sidebar's tree guides and the rate on the rows (treeFlow.ts). */
  treeFlow: TreeFlowPrefs;
  quietSeconds: number;
  /**
   * Minutes without anything new on a working agent's screen before its row hints that it may be
   * stuck (stall.ts); 0 turns the hint off.
   */
  stallMinutes: number;
  /**
   * Minutes a session waits for the person before its row says for how long and its dot pulses
   * (waitHint.ts); 0 turns the hint off.
   */
  waitMinutes: number;
  /** The taskbar icon flashes when a session starts waiting in the background (taskbarFlash.ts). */
  taskbarFlash: boolean;
  /** Desktop notification when a session starts waiting in the background (desktopNotify.ts). */
  notifyDesktop: boolean;
  /** A soft chime when a session starts waiting out of sight (chime.ts). */
  chime: boolean;
  /** Chime volume in percent (CHIME_VOLUME). */
  chimeVolume: number;
  /** Daily window without taskbar flash, chime and desktop notifications (quietHours.ts). */
  quietHours: QuietHours;
  /**
   * CPU and memory of each session in its row's tooltip, and a mark on outliers (resources.ts).
   * Off: the window does not ask the backend at all.
   */
  showResources: boolean;
  /**
   * Offer the second brain (ADR 0040): its buttons beside home and above the session, its view
   * and the docked minimap (BrainView.tsx). Off: none of them shows, its code never loads.
   */
  secondBrain: boolean;
  /** The shape the second brain takes (brainShape.ts); an unknown value is the brain. */
  brainShape: BrainShape;
  /** How the second brain looks (brainDesign.ts); an unknown value is the standard look. */
  brainDesign: BrainDesign;
  /** How the shapes are drawn (brainDrawing.ts); an unknown value is the one with bodies. */
  brainDrawing: BrainDrawing;
  /** The second brain turns on its own; off, it stands still until the person turns it. */
  brainSpin: boolean;
  /** How fast it turns, in percent (BRAIN_SPIN). */
  brainSpinSpeed: number;
  /**
   * A session whose estimated cost reaches this many dollars gets a quiet mark on its row and a
   * line in its peek; the agent is never interrupted (costs.ts `overCostLimit`). `null`: off, as
   * the cost is only known for some programs. Display only, so it lives in localStorage.
   */
  sessionCostLimit: number | null;
  /**
   * On battery, Hangar polls less often and stills the row pulses (power.ts). Only offered where
   * the backend can tell battery from AC; on AC it changes nothing.
   */
  powerSaving: boolean;
  /**
   * Closing the window only hides it; an icon in the notification area brings it back or quits
   * (tray.ts). Off: closing quits, as before.
   */
  keepInTray: boolean;
  /** Off: Hangar launches no programs to read their version. */
  showVersions: boolean;
  /**
   * The Settings dialog shows every setting; off, only the essential ones (ADR 0041,
   * settingsCatalog.ts). Display only, so it lives in localStorage.
   */
  showAllSettings: boolean;
  /** Off: Hangar reads no program icons and shows letter badges. */
  showIcons: boolean;
  autoUpdate: boolean;
  /** Off: Hangar does not ask npm, PyPI and GitHub for new versions of the programs. */
  checkProgramUpdates: boolean;
  /** Off: nothing is remembered on exit and nothing restored on start. */
  restoreSessions: boolean;
  /** Lines of scrollback per session, in the terminal and when saving. */
  scrollbackLines: number;
  /**
   * The sub-agent view shows each sub-agent's newest text. Off: the backend reads no assistant
   * text at all. The excerpts are never stored, whatever this says.
   */
  subAgentExcerpts: boolean;
  /** The running sub-agents stand beside the session's terminal (CrewColumn.tsx). */
  crewColumn: boolean;
  /** How big each of them stands there: figures, cards or one row (crew.ts). */
  crewSize: CrewSize;
  /** Which side of the terminal the crew stands on. */
  crewSide: CrewSide;
  /** The crew's calm look: no stage and no light ring, a state dot. Calm mode implies it. */
  crewCalm: boolean;
  /** How the model menu of an agent sets its groups apart (modelGroups.ts). */
  modelGroups: ModelGroups;
  /**
   * Calm mode (ADR 0042): numbers, system bar, animations, figures and the minimap step aside;
   * the terminal and the session list with its status stay (calm.ts).
   */
  calmMode: boolean;
  /**
   * The bundled figures play their calm idle loop or stand still (figureMotion.ts). Reduced
   * motion, power saving and a hidden window keep them still whatever this says.
   */
  figureMotion: FigureMotion;
  /**
   * The backend watches which files each session's agent changes and warns when two sessions
   * touch the same file or lines (claims.ts). Off: no watcher and no git call for it.
   */
  claimsEnabled: boolean;
  /**
   * Claude Code sessions started while this is on ask Hangar before editing a file another
   * session is changing (gate.ts). Only effective together with `claimsEnabled`.
   */
  gateEnabled: boolean;
  /**
   * While the gate is active, a team session's agent waits for the person before a shell command
   * that matches a rule of command-guard.toml (backend command_guard.rs). On by default; applies
   * to running sessions at once.
   */
  commandGuardEnabled: boolean;
  /**
   * Every agent start hands the agent HANGAR.md from Hangar's config folder as an extra
   * instruction, where its program takes one (backend `instructions.rs`). On by default: the
   * file starts as a comment only, which sends nothing until the user writes into it.
   */
  hangarMd: boolean;
  /**
   * Claude Code and Qwen Code sessions started from Hangar show Hangar's status line instead of
   * their own, and Codex CLI shows its built-in fields in Hangar's order (backend). The user's own
   * settings files stay untouched; applies from the next start of a session. Protected: it decides
   * what command an agent runs to draw its status line.
   */
  statusLine: boolean;
  /**
   * Hangar's own bar above the terminal (HangarBar.tsx) for agent sessions whose program does not
   * show Hangar's status line itself. Display only, so it lives in localStorage.
   */
  hangarBar: boolean;
  /**
   * An agent started in a fresh worktree first checks whether the base branch has new commits
   * upstream and asks before pulling them, where its program takes a first prompt.
   */
  worktreeUpstreamCheck: boolean;
  /**
   * Ctrl+V and Shift+Insert ask before text that would run line by line (no bracketed paste) or
   * hides characters (clipboardPaste.ts). On by default, against pastejacking.
   */
  warnMultilinePaste: boolean;
  /** Order, visibility and icons of the terminals and agents (programPrefs.ts). */
  programs: ProgramPrefs;
  /** Terminal colors; every scheme follows the app theme (terminalLook.ts). */
  terminalScheme: ColorScheme;
  /** "default" keeps the font stack Hangar used before. */
  terminalFont: TerminalFont;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  /** Colors of the file viewer window; every theme follows the app theme (viewerThemes.ts). */
  viewerTheme: ViewerTheme;
  /** The sidebar groups the sessions by program or by project folder (sessionGroups.ts). */
  sessionGrouping: SessionGrouping;
  /**
   * Where the sidebar shows Hangar Drive's logo (hangarDrive.ts `DrivePlace`); the session
   * menu's entry stays in every case. Display only, so it lives in localStorage.
   */
  drivePlace: DrivePlace;
  /**
   * Where the sidebar shows Hangar Note's logo for a new note (hangarNote.ts `NotePlace`); the
   * session menu's entry stays in every case. Display only, so it lives in localStorage.
   */
  notePlace: NotePlace;
  /**
   * Where a click on a note in the notes panel opens it while Hangar Note is installed
   * (notesMode.ts, ADR 0037). Display only, so it lives in localStorage.
   */
  notesOpenIn: NotesOpenIn;
  /**
   * Whether the right panel leaves out its notes tab while Hangar Note is installed; the notes
   * are then in Hangar Note. No effect without it (notesMode.ts).
   */
  notesPanelHidden: boolean;
  /** Stored texts for agents (snippets.ts); seeded in the language of the first start. */
  snippets: Snippet[];
  /**
   * Estimated dollars per day after which Hangar warns once that day (costs.ts); `null`: no
   * budget.
   */
  dailyBudget: number | null;
  /** Warn once a day already at this share of the budget, in percent (costs.ts); `null`: off. */
  budgetEarlyPercent: number | null;
  /** Offer yesterday's summary on the first start or focus of a day (morningReview.ts). */
  morningReview: boolean;
  /**
   * Hold a key to dictate into the session (dictation.ts); off by default. Kept by the backend
   * (`DICTATION_KEY`), never in localStorage.
   */
  dictationEnabled: boolean;
  /**
   * Model, language and key of the dictation. Kept in localStorage: another window that rewrote
   * them could only pick the other pinned model, language or key, and every key still records
   * only while it is held. A model is downloaded only through the main window's consent box
   * (main-window commands).
   */
  dictation: DictationPrefs;
  /**
   * Reading waiting sessions aloud (speakQuestions.ts); off by default. Kept in localStorage: it
   * only adds a notice on top of the protected ones, which another window cannot silence
   * (ADR 0031).
   */
  speech: SpeechPrefs;
}

type Flag =
  | "attentionEnabled"
  | "taskbarFlash"
  | "notifyDesktop"
  | "chime"
  | "showResources"
  | "secondBrain"
  | "brainSpin"
  | "powerSaving"
  | "keepInTray"
  | "showVersions"
  | "showAllSettings"
  | "showIcons"
  | "autoUpdate"
  | "checkProgramUpdates"
  | "restoreSessions"
  | "subAgentExcerpts"
  | "crewColumn"
  | "crewCalm"
  | "calmMode"
  | "claimsEnabled"
  | "gateEnabled"
  | "commandGuardEnabled"
  | "hangarMd"
  | "statusLine"
  | "hangarBar"
  | "worktreeUpstreamCheck"
  | "warnMultilinePaste"
  | "cursorBlink";

export function defaultSettings(language: Language): Settings {
  return {
    language,
    theme: "system",
    lightAppearance: DEFAULT_SYSTEM_PAIR.light,
    darkAppearance: DEFAULT_SYSTEM_PAIR.dark,
    accent: DEFAULT_ACCENT,
    attentionEnabled: true,
    looks: DEFAULT_LOOKS,
    dotAnimation: DEFAULT_DOT_ANIMATION,
    rowLayouts: DEFAULT_ROW_LAYOUTS,
    rowLines: DEFAULT_ROW_LINES,
    treeFlow: DEFAULT_TREE_FLOW,
    quietSeconds: QUIET_SECONDS.default,
    stallMinutes: STALL_MINUTES.default,
    waitMinutes: WAIT_MINUTES.default,
    taskbarFlash: true,
    notifyDesktop: true,
    chime: true,
    chimeVolume: CHIME_VOLUME.default,
    quietHours: DEFAULT_QUIET_HOURS,
    showResources: true,
    secondBrain: true,
    brainShape: DEFAULT_SHAPE,
    brainDesign: DEFAULT_DESIGN,
    brainDrawing: DEFAULT_DRAWING,
    brainSpin: true,
    brainSpinSpeed: BRAIN_SPIN.default,
    sessionCostLimit: null,
    powerSaving: true,
    keepInTray: false,
    showVersions: true,
    // Newcomers see the essentials first; one switch shows the rest.
    showAllSettings: false,
    showIcons: true,
    autoUpdate: true,
    checkProgramUpdates: true,
    restoreSessions: true,
    scrollbackLines: SCROLLBACK_LINES.default,
    subAgentExcerpts: true,
    crewColumn: true,
    crewSize: DEFAULT_CREW_SIZE,
    crewSide: DEFAULT_CREW_SIDE,
    crewCalm: false,
    modelGroups: DEFAULT_MODEL_GROUPS,
    calmMode: false,
    figureMotion: DEFAULT_FIGURE_MOTION,
    claimsEnabled: true,
    gateEnabled: true,
    commandGuardEnabled: true,
    hangarMd: true,
    statusLine: true,
    hangarBar: true,
    worktreeUpstreamCheck: true,
    warnMultilinePaste: true,
    programs: DEFAULT_PROGRAM_PREFS,
    terminalScheme: DEFAULT_TERMINAL_LOOK.scheme,
    terminalFont: DEFAULT_TERMINAL_LOOK.font,
    cursorStyle: DEFAULT_TERMINAL_LOOK.cursorStyle,
    cursorBlink: DEFAULT_TERMINAL_LOOK.cursorBlink,
    viewerTheme: DEFAULT_VIEWER_THEME,
    sessionGrouping: "program",
    drivePlace: DEFAULT_DRIVE_PLACE,
    notePlace: DEFAULT_NOTE_PLACE,
    notesOpenIn: DEFAULT_NOTES_OPEN_IN,
    notesPanelHidden: false,
    snippets: defaultSnippets(language),
    dailyBudget: null,
    budgetEarlyPercent: DEFAULT_EARLY_PERCENT,
    morningReview: true,
    dictationEnabled: false,
    dictation: DEFAULT_DICTATION,
    speech: DEFAULT_SPEECH,
  };
}

/** Rounded to the step size and clamped. */
export function clampBrainSpin(value: number): number {
  const stepped = Math.round(value / BRAIN_SPIN.step) * BRAIN_SPIN.step;
  return clamp(stepped, BRAIN_SPIN.min, BRAIN_SPIN.max);
}

/** Rounded to the step size and clamped. */
export function clampChimeVolume(value: number): number {
  const stepped = Math.round(value / CHIME_VOLUME.step) * CHIME_VOLUME.step;
  return clamp(stepped, CHIME_VOLUME.min, CHIME_VOLUME.max);
}

export function clampQuietSeconds(value: number): number {
  return clamp(value, QUIET_SECONDS.min, QUIET_SECONDS.max);
}

/** Rounded to the step size and clamped. */
export function clampScrollbackLines(value: number): number {
  const stepped = Math.round(value / SCROLLBACK_LINES.step) * SCROLLBACK_LINES.step;
  return clamp(stepped, SCROLLBACK_LINES.min, SCROLLBACK_LINES.max);
}

/** Reads stored settings; missing or invalid values are replaced with defaults. */
export function parseSettings(text: string | null, fallbackLanguage: Language): Settings {
  const defaults = defaultSettings(fallbackLanguage);
  if (!text) return defaults;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return defaults;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return defaults;
  const get = (key: keyof Settings): unknown => (key in raw ? Reflect.get(raw, key) : undefined);
  const flag = (key: Flag): boolean => {
    const value = get(key);
    return typeof value === "boolean" ? value : defaults[key];
  };
  const language = get("language");
  const theme = get("theme");
  const quiet = get("quietSeconds");
  const stall = get("stallMinutes");
  const wait = get("waitMinutes");
  const rows = parseRowLines({
    rowLayouts: get("rowLayouts"),
    rowLines: get("rowLines"),
    rowLayout: Reflect.get(raw, "rowLayout"),
    rowLayoutBefore: Reflect.get(raw, "rowLayoutBefore"),
    rowStyle: Reflect.get(raw, "rowStyle"),
  });
  const lines = get("scrollbackLines");
  const volume = get("chimeVolume");
  const spinSpeed = get("brainSpinSpeed");
  const scheme = get("terminalScheme");
  const font = get("terminalFont");
  const cursorStyle = get("cursorStyle");
  const viewerTheme = get("viewerTheme");
  const grouping = get("sessionGrouping");
  const chosenLanguage = isLanguage(language) ? language : defaults.language;
  return {
    language: chosenLanguage,
    theme: parseAppearanceSetting(theme),
    lightAppearance: parsePairAppearance(get("lightAppearance"), "light"),
    darkAppearance: parsePairAppearance(get("darkAppearance"), "dark"),
    accent: parseAccent(get("accent")),
    // Never from localStorage, like the notice settings below: the backend keeps them.
    attentionEnabled: defaults.attentionEnabled,
    // Older versions stored one attention color instead; it carries over to both waiting states.
    looks: parseStateLooks(get("looks"), Reflect.get(raw, "attentionColor")),
    dotAnimation: parseDotAnimation(get("dotAnimation")),
    // Earlier versions stored one layout (and before the row builder one of fourteen row
    // styles); it goes to its line count once, and the next save stores the layouts instead.
    rowLayouts: rows.rowLayouts,
    rowLines: rows.rowLines,
    treeFlow: parseTreeFlow(get("treeFlow")),
    quietSeconds:
      typeof quiet === "number" && Number.isFinite(quiet)
        ? clampQuietSeconds(quiet)
        : defaults.quietSeconds,
    stallMinutes:
      typeof stall === "number" && Number.isFinite(stall)
        ? clampStallMinutes(stall)
        : defaults.stallMinutes,
    waitMinutes:
      typeof wait === "number" && Number.isFinite(wait)
        ? clampWaitMinutes(wait)
        : defaults.waitMinutes,
    taskbarFlash: defaults.taskbarFlash,
    notifyDesktop: defaults.notifyDesktop,
    chime: defaults.chime,
    chimeVolume:
      typeof volume === "number" && Number.isFinite(volume)
        ? clampChimeVolume(volume)
        : defaults.chimeVolume,
    quietHours: defaults.quietHours,
    showResources: flag("showResources"),
    secondBrain: flag("secondBrain"),
    brainShape: parseBrainShape(get("brainShape")),
    brainDesign: parseBrainDesign(get("brainDesign")),
    brainDrawing: parseBrainDrawing(get("brainDrawing")),
    brainSpin: flag("brainSpin"),
    brainSpinSpeed:
      typeof spinSpeed === "number" && Number.isFinite(spinSpeed)
        ? clampBrainSpin(spinSpeed)
        : defaults.brainSpinSpeed,
    sessionCostLimit: parseBudget(get("sessionCostLimit")),
    powerSaving: flag("powerSaving"),
    keepInTray: flag("keepInTray"),
    showVersions: flag("showVersions"),
    // Settings stored before simple mode existed keep showing everything: whoever knows the
    // full dialog would otherwise find sections and rows gone. New installs start simple.
    showAllSettings: typeof get("showAllSettings") === "boolean" ? flag("showAllSettings") : true,
    showIcons: flag("showIcons"),
    // Never from localStorage, like the switches below: the backend keeps them (mainStore.ts).
    autoUpdate: defaults.autoUpdate,
    checkProgramUpdates: flag("checkProgramUpdates"),
    restoreSessions: defaults.restoreSessions,
    scrollbackLines:
      typeof lines === "number" && Number.isFinite(lines)
        ? clampScrollbackLines(lines)
        : defaults.scrollbackLines,
    subAgentExcerpts: flag("subAgentExcerpts"),
    crewColumn: flag("crewColumn"),
    crewSize: parseCrewSize(get("crewSize")),
    crewSide: parseCrewSide(get("crewSide")),
    crewCalm: flag("crewCalm"),
    modelGroups: parseModelGroups(get("modelGroups")),
    calmMode: flag("calmMode"),
    figureMotion: parseFigureMotion(get("figureMotion")),
    // Never from localStorage: any window of this origin could have written them there.
    claimsEnabled: defaults.claimsEnabled,
    gateEnabled: defaults.gateEnabled,
    commandGuardEnabled: defaults.commandGuardEnabled,
    hangarMd: defaults.hangarMd,
    statusLine: defaults.statusLine,
    hangarBar: flag("hangarBar"),
    worktreeUpstreamCheck: flag("worktreeUpstreamCheck"),
    warnMultilinePaste: defaults.warnMultilinePaste,
    programs: parseProgramPrefs(get("programs")),
    terminalScheme: parseColorScheme(scheme) ?? defaults.terminalScheme,
    terminalFont: isTerminalFont(font) ? font : defaults.terminalFont,
    cursorStyle: isCursorStyle(cursorStyle) ? cursorStyle : defaults.cursorStyle,
    cursorBlink: flag("cursorBlink"),
    viewerTheme: parseViewerTheme(viewerTheme) ?? defaults.viewerTheme,
    sessionGrouping: isSessionGrouping(grouping) ? grouping : defaults.sessionGrouping,
    drivePlace: parseDrivePlace(get("drivePlace")),
    notePlace: parseNotePlace(get("notePlace")),
    notesOpenIn: parseNotesOpenIn(get("notesOpenIn")),
    notesPanelHidden: parseNotesPanelHidden(get("notesPanelHidden")),
    snippets: defaultSnippets(chosenLanguage),
    // Never from localStorage either: the backend keeps it with the notices (mainStore.ts).
    dailyBudget: defaults.dailyBudget,
    budgetEarlyPercent: defaults.budgetEarlyPercent,
    morningReview: defaults.morningReview,
    // Never from localStorage, like the switches: the backend keeps it (mainStore.ts).
    dictationEnabled: defaults.dictationEnabled,
    dictation: parseDictationPrefs(get("dictation")),
    speech: parseSpeechPrefs(get("speech")),
  };
}

/** The gate needs the claims: it asks only about files another session is known to change. */
export function gateActive(settings: Pick<Settings, "claimsEnabled" | "gateEnabled">): boolean {
  return settings.claimsEnabled && settings.gateEnabled;
}

export function loadSettings(fallbackLanguage: Language): Settings {
  try {
    return parseSettings(localStorage.getItem(SETTINGS_STORAGE_KEY), fallbackLanguage);
  } catch {
    return defaultSettings(fallbackLanguage);
  }
}

/** Are settings already stored? Tells existing users apart from the very first start. */
export function hasStoredSettings(): boolean {
  try {
    return localStorage.getItem(SETTINGS_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(withoutBackendKeys(settings)));
  } catch {
    // Without storage, the defaults apply again on the next start.
  }
}

/** The settings as stored in localStorage: without what the backend keeps (`BACKEND_KEYS`). */
export function withoutBackendKeys(settings: Settings): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).filter(([key]) => !BACKEND_KEYS.includes(key)),
  );
}

/** The protected settings of `settings`. */
export function protectedOf(settings: ProtectedSettings): ProtectedSettings {
  return {
    warnMultilinePaste: settings.warnMultilinePaste,
    autoUpdate: settings.autoUpdate,
    hangarMd: settings.hangarMd,
    statusLine: settings.statusLine,
    snippets: settings.snippets,
  };
}

/**
 * The protected settings an older Hangar kept in the stored settings text, for the one migration
 * to the backend (mainStore.ts); missing or invalid values are the defaults, never stored
 * snippets are the defaults in `language`.
 */
export function legacyProtected(text: string | null, language: Language): ProtectedSettings {
  const defaults = defaultSettings(language);
  let raw: unknown = null;
  try {
    raw = text === null ? null : JSON.parse(text);
  } catch {
    return protectedOf(defaults);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return protectedOf(defaults);
  const flag = (key: "warnMultilinePaste" | "autoUpdate" | "hangarMd"): boolean => {
    const value: unknown = Reflect.get(raw, key);
    return typeof value === "boolean" ? value : defaults[key];
  };
  const storedLanguage: unknown = Reflect.get(raw, "language");
  return {
    warnMultilinePaste: flag("warnMultilinePaste"),
    autoUpdate: flag("autoUpdate"),
    hangarMd: flag("hangarMd"),
    // Came after the move to the backend: no older version kept it here.
    statusLine: defaults.statusLine,
    snippets: parseSnippets(
      "snippets" in raw ? Reflect.get(raw, "snippets") : undefined,
      isLanguage(storedLanguage) ? storedLanguage : language,
    ),
  };
}

/** The notice settings of `settings`. */
export function noticesOf(settings: NoticeSettings): NoticeSettings {
  return {
    restoreSessions: settings.restoreSessions,
    attentionEnabled: settings.attentionEnabled,
    taskbarFlash: settings.taskbarFlash,
    notifyDesktop: settings.notifyDesktop,
    chime: settings.chime,
    quietHours: settings.quietHours,
    dailyBudget: settings.dailyBudget,
    budgetEarlyPercent: settings.budgetEarlyPercent,
    morningReview: settings.morningReview,
  };
}

/**
 * The notice settings an older Hangar kept in the stored settings text, for the one migration to
 * the backend (mainStore.ts); missing or invalid values are the defaults.
 */
export function legacyNotices(text: string | null): NoticeSettings {
  const defaults = noticesOf(defaultSettings("en"));
  let raw: unknown = null;
  try {
    raw = text === null ? null : JSON.parse(text);
  } catch {
    return defaults;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return defaults;
  const flag = (
    key: Exclude<NoticeKey, "quietHours" | "dailyBudget" | "budgetEarlyPercent" | "morningReview">,
  ): boolean => {
    const value: unknown = Reflect.get(raw, key);
    return typeof value === "boolean" ? value : defaults[key];
  };
  return {
    restoreSessions: flag("restoreSessions"),
    attentionEnabled: flag("attentionEnabled"),
    taskbarFlash: flag("taskbarFlash"),
    notifyDesktop: flag("notifyDesktop"),
    chime: flag("chime"),
    quietHours: parseQuietHours(Reflect.get(raw, "quietHours")),
    dailyBudget: parseBudget(Reflect.get(raw, "dailyBudget")),
    // Both came after the move to the backend: no older version kept them here.
    budgetEarlyPercent: defaults.budgetEarlyPercent,
    morningReview: defaults.morningReview,
  };
}

/** The switches of `settings`. */
export function switchesOf(settings: SecuritySwitches): SecuritySwitches {
  return {
    claimsEnabled: settings.claimsEnabled,
    gateEnabled: settings.gateEnabled,
    commandGuardEnabled: settings.commandGuardEnabled,
  };
}

/**
 * The switches an older Hangar kept in the stored settings text, for the one migration to the
 * backend (mainStore.ts); missing or invalid values are on.
 */
export function legacySwitches(text: string | null): SecuritySwitches {
  const defaults = switchesOf(defaultSettings("en"));
  let raw: unknown = null;
  try {
    raw = text === null ? null : JSON.parse(text);
  } catch {
    return defaults;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return defaults;
  const flag = (key: SecuritySwitchKey): boolean => {
    const value: unknown = Reflect.get(raw, key);
    return typeof value === "boolean" ? value : defaults[key];
  };
  return {
    claimsEnabled: flag("claimsEnabled"),
    gateEnabled: flag("gateEnabled"),
    commandGuardEnabled: flag("commandGuardEnabled"),
  };
}

/** The stored settings text, read once at start for [`legacySwitches`]. */
export function readStoredSettingsText(): string | null {
  try {
    return localStorage.getItem(SETTINGS_STORAGE_KEY);
  } catch {
    return null;
  }
}
