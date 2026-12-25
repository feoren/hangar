import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { AccountSettings } from "./AccountSettings";
import type { LimitsView, ResourceLimits } from "./resourceLimits";
import type { Appearance } from "./appearance";
import { AppearanceSettings } from "./AppearanceSettings";
import { ModelGroupsSetting } from "./ModelGroupsSetting";
import { BrainDesignPicker } from "./BrainDesignPicker";
import { BRAIN_DRAWINGS, DRAWING_NAMES } from "./brainDrawing";
import { BrainShapePicker } from "./BrainShapePicker";
import { ProviderSettings } from "./ProviderSettings";
import type { Profile } from "./api";
import { Dialog } from "./Dialog";
import type { DialogSizeBounds } from "./DialogResize";
import { GeneralSettings, type ClosedHistory } from "./GeneralSettings";
import { highlightRuns } from "./fuzzy";
import { useT, type MessageKey } from "./i18n";
import { CheckIcon, CloseIcon } from "./icons";
import { LicensesDialog } from "./LicensesDialog";
import { clampFontSize, FONT_SIZE } from "./layout";
import { availableProfiles, type BadgeLook } from "./programPrefs";
import type { ProgramVersions } from "./programs";
import type { UpdateActions } from "./ProgramUpdateOffer";
import { AgentInstructionsGroup, ProgramsAdvanced, StatusLineGroup } from "./ProgramFilesSettings";
import { AvailableList, ProgramsSettings } from "./ProgramsSettings";
import { AttentionSettings } from "./AttentionSettings";
import { RangeField } from "./RangeField";
import { RowLayoutSetting } from "./RowLayoutSettings";
import {
  ActionRow,
  SegmentedField,
  SettingBox,
  SettingRow,
  SettingsFilterProvider,
  SettingsGroup,
  Switch,
  SwitchRow,
  useSettingAnchor,
  WideRow,
  type SettingsFilter,
} from "./SettingsParts";
import { HangarDriveLogo } from "./DriveMark";
import { HangarFamily } from "./HangarFamily";
import type { NotePlace } from "./hangarNote";
import { HangarNoteLogo } from "./NoteMark";
import { DRIVE_PLACES, parseDrivePlace, type DrivePlace } from "./hangarDrive";
import { treeFlowSupported } from "./treeFlow";
import { TreeFlowField } from "./TreeFlowSettings";
import { BRAIN_SPIN, clampBrainSpin, type Settings } from "./settings";
import { SecuritySettings } from "./SecuritySettings";
import { DictationSettings } from "./DictationSettings";
import { SnippetsSettings } from "./SnippetsSettings";
import { SkillSettings } from "./SkillSettings";
import type { SkillTask } from "./skills";
import { SubAgentSettings } from "./SubAgentSettings";
import {
  isSettingId,
  listedSections,
  searchSettings,
  settingChain,
  settingEntry,
  trimmedInSimpleMode,
  type SettingId,
  type SettingsHit,
} from "./settingsCatalog";
import { nextTabIndex, SECTION_NAMES, type SettingsSection } from "./settingsSections";
import {
  canvasMeasure,
  CURSOR_STYLES,
  FONT_SAMPLE,
  fontChoices,
  fontStack,
  installedFonts,
  schemeColors,
  type ColorScheme,
  type CursorStyle,
  type SystemFont,
  type TerminalColors,
} from "./terminalLook";
import {
  PREVIEW_LINES as TERMINAL_PREVIEW_LINES,
  TILE_LINES,
  type PreviewLine,
} from "./terminalPreview";
import { SCHEME_GROUPS, schemesInGroup, type SchemeGroup } from "./terminalSchemes";
import { SESSION_GROUPINGS, type SessionGrouping } from "./sessionGroups";
import type { AnsiColor, Theme } from "./theme";
import {
  PREVIEW_LINES,
  VIEWER_THEMES,
  viewerPalette,
  type ViewerPalette,
  type ViewerTheme,
} from "./viewerThemes";
import type { ProgramUpdateState } from "./useProgramUpdates";
import type { UsageConsent } from "./usageStats";
import type { UpdateState } from "./useUpdater";
import { useScrollToTop } from "./useScrollToTop";
import { hangarUpdateStatus, programUpdateStatus } from "./updateStatus";
import { VersionText } from "./VersionText";

interface Props {
  /** The section to open on; `null`: the one chosen last. */
  initialSection: SettingsSection | null;
  /** A single setting to open on (quick access): its section shows and the setting lights up. */
  initialSetting?: SettingId | null;
  settings: Settings;
  profiles: Profile[];
  versions: ProgramVersions;
  badgeFor: (profileId: string) => BadgeLook;
  fontSize: number;
  /** The appearance shown right now ("System" resolved), for the previews. */
  appearance: Appearance;
  /** Its mode, for the parts that only tell light from dark (file viewer, state colors). */
  theme: Theme;
  update: UpdateState;
  /** Time of Hangar's last successful update check (ms), `null` before the first. */
  updateCheckedAt: number | null;
  /** Version of Hangar, `null` until known. */
  version: string | null;
  programUpdates: ProgramUpdateState;
  /** "Update" on a program row (one click, or a question while the program runs). */
  updateActions: UpdateActions;
  /** Installs a missing program in a visible session of its own. */
  onInstall: (profileId: string) => void;
  onChange: (patch: Partial<Settings>) => void;
  /** Hangar Drive is set up, so the sidebar can show its logo and the choice where is offered. */
  driveReady: boolean;
  /** Hangar Note is installed, so the sidebar can show its logo and the choice where is offered. */
  noteInstalled: boolean;
  /** Deletes all saved scrollback; rejects with a readable error. */
  onClearScrollbacks: () => Promise<void>;
  /** Opens profiles.toml in the default editor (creates it if needed); rejects with an error. */
  onOpenProfileFile: () => Promise<void>;
  /** Opens HANGAR.md in the default editor (creates it if needed); rejects with an error. */
  onOpenHangarMd: () => Promise<void>;
  /** Rereads profiles.toml; rejects with the backend's error (profileFile.ts). */
  onReloadProfiles: () => Promise<void>;
  /** A profile was saved or deleted in the editor: apply the backend's new list. */
  onProfiles: (profiles: Profile[]) => void;
  onFontSize: (size: number) => void;
  onResetLayout: () => void;
  onCheckUpdates: () => void;
  /** The answer about the anonymous usage statistics; `undefined` while it is being read. */
  usageConsent: UsageConsent | undefined;
  onUsageConsent: (enabled: boolean) => void;
  onOpenUsageInfo: () => void;
  /** Keeping the text of closed sessions for the search (ADR 0034). */
  closedHistory: ClosedHistory;
  /** The limits all sessions share; `undefined` until the backend told them. */
  resourceLimits: LimitsView | undefined;
  onResourceLimits: (change: Partial<ResourceLimits>) => void;
  /** Starts an agent session for a skill task (Settings > Skills, ADR 0039). */
  onSkillTask: (task: SkillTask) => void;
  onClose: () => void;
}

/** Proper names, the same in every language. */
const SCHEME_NAMES: Record<ColorScheme, MessageKey> = {
  hangar: "scheme.hangar",
  dusk: "scheme.dusk",
  meridian: "scheme.meridian",
  harbor: "scheme.harbor",
  studio: "scheme.studio",
  anvil: "scheme.anvil",
  sundial: "scheme.sundial",
  velvet: "scheme.velvet",
  ember: "scheme.ember",
  nocturne: "scheme.nocturne",
  fjord: "scheme.fjord",
  ochre: "scheme.ochre",
  neon: "scheme.neon",
  heather: "scheme.heather",
};

const SCHEME_GROUP_NAMES: Record<SchemeGroup, MessageKey> = {
  own: "settings.schemeGroupOwn",
  editor: "settings.schemeGroupEditor",
  classic: "settings.schemeGroupClassic",
};

/** Proper names, the same in every language. */
const VIEWER_THEME_NAMES: Record<ViewerTheme, MessageKey> = {
  meridian: "viewerTheme.meridian",
  harbor: "viewerTheme.harbor",
  studio: "viewerTheme.studio",
  anvil: "viewerTheme.anvil",
  sundial: "viewerTheme.sundial",
  velvet: "viewerTheme.velvet",
  ember: "viewerTheme.ember",
};

const CURSOR_NAMES: Record<CursorStyle, MessageKey> = {
  block: "settings.cursorBlock",
  bar: "settings.cursorBar",
  underline: "settings.cursorUnderline",
};

/** Installed system fonts, measured once per app start (fonts rarely change while Hangar runs). */
let fontCache: readonly SystemFont[] | null = null;

function availableFonts(): readonly SystemFont[] {
  if (fontCache === null) {
    const measure = canvasMeasure();
    fontCache = measure === null ? [] : installedFonts(measure);
  }
  return fontCache;
}

const GROUPING_NAMES: Record<SessionGrouping, MessageKey> = {
  program: "sidebar.groupByProgram",
  project: "sidebar.groupByProject",
};

/** Same breakpoint as in styles.css: below it, the sections sit in a row above the content. */
const NARROW_QUERY = "(max-width: 620px)";

function subscribeNarrow(onChange: () => void): () => void {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}

function isNarrow(): boolean {
  return window.matchMedia(NARROW_QUERY).matches;
}

/** Most recently chosen section while Hangar runs. After a restart it starts at General. */
let lastSection: SettingsSection = "general";

/**
 * The standard size matches `--large-dialog-width` and `--large-dialog-height` in styles.css. The
 * minimum keeps the section list and a field row side by side; a smaller window still wins.
 */
const SIZE_BOUNDS: DialogSizeBounds = {
  storageKey: "hangar.settingsDialogSize",
  standard: { width: 936, height: 672 },
  min: { width: 640, height: 420 },
};

/** How long a setting lights up after a jump to it; the animation in styles.css matches it. */
export const FLASH_MS = 1800;

/** Everything a jump can hand the focus to, in the row it lands on. */
const FOCUSABLE_IN_ROW = "input:not(:disabled), select:not(:disabled), button:not(:disabled)";

/** A jump to a setting; `token` makes a second jump to the same one count again. */
interface Jump {
  id: SettingId;
  token: number;
}

/** The row of `id` in the page, or that of the nearest setting it sits under. */
function findAnchor(root: HTMLElement | null, id: SettingId): HTMLElement | null {
  if (root === null) return null;
  for (const candidate of settingChain(id)) {
    const element = root.querySelector<HTMLElement>(`[data-setting="${candidate}"]`);
    if (element !== null) return element;
  }
  return null;
}

/** Opens every collapsed "Advanced" part around `element`, so a jump can show it. */
function openDetailsAround(element: HTMLElement): void {
  for (
    let details = element.closest("details");
    details !== null;
    details = details.parentElement?.closest("details") ?? null
  ) {
    details.open = true;
  }
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Sections as vertical tabs on the left (WAI-ARIA Tabs, automatic activation), content on the
 * right. Every change takes effect immediately and is saved right away, so there is neither a
 * Save button nor a second Close button: the X in the header closes, as does Escape.
 *
 * Until "Show all settings" is on, the sections show only their essential settings (ADR 0041,
 * settingsCatalog.ts); the search in the header always finds every setting and jumps to it.
 */
export function SettingsDialog(props: Props) {
  const t = useT();
  const id = useId();
  const initialSetting = props.initialSetting ?? null;
  const [section, setSection] = useState<SettingsSection>(
    initialSetting === null
      ? (props.initialSection ?? lastSection)
      : settingEntry(initialSetting).section,
  );
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [jump, setJump] = useState<Jump | null>(
    initialSetting === null ? null : { id: initialSetting, token: 1 },
  );
  const [flash, setFlash] = useState<SettingId | null>(null);
  const tabs = useRef(new Map<SettingsSection, HTMLButtonElement>());
  const panel = useRef<HTMLDivElement>(null);
  const showAllSwitch = useRef<HTMLInputElement>(null);
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);
  const showAll = props.settings.showAllSettings;
  const sections = listedSections(showAll, section);
  const limits = props.resourceLimits;
  const hits = useMemo(() => {
    const absent = new Set<SettingId>();
    if (limits === undefined) absent.add("memoryLimit");
    if (limits?.cpuSupported !== true) absent.add("cpuLimit");
    return searchSettings(query, t, absent);
  }, [query, t, limits]);
  const searching = query.trim() !== "";

  useEffect(() => {
    lastSection = section;
  }, [section]);
  // Every section opens at its top, also when the dialog opens on the last one.
  useScrollToTop(panel, section);

  // A jump: the row (or the one it sits under) scrolls into view, takes the focus and lights up.
  // After the section's own scroll to the top, which runs before paint.
  useEffect(() => {
    if (jump === null) return;
    const element = findAnchor(panel.current, jump.id);
    if (element === null) return;
    openDetailsAround(element);
    element.scrollIntoView({
      block: "center",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
    element.querySelector<HTMLElement>(FOCUSABLE_IN_ROW)?.focus({ preventScroll: true });
    const found = element.dataset.setting;
    setFlash(isSettingId(found) ? found : null);
    const timer = window.setTimeout(() => {
      setFlash(null);
    }, FLASH_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [jump]);

  /** Simple mode trims only the sections that hold essential settings; the others show whole. */
  const filter = useMemo<SettingsFilter>(
    () => ({
      simple: !showAll && trimmedInSimpleMode(section),
      revealed: new Set(jump === null ? [] : settingChain(jump.id)),
      flash,
    }),
    [showAll, section, jump, flash],
  );

  const select = (next: SettingsSection, focus: boolean) => {
    setQuery("");
    setSection(next);
    if (focus) tabs.current.get(next)?.focus();
  };

  const onTabKey = (event: React.KeyboardEvent) => {
    const index = sections.indexOf(section);
    const next = nextTabIndex(event.key, index, sections.length);
    const target = next === null ? undefined : sections[next];
    if (target === undefined) return;
    event.preventDefault();
    select(target, true);
  };

  /** Goes to a hit: its section, and for a setting its row. The search empties. */
  const open = (hit: SettingsHit) => {
    setQuery("");
    setSection(hit.section);
    if (hit.kind === "section") {
      setJump(null);
      requestAnimationFrame(() => tabs.current.get(hit.section)?.focus());
      return;
    }
    setJump((current) => ({ id: hit.id, token: (current?.token ?? 0) + 1 }));
  };

  const shownActive = Math.min(active, Math.max(hits.length - 1, 0));
  const hitId = (index: number) => `${id}-hit-${String(index)}`;

  const onSearchKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // Enter and the arrows belong to the input method while it composes (Japanese, Chinese).
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && query !== "") {
      // The first Escape empties the search; the next one closes the dialog.
      event.stopPropagation();
      setQuery("");
      return;
    }
    if (!searching || hits.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((shownActive + step + hits.length) % hits.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const hit = hits[shownActive];
      if (hit !== undefined) open(hit);
    }
  };

  const turnShowAll = (on: boolean) => {
    props.onChange({ showAllSettings: on });
  };

  return (
    <Dialog
      labelledBy="settings-title"
      className="settings"
      resize={SIZE_BOUNDS}
      onClose={props.onClose}
    >
      <div className="dialog-header settings-header">
        <h2 id="settings-title">{t("settings.title")}</h2>
        <input
          type="search"
          className="text-input settings-search"
          role="combobox"
          aria-label={t("settings.search")}
          aria-expanded={searching && hits.length > 0}
          aria-controls={`${id}-results`}
          aria-autocomplete="list"
          aria-activedescendant={searching && hits.length > 0 ? hitId(shownActive) : undefined}
          placeholder={t("settings.searchPlaceholder")}
          value={query}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={onSearchKey}
        />
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={props.onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {/* Always mounted, so screen readers hear the count as it changes. */}
      <p className="sr-only" role="status">
        {searching ? t("settings.searchCount", { count: hits.length }) : ""}
      </p>

      <div className="settings-body">
        <div className="settings-side">
          <div
            className="settings-tabs"
            role="tablist"
            aria-orientation={narrow ? "horizontal" : "vertical"}
            aria-label={t("settings.sections")}
            onKeyDown={onTabKey}
          >
            {sections.map((tab) => {
              const selected = tab === section;
              return (
                <button
                  key={tab}
                  ref={(element) => {
                    if (element) tabs.current.set(tab, element);
                    else tabs.current.delete(tab);
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${tab}`}
                  className="settings-tab"
                  aria-selected={selected}
                  aria-controls={selected && !searching ? `settings-panel-${tab}` : undefined}
                  tabIndex={selected ? 0 : -1}
                  data-autofocus={selected ? true : undefined}
                  onClick={() => {
                    select(tab, false);
                  }}
                >
                  {t(SECTION_NAMES[tab])}
                </button>
              );
            })}
          </div>
          <label className="settings-show-all">
            <input
              ref={showAllSwitch}
              type="checkbox"
              role="switch"
              className="switch"
              checked={showAll}
              onChange={(event) => {
                turnShowAll(event.currentTarget.checked);
              }}
            />
            <span>{t("settings.showAll")}</span>
          </label>
        </div>

        {searching ? (
          <div ref={panel} className="settings-panel settings-results-panel">
            <h3 className="settings-panel-title">{t("settings.searchResults")}</h3>
            {hits.length === 0 ? (
              <p className="muted">{t("settings.searchNone")}</p>
            ) : (
              <ul
                id={`${id}-results`}
                className="settings-results"
                role="listbox"
                aria-label={t("settings.searchResults")}
              >
                {hits.map((hit, index) => (
                  <SearchHitRow
                    key={hit.kind === "section" ? `section:${hit.section}` : hit.id}
                    id={hitId(index)}
                    hit={hit}
                    selected={index === shownActive}
                    onPoint={() => {
                      if (index !== shownActive) setActive(index);
                    }}
                    onOpen={() => {
                      open(hit);
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div
            ref={panel}
            className={filter.simple ? "settings-panel simple" : "settings-panel"}
            role="tabpanel"
            id={`settings-panel-${section}`}
            aria-labelledby={`settings-tab-${section}`}
            tabIndex={0}
          >
            <h3 className="settings-panel-title">{t(SECTION_NAMES[section])}</h3>
            <SettingsFilterProvider value={filter}>
              <SectionContent section={section} {...props} />
            </SettingsFilterProvider>
            {filter.simple && (
              <p className="setting-footer settings-simple-note">
                <span className="muted">{t("settings.simpleNote")}</span>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    turnShowAll(true);
                    // The link goes away with simple mode; the switch says what changed.
                    requestAnimationFrame(() => showAllSwitch.current?.focus());
                  }}
                >
                  {t("settings.showAll")}
                </button>
              </p>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** One hit of the search: the name with the matched letters, where it lives, its help. */
function SearchHitRow({
  id,
  hit,
  selected,
  onPoint,
  onOpen,
}: {
  id: string;
  hit: SettingsHit;
  selected: boolean;
  onPoint: () => void;
  onOpen: () => void;
}) {
  const t = useT();
  const where =
    hit.kind === "section" ? t("settings.searchSection") : t(SECTION_NAMES[hit.section]);
  return (
    <li
      id={id}
      role="option"
      aria-selected={selected}
      className={selected ? "settings-hit selected" : "settings-hit"}
      onPointerMove={onPoint}
      onMouseDown={(event) => {
        // Keep the focus in the search field.
        event.preventDefault();
      }}
      onClick={onOpen}
    >
      <span className="settings-hit-head">
        <span className="settings-hit-label">
          {highlightRuns(hit.label, hit.positions).map((segment, part) =>
            segment.match ? (
              <mark key={part}>{segment.text}</mark>
            ) : (
              <span key={part}>{segment.text}</span>
            ),
          )}
        </span>
        <span className="settings-hit-where">{where}</span>
      </span>
      {hit.kind === "setting" && hit.help !== "" && (
        <span className="settings-hit-help">{hit.help}</span>
      )}
    </li>
  );
}

function SectionContent(props: Props & { section: SettingsSection }) {
  switch (props.section) {
    case "general":
      return (
        <GeneralSettings
          settings={props.settings}
          onChange={props.onChange}
          onClearScrollbacks={props.onClearScrollbacks}
          usageConsent={props.usageConsent}
          onUsageConsent={props.onUsageConsent}
          onOpenUsageInfo={props.onOpenUsageInfo}
          closedHistory={props.closedHistory}
          resourceLimits={props.resourceLimits}
          onResourceLimits={props.onResourceLimits}
          noteInstalled={props.noteInstalled}
        />
      );
    case "security":
      return (
        <SecuritySettings
          settings={props.settings}
          onChange={props.onChange}
          onProgramsChanged={() => {
            props.onReloadProfiles().catch(() => undefined);
          }}
        />
      );
    case "appearance":
      return <AppearanceSection {...props} />;
    case "attention":
      return <AttentionSettings {...props} />;
    case "programs":
      return <ProgramsSection {...props} />;
    case "providers":
      return <ProviderSettings profiles={props.profiles} />;
    case "skills":
      return (
        <SkillSettings
          profiles={props.profiles}
          badgeFor={props.badgeFor}
          language={props.settings.language}
          onTask={props.onSkillTask}
        />
      );
    case "subAgents":
      return <SubAgentSettings settings={props.settings} onChange={props.onChange} />;
    case "snippets":
      return (
        <SnippetsSettings
          snippets={props.settings.snippets}
          onChange={(snippets) => {
            props.onChange({ snippets });
          }}
        />
      );
    case "dictation":
      return <DictationSettings settings={props.settings} onChange={props.onChange} />;
    case "account":
      return <AccountSettings />;
    case "updates":
      return <UpdatesSection {...props} />;
  }
}

/**
 * Appearance, most used first: the app's look, the terminals, the sidebar and the file viewer.
 * Resetting the layout sits last as a quiet link: it only puts sizes back.
 */
function AppearanceSection(props: Props) {
  const { settings, onChange } = props;
  const t = useT();
  return (
    <>
      <SettingsGroup title={t("settings.groupInterface")}>
        <AppearanceSettings settings={settings} appearance={props.appearance} onChange={onChange} />
        <SwitchRow
          setting="secondBrain"
          label={t("settings.secondBrain")}
          help={t("settings.secondBrainHelp")}
          checked={settings.secondBrain}
          onChange={(secondBrain) => {
            onChange({ secondBrain });
          }}
        />
        {settings.secondBrain && (
          <>
            <SegmentedField
              setting="brainDrawing"
              label={t("settings.brainDrawing")}
              help={t("settings.brainDrawingHelp")}
              value={settings.brainDrawing}
              options={BRAIN_DRAWINGS.map((value) => ({ value, label: t(DRAWING_NAMES[value]) }))}
              onChange={(brainDrawing) => {
                onChange({ brainDrawing });
              }}
            />
            <BrainShapePicker
              value={settings.brainShape}
              design={settings.brainDesign}
              drawing={settings.brainDrawing}
              dark={props.theme === "dark"}
              onChange={(brainShape) => {
                onChange({ brainShape });
              }}
            />
            <BrainDesignPicker
              value={settings.brainDesign}
              dark={props.theme === "dark"}
              onChange={(brainDesign) => {
                onChange({ brainDesign });
              }}
            />
            <SwitchRow
              setting="brainSpin"
              label={t("settings.brainSpin")}
              help={t("settings.brainSpinHelp")}
              checked={settings.brainSpin}
              onChange={(brainSpin) => {
                onChange({ brainSpin });
              }}
            >
              <SettingBox setting="brainSpinSpeed">
                <RangeField
                  id="brain-spin-speed"
                  label={t("brain.spinSpeed")}
                  value={settings.brainSpinSpeed}
                  min={BRAIN_SPIN.min}
                  max={BRAIN_SPIN.max}
                  step={BRAIN_SPIN.step}
                  display={t("settings.percent", { count: settings.brainSpinSpeed })}
                  onChange={(value) => {
                    onChange({ brainSpinSpeed: clampBrainSpin(value) });
                  }}
                />
              </SettingBox>
            </SwitchRow>
          </>
        )}
      </SettingsGroup>
      <TerminalLookGroup {...props} />
      <SettingsGroup title={t("settings.groupSidebar")}>
        <SegmentedField
          setting="sessionGrouping"
          label={t("sidebar.groupBy")}
          help={t("sidebar.groupByHelp")}
          value={settings.sessionGrouping}
          options={SESSION_GROUPINGS.map((grouping) => ({
            value: grouping,
            label: t(GROUPING_NAMES[grouping]),
          }))}
          onChange={(sessionGrouping) => {
            onChange({ sessionGrouping });
          }}
        />
        <TreeFlowField
          value={settings.treeFlow}
          supported={treeFlowSupported()}
          onChange={(treeFlow) => {
            onChange({ treeFlow });
          }}
        />
        <RowLayoutSetting
          value={settings}
          language={settings.language}
          onChange={({ rowLayouts, rowLines }) => {
            onChange({ rowLayouts, rowLines });
          }}
        />
        <ModelGroupsSetting
          value={settings.modelGroups}
          onChange={(modelGroups) => {
            onChange({ modelGroups });
          }}
        />
        <DrivePlaceField
          ready={props.driveReady}
          value={settings.drivePlace}
          onChange={(drivePlace) => {
            onChange({ drivePlace });
          }}
        />
        <NotePlaceField
          installed={props.noteInstalled}
          value={settings.notePlace}
          onChange={(notePlace) => {
            onChange({ notePlace });
          }}
        />
      </SettingsGroup>
      <ViewerThemeGroup {...props} />
      <ResetLayoutLink onReset={props.onResetLayout} />
    </>
  );
}

const DRIVE_PLACE_NAMES: Record<DrivePlace, MessageKey> = {
  sessionCard: "settings.drivePlaceCard",
  besideCard: "settings.drivePlaceBeside",
  leftGutter: "settings.drivePlaceLeft",
  projectHeader: "settings.drivePlaceHeader",
  off: "settings.drivePlaceOff",
};

/**
 * Where the sidebar shows Hangar Drive's logo; a list, as five choices do not fit in a row. Only
 * while Hangar Drive is set up (`ready`): without it no logo shows anywhere.
 */
export function DrivePlaceField({
  ready,
  value,
  onChange,
}: {
  ready: boolean;
  value: DrivePlace;
  onChange: (place: DrivePlace) => void;
}) {
  const t = useT();
  if (!ready) return null;
  return (
    <LogoPlaceField
      setting="drivePlace"
      logo={<HangarDriveLogo size={16} />}
      label={t("settings.drivePlace")}
      help={t("settings.drivePlaceHelp")}
      value={value}
      onChange={onChange}
    />
  );
}

/**
 * Where the sidebar shows Hangar Note's logo for a new note, with the same places as Hangar
 * Drive's. Only while Hangar Note is installed (`installed`): without it no logo shows anywhere.
 */
export function NotePlaceField({
  installed,
  value,
  onChange,
}: {
  installed: boolean;
  value: NotePlace;
  onChange: (place: NotePlace) => void;
}) {
  const t = useT();
  if (!installed) return null;
  return (
    <LogoPlaceField
      setting="notePlace"
      logo={<HangarNoteLogo size={16} />}
      label={t("settings.notePlace")}
      help={t("settings.notePlaceHelp")}
      value={value}
      onChange={onChange}
    />
  );
}

function LogoPlaceField({
  setting,
  logo,
  label,
  help,
  value,
  onChange,
}: {
  setting: SettingId;
  logo: ReactNode;
  label: string;
  help: string;
  value: DrivePlace;
  onChange: (place: DrivePlace) => void;
}) {
  const t = useT();
  return (
    <SettingRow
      setting={setting}
      label={
        <span className="drive-place-label">
          {logo}
          {label}
        </span>
      }
      help={help}
      control={({ labelId, helpId }) => (
        <select
          className="select"
          value={value}
          aria-labelledby={labelId}
          aria-describedby={helpId}
          onChange={(event) => {
            onChange(parseDrivePlace(event.currentTarget.value));
          }}
        >
          {DRIVE_PLACES.map((place) => (
            <option key={place} value={place}>
              {t(DRIVE_PLACE_NAMES[place])}
            </option>
          ))}
        </select>
      )}
    />
  );
}

/** "Reset layout" as a quiet link; what it does, then that it is done, next to it. */
function ResetLayoutLink({ onReset }: { onReset: () => void }) {
  const t = useT();
  const [done, setDone] = useState(false);
  const anchor = useSettingAnchor("resetLayout");
  if (!anchor.shown) return null;
  return (
    <p
      className={anchor.flash ? "setting-footer setting-flash" : "setting-footer"}
      data-setting="resetLayout"
    >
      <button
        type="button"
        className="link-button"
        aria-describedby="reset-layout-help"
        onClick={() => {
          onReset();
          setDone(true);
        }}
      >
        {t("settings.resetLayout")}
      </button>
      <span id="reset-layout-help" className="muted" role="status">
        {done ? t("settings.layoutResetDone") : t("settings.resetLayoutHelp")}
      </span>
    </p>
  );
}

/** Color scheme, font, size and cursor of the terminals, under a small live preview. */
function TerminalLookGroup(props: Props) {
  const { settings, onChange } = props;
  const t = useT();
  const fonts = fontChoices(availableFonts(), settings.terminalFont);
  return (
    <SettingsGroup title={t("settings.terminal")}>
      {/* A direct child of the card, so it can stay in view while the pickers scroll. */}
      <TerminalPreview
        settings={settings}
        appearance={props.appearance}
        fontSize={props.fontSize}
      />
      <WideRow
        setting="terminalScheme"
        label={t("settings.colorScheme")}
        help={t("settings.colorSchemeHelp")}
      >
        {({ labelId, helpId }) => (
          <div
            className="scheme-picker"
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={helpId}
          >
            {SCHEME_GROUPS.map((group) => (
              <div
                key={group}
                className="scheme-group"
                role="group"
                aria-labelledby={`scheme-group-${group}`}
              >
                <span id={`scheme-group-${group}`} className="scheme-group-title">
                  {t(SCHEME_GROUP_NAMES[group])}
                </span>
                <div className="scheme-grid">
                  {schemesInGroup(group).map((scheme) => (
                    <SchemeTile
                      key={scheme}
                      scheme={scheme}
                      name={t(SCHEME_NAMES[scheme])}
                      colors={schemeColors(scheme, props.appearance)}
                      font={fontStack(settings.terminalFont)}
                      checked={settings.terminalScheme === scheme}
                      onSelect={() => {
                        onChange({ terminalScheme: scheme });
                      }}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </WideRow>
      <WideRow setting="terminalFont" label={t("settings.font")} help={t("settings.fontHelp")}>
        {({ labelId, helpId }) => (
          <div
            className="font-picker"
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={helpId}
          >
            {fonts.map((font) => (
              <label key={font} className="font-option" style={{ fontFamily: fontStack(font) }}>
                <input
                  type="radio"
                  name="terminal-font"
                  value={font}
                  checked={settings.terminalFont === font}
                  onChange={() => {
                    onChange({ terminalFont: font });
                  }}
                />
                <span className="font-option-name">
                  {font === "default" ? t("settings.fontDefault") : font}
                </span>
                <span className="font-option-sample" aria-hidden="true">
                  {FONT_SAMPLE}
                </span>
                <span className="font-option-check">
                  <CheckIcon size={14} />
                </span>
              </label>
            ))}
          </div>
        )}
      </WideRow>
      <SettingBox setting="fontSize">
        <div className="setting-line">
          <RangeField
            id="font-size"
            label={t("settings.fontSize")}
            value={props.fontSize}
            min={FONT_SIZE.min}
            max={FONT_SIZE.max}
            display={t("settings.fontSizeValue", { size: props.fontSize })}
            onChange={(value) => {
              props.onFontSize(clampFontSize(value));
            }}
          />
        </div>
      </SettingBox>
      <CursorRow
        cursorStyle={settings.cursorStyle}
        blink={settings.cursorBlink}
        onStyle={(cursorStyle) => {
          onChange({ cursorStyle });
        }}
        onBlink={(cursorBlink) => {
          onChange({ cursorBlink });
        }}
      />
    </SettingsGroup>
  );
}

/** The cursor's form as segments and its blinking as a switch, side by side in one line. */
function CursorRow(props: {
  cursorStyle: CursorStyle;
  blink: boolean;
  onStyle: (style: CursorStyle) => void;
  onBlink: (blink: boolean) => void;
}) {
  const t = useT();
  const blinkId = `${useId()}-blink`;
  return (
    <SettingRow
      setting="cursor"
      label={t("settings.cursor")}
      control={({ labelId }) => (
        <span className="cursor-control">
          <span className="segmented" role="radiogroup" aria-labelledby={labelId}>
            {CURSOR_STYLES.map((style) => (
              <label key={style} className="segment">
                <input
                  type="radio"
                  name="cursor-style"
                  value={style}
                  checked={props.cursorStyle === style}
                  onChange={() => {
                    props.onStyle(style);
                  }}
                />
                <span>{t(CURSOR_NAMES[style])}</span>
              </label>
            ))}
          </span>
          <label className="inline-switch">
            <Switch checked={props.blink} labelledBy={blinkId} onChange={props.onBlink} />
            <span id={blinkId}>{t("settings.cursorBlink")}</span>
          </label>
        </span>
      )}
    />
  );
}

/** Colors of the file viewer window: one tile per theme, each a few lines of code in it. */
function ViewerThemeGroup(props: Props) {
  const { settings, onChange } = props;
  const t = useT();
  return (
    <SettingsGroup title={t("settings.viewer")}>
      <WideRow
        setting="viewerTheme"
        label={t("settings.colorScheme")}
        help={t("settings.viewerHelp")}
      >
        {({ labelId, helpId }) => (
          <div
            className="viewer-theme-picker"
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={helpId}
          >
            {VIEWER_THEMES.map((theme) => {
              const palette = viewerPalette(theme, props.theme);
              return (
                <label
                  key={theme}
                  className="viewer-theme-option"
                  style={{ background: palette.background, color: palette.foreground }}
                >
                  <input
                    type="radio"
                    name="viewer-theme"
                    value={theme}
                    checked={settings.viewerTheme === theme}
                    onChange={() => {
                      onChange({ viewerTheme: theme });
                    }}
                  />
                  <CodeSample palette={palette} font={fontStack(settings.terminalFont)} />
                  <span
                    className="viewer-theme-name"
                    style={{ background: palette.activeLine, color: palette.foreground }}
                  >
                    {t(VIEWER_THEME_NAMES[theme])}
                  </span>
                  <span className="viewer-theme-check">
                    <CheckIcon size={14} />
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </WideRow>
    </SettingsGroup>
  );
}

/** A few highlighted lines with line numbers in a viewer theme; decoration only. */
function CodeSample({ palette, font }: { palette: ViewerPalette; font: string }) {
  return (
    <span className="viewer-theme-code" aria-hidden="true" style={{ fontFamily: font }}>
      {PREVIEW_LINES.map((line, index) => (
        <span key={index} className="viewer-theme-line">
          <span className="viewer-theme-number" style={{ color: palette.gutterForeground }}>
            {index + 1}
          </span>
          {line.map(([kind, text], piece) => (
            <span
              key={piece}
              style={kind === null ? undefined : { color: palette.tokens[kind] }}
              className={kind === "comment" ? "viewer-theme-comment" : undefined}
            >
              {text}
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

/** One radio tile of the scheme picker: a short sample drawn in the scheme, and its name. */
function SchemeTile(props: {
  scheme: ColorScheme;
  name: string;
  colors: TerminalColors;
  font: string;
  checked: boolean;
  onSelect: () => void;
}) {
  const { colors } = props;
  return (
    <label
      className="scheme-option"
      style={{ background: colors.background, color: colors.foreground }}
    >
      <input
        type="radio"
        name="terminal-scheme"
        value={props.scheme}
        checked={props.checked}
        onChange={props.onSelect}
      />
      <span className="scheme-option-sample" aria-hidden="true" style={{ fontFamily: props.font }}>
        <PreviewText lines={TILE_LINES} colors={colors} />
      </span>
      <span className="scheme-option-palette" aria-hidden="true">
        {ACCENT_ROWS[0].map((color) => (
          <span key={color} style={{ background: colors[color] }} />
        ))}
      </span>
      <span
        className="scheme-option-name"
        style={{ background: `color-mix(in srgb, ${colors.foreground} 9%, ${colors.background})` }}
      >
        {props.name}
      </span>
      <span className="scheme-option-check">
        <CheckIcon size={14} />
      </span>
    </label>
  );
}

/** The 16 terminal colors as the usual two rows: normal, then bright. */
const ACCENT_ROWS: readonly [readonly AnsiColor[], readonly AnsiColor[]] = [
  ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"],
  [
    "brightBlack",
    "brightRed",
    "brightGreen",
    "brightYellow",
    "brightBlue",
    "brightMagenta",
    "brightCyan",
    "brightWhite",
  ],
];

/** Sample lines in a scheme's colors; each line a block, so the frame characters line up. */
function PreviewText({
  lines,
  colors,
  cursor,
}: {
  lines: readonly PreviewLine[];
  colors: TerminalColors;
  cursor?: ReactNode;
}) {
  return (
    <>
      {lines.map((line, index) => (
        <span key={index} className="preview-line">
          {line.map(([color, text], piece) => (
            <span key={piece} style={color === null ? undefined : { color: colors[color] }}>
              {text}
            </span>
          ))}
          {index === lines.length - 1 ? cursor : null}
        </span>
      ))}
    </>
  );
}

/**
 * A small terminal in the chosen scheme, font, size and cursor, with the scheme's 16 colors next
 * to it; decoration only. It stays in view while the pickers below it scroll.
 */
function TerminalPreview({
  settings,
  appearance,
  fontSize,
}: {
  settings: Settings;
  appearance: Appearance;
  fontSize: number;
}) {
  const colors = schemeColors(settings.terminalScheme, appearance);
  const cursor = (
    <span
      className={[
        "terminal-preview-cursor",
        settings.cursorStyle,
        settings.cursorBlink ? "blink" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ color: colors.cursor }}
    />
  );
  return (
    <div
      className="terminal-preview"
      aria-hidden="true"
      style={{ background: colors.background, color: colors.foreground }}
    >
      <span
        className="terminal-preview-text"
        style={{
          fontFamily: fontStack(settings.terminalFont),
          fontSize: `${String(Math.min(fontSize, PREVIEW_MAX_FONT_SIZE))}px`,
        }}
      >
        <PreviewText lines={TERMINAL_PREVIEW_LINES} colors={colors} cursor={cursor} />
      </span>
      <span className="terminal-preview-palette">
        {ACCENT_ROWS.map((row) =>
          row.map((color) => <span key={color} style={{ background: colors[color] }} />),
        )}
      </span>
    </div>
  );
}

/** Above this the sample frame no longer fits next to the palette in the dialog. */
const PREVIEW_MAX_FONT_SIZE = 15;

function ProgramsSection(props: Props) {
  return (
    <>
      <ProgramsSettings
        settings={props.settings}
        profiles={props.profiles}
        versions={props.versions}
        programUpdates={props.programUpdates}
        updateActions={props.updateActions}
        badgeFor={props.badgeFor}
        onChange={props.onChange}
        onProfiles={props.onProfiles}
      />
      <AgentInstructionsGroup
        settings={props.settings}
        profiles={props.profiles}
        onChange={props.onChange}
        onOpen={props.onOpenHangarMd}
      />
      <StatusLineGroup settings={props.settings} onChange={props.onChange} />
      <AvailableList
        profiles={availableProfiles(props.profiles)}
        installing={props.updateActions.updating}
        onInstall={props.onInstall}
      />
      <ProgramsAdvanced
        settings={props.settings}
        onChange={props.onChange}
        onOpenProfileFile={props.onOpenProfileFile}
        onReloadProfiles={props.onReloadProfiles}
      />
    </>
  );
}

/**
 * Hangar's own updates and its open-source licenses, then the installed programs' updates (npm,
 * PyPI, GitHub), then Hangar's siblings.
 */
function UpdatesSection(props: Props) {
  const { settings, onChange, update, version, onCheckUpdates } = props;
  const t = useT();
  const [licensesOpen, setLicensesOpen] = useState(false);
  const licensesButton = useRef<HTMLButtonElement>(null);
  return (
    <>
      <SettingsGroup title={t("settings.groupHangar")}>
        <ActionRow
          setting="hangarUpdate"
          label={
            version === null ? undefined : (
              <>
                {/* The placeholder comes last in every language (test in i18n.test.ts). */}
                {t("settings.installedVersion", { version: "" })}
                <VersionText version={version} />
              </>
            )
          }
          status={hangarUpdateStatus(update, props.updateCheckedAt, settings.language, t)}
          error={update.kind === "error"}
          action={t("settings.checkNow")}
          disabled={update.kind === "checking" || update.kind === "installing"}
          onAction={onCheckUpdates}
        />
        <SwitchRow
          setting="autoUpdate"
          label={t("settings.autoUpdate")}
          help={t("settings.autoUpdateHelp")}
          checked={settings.autoUpdate}
          onChange={(checked) => {
            onChange({ autoUpdate: checked });
          }}
        />
        <SettingRow
          setting="licenses"
          label={t("settings.licenses")}
          help={t("settings.licensesHelp")}
          control={({ labelId, helpId }) => (
            <button
              ref={licensesButton}
              type="button"
              className="secondary-button"
              aria-describedby={[labelId, helpId].filter(Boolean).join(" ")}
              onClick={() => {
                setLicensesOpen(true);
              }}
            >
              {t("settings.licensesShow")}
            </button>
          )}
        />
      </SettingsGroup>
      <ProgramUpdatesGroup settings={settings} state={props.programUpdates} onChange={onChange} />
      <HangarFamily />
      {licensesOpen && (
        <LicensesDialog
          onClose={() => {
            setLicensesOpen(false);
            // Back to the button that opened it, so the settings stay usable by keyboard.
            requestAnimationFrame(() => licensesButton.current?.focus());
          }}
        />
      )}
    </>
  );
}

/** Switch for checking the programs for updates; "Check now" and its result while it is on. */
function ProgramUpdatesGroup({
  settings,
  state,
  onChange,
}: {
  settings: Settings;
  state: ProgramUpdateState;
  onChange: (patch: Partial<Settings>) => void;
}) {
  const t = useT();
  return (
    <SettingsGroup title={t("settings.groupPrograms")}>
      <SwitchRow
        setting="checkProgramUpdates"
        label={t("settings.checkProgramUpdates")}
        help={t("settings.checkProgramUpdatesHelp")}
        checked={settings.checkProgramUpdates}
        onChange={(checked) => {
          onChange({ checkProgramUpdates: checked });
        }}
      >
        <ActionRow
          status={programUpdateStatus(state, settings.language, t)}
          error={state.error !== null}
          action={t("settings.checkNow")}
          disabled={state.checking}
          onAction={state.checkNow}
        />
      </SwitchRow>
    </SettingsGroup>
  );
}
