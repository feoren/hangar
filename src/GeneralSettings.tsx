import { useRef, useState, type ReactNode } from "react";

import { errorText } from "./api";
import { budgetFromInput, EARLY_PERCENTS, parseEarlyPercent } from "./costs";
import { isLanguage, LANGUAGE_NAMES, LANGUAGES, useT, type MessageKey } from "./i18n";
import { LimitRows } from "./LimitRows";
import { NOTES_OPEN_IN, type NotesOpenIn } from "./notesMode";
import { powerKnown } from "./power";
import { RangeField } from "./RangeField";
import type { LimitsView, ResourceLimits } from "./resourceLimits";
import { clampScrollbackLines, SCROLLBACK_LINES, type Settings } from "./settings";
import type { SettingId } from "./settingsCatalog";
import {
  ActionRow,
  InlineConfirm,
  SegmentedField,
  SettingBox,
  SettingRow,
  SettingsGroup,
  Switch,
  SwitchRow,
} from "./SettingsParts";
import { formatShortcut, SHORTCUT_LABELS } from "./shortcuts";
import type { UsageConsent } from "./usageStats";
import { usePowerState } from "./usePower";

interface Props {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  /** Deletes all saved scrollback; rejects with a readable error. */
  onClearScrollbacks: () => Promise<void>;
  /** The answer about the anonymous usage statistics; `undefined` while it is being read. */
  usageConsent: UsageConsent | undefined;
  /** On or off; off deletes what was counted. */
  onUsageConsent: (enabled: boolean) => void;
  /** "What is sent": the public list of every field, in the browser. */
  onOpenUsageInfo: () => void;
  closedHistory: ClosedHistory;
  /** The limits all sessions share; `undefined` until the backend told them. */
  resourceLimits: LimitsView | undefined;
  onResourceLimits: (change: Partial<ResourceLimits>) => void;
  /** Whether Hangar Note is installed: only then the notes settings show (ADR 0037). */
  noteInstalled: boolean;
}

/** Keeping the text of closed sessions for the search (ADR 0034), kept by the backend. */
export interface ClosedHistory {
  /** `undefined` while it is being read. */
  enabled: boolean | undefined;
  /** Off deletes every kept history. */
  onEnabled: (enabled: boolean) => void;
  /** Deletes every kept history; rejects with a readable error. */
  onClear: () => Promise<void>;
}

/**
 * Settings section "General": the language, what happens when the window closes, what the
 * sessions cost in resources and money, and whether Hangar sends its anonymous usage statistics.
 */
export function GeneralSettings({
  settings,
  onChange,
  onClearScrollbacks,
  usageConsent,
  onUsageConsent,
  onOpenUsageInfo,
  closedHistory,
  resourceLimits,
  onResourceLimits,
  noteInstalled,
}: Props) {
  const t = useT();
  const power = usePowerState();
  return (
    <>
      <SettingsGroup>
        <SettingRow
          setting="language"
          label={t("settings.language")}
          help={t("settings.languageHelp")}
          control={({ labelId, helpId }) => (
            // A list instead of buttons: there are many languages.
            <select
              id="settings-language"
              className="select"
              value={settings.language}
              aria-labelledby={labelId}
              aria-describedby={helpId}
              onChange={(event) => {
                const language = event.currentTarget.value;
                if (isLanguage(language)) onChange({ language });
              }}
            >
              {LANGUAGES.map((language) => (
                <option key={language} value={language} lang={language}>
                  {LANGUAGE_NAMES[language]}
                </option>
              ))}
            </select>
          )}
        />
        <SwitchRow
          setting="calmMode"
          label={t("settings.calmMode")}
          help={t("settings.calmModeHelp", { keys: formatShortcut(SHORTCUT_LABELS.toggleCalm, t) })}
          checked={settings.calmMode}
          onChange={(calmMode) => {
            onChange({ calmMode });
          }}
        />
      </SettingsGroup>

      <SettingsGroup title={t("settings.groupOnClose")}>
        <SwitchRow
          setting="keepInTray"
          label={t("settings.keepInTray")}
          help={t("settings.keepInTrayHelp")}
          checked={settings.keepInTray}
          onChange={(keepInTray) => {
            onChange({ keepInTray });
          }}
        />
        <SwitchRow
          setting="restoreSessions"
          label={t("settings.restoreSessions")}
          help={t("settings.restoreSessionsHelp")}
          checked={settings.restoreSessions}
          onChange={(restoreSessions) => {
            onChange({ restoreSessions });
          }}
        >
          <SettingBox setting="scrollbackLines">
            <div className="setting-line">
              <RangeField
                id="scrollback-lines"
                label={t("settings.scrollbackLines")}
                value={settings.scrollbackLines}
                min={SCROLLBACK_LINES.min}
                max={SCROLLBACK_LINES.max}
                step={SCROLLBACK_LINES.step}
                display={t("settings.lines", {
                  count: settings.scrollbackLines.toLocaleString(settings.language),
                })}
                onChange={(value) => {
                  onChange({ scrollbackLines: clampScrollbackLines(value) });
                }}
              />
            </div>
          </SettingBox>
          <ClearScrollbacks onClear={onClearScrollbacks} texts={RESTORE_TEXTS} />
        </SwitchRow>
      </SettingsGroup>

      <SettingsGroup title={t("settings.groupPerformance")}>
        <SwitchRow
          setting="showResources"
          label={t("settings.showResources")}
          help={t("settings.showResourcesHelp")}
          checked={settings.showResources}
          onChange={(showResources) => {
            onChange({ showResources });
          }}
        />
        {resourceLimits !== undefined && (
          <LimitRows
            view={resourceLimits}
            language={settings.language}
            onChange={onResourceLimits}
          />
        )}
        {/* Only where the backend can tell battery from AC (only offer what works). */}
        {powerKnown(power) && (
          <SwitchRow
            setting="powerSaving"
            label={t("settings.powerSaving")}
            help={t("settings.powerSavingHelp")}
            checked={settings.powerSaving}
            onChange={(powerSaving) => {
              onChange({ powerSaving });
            }}
          />
        )}
        <BudgetRow
          setting="dailyBudget"
          id="daily-budget"
          label={t("costs.budget")}
          help={t("costs.budgetHelp")}
          placeholder={t("costs.budgetNone")}
          value={settings.dailyBudget}
          onChange={(dailyBudget) => {
            onChange({ dailyBudget });
          }}
        >
          {/* Only with a budget: without one there is nothing to warn early about. */}
          <EarlyWarningRow
            value={settings.budgetEarlyPercent}
            onChange={(budgetEarlyPercent) => {
              onChange({ budgetEarlyPercent });
            }}
          />
        </BudgetRow>
        <BudgetRow
          setting="sessionCostLimit"
          id="session-cost-limit"
          label={t("costs.sessionLimit")}
          help={t("costs.sessionLimitHelp")}
          placeholder={t("costs.sessionLimitNone")}
          value={settings.sessionCostLimit}
          onChange={(sessionCostLimit) => {
            onChange({ sessionCostLimit });
          }}
        />
        <SwitchRow
          setting="morningReview"
          label={t("morning.setting")}
          help={t("morning.settingHelp")}
          checked={settings.morningReview}
          onChange={(morningReview) => {
            onChange({ morningReview });
          }}
        />
      </SettingsGroup>

      {noteInstalled && (
        <NotesSettings
          openIn={settings.notesOpenIn}
          hidden={settings.notesPanelHidden}
          onChange={onChange}
        />
      )}

      <SettingsGroup title={t("settings.groupPrivacy")}>
        {/* Not a clickable line: the help holds the link to the field list. */}
        <SettingRow
          setting="usageStats"
          label={t("usage.setting")}
          help={
            <>
              {t("usage.settingHelp")}{" "}
              <button type="button" className="link-button account-link" onClick={onOpenUsageInfo}>
                {t("usage.whatIsSent")}
              </button>
            </>
          }
          control={({ labelId, helpId }) => (
            <Switch
              checked={usageConsent === true}
              disabled={usageConsent === undefined}
              labelledBy={labelId}
              describedBy={helpId}
              onChange={onUsageConsent}
            />
          )}
        />
        <SwitchRow
          setting="keepClosed"
          label={t("settings.keepClosed")}
          help={t("settings.keepClosedHelp")}
          checked={closedHistory.enabled === true}
          disabled={closedHistory.enabled === undefined}
          onChange={closedHistory.onEnabled}
        >
          <ClearScrollbacks onClear={closedHistory.onClear} texts={CLOSED_TEXTS} />
        </SwitchRow>
      </SettingsGroup>
    </>
  );
}

const OPEN_IN_NAMES: Record<NotesOpenIn, MessageKey> = {
  hangarNote: "settings.notesOpenInHangarNote",
  hangar: "settings.notesOpenInHangar",
};

/**
 * Where a click on a note opens it, and whether the notes panel shows at all, while Hangar Note
 * is installed (ADR 0037). "Open notes in" hides while the panel is hidden; its value is kept.
 */
function NotesSettings({
  openIn,
  hidden,
  onChange,
}: {
  openIn: NotesOpenIn;
  hidden: boolean;
  onChange: (patch: Partial<Settings>) => void;
}) {
  const t = useT();
  return (
    <SettingsGroup title={t("settings.notesGroup")}>
      {!hidden && (
        <SegmentedField
          setting="notesOpenIn"
          label={t("settings.notesOpenIn")}
          help={t("settings.notesOpenInHelp")}
          value={openIn}
          options={NOTES_OPEN_IN.map((value) => ({ value, label: t(OPEN_IN_NAMES[value]) }))}
          onChange={(notesOpenIn) => {
            onChange({ notesOpenIn });
          }}
        />
      )}
      <SwitchRow
        setting="notesHide"
        label={t("settings.notesHide")}
        help={t("settings.notesHideHelp", {
          shortcut: formatShortcut(SHORTCUT_LABELS.quickNote, t),
        })}
        checked={hidden}
        onChange={(notesPanelHidden) => {
          onChange({ notesPanelHidden });
        }}
      />
    </SettingsGroup>
  );
}

/** The texts of one "Delete histories …" button, and its entry in the catalog. */
interface ClearTexts {
  setting: SettingId;
  action: MessageKey;
  help: MessageKey;
  confirm: MessageKey;
  done: MessageKey;
}

/** The scrollback that restores open sessions. */
const RESTORE_TEXTS: ClearTexts = {
  setting: "clearScrollbacks",
  action: "settings.clearScrollbacks",
  help: "settings.clearScrollbacksHelp",
  confirm: "settings.clearConfirm",
  done: "settings.clearScrollbacksDone",
};

/** The kept text of closed sessions (ADR 0034). */
const CLOSED_TEXTS: ClearTexts = {
  setting: "clearClosed",
  action: "settings.clearClosed",
  help: "settings.clearClosedHelp",
  confirm: "settings.clearClosedConfirm",
  done: "settings.clearClosedDone",
};

/** "Delete histories …" with the question in its place and the result next to the button. */
function ClearScrollbacks({ onClear, texts }: { onClear: () => Promise<void>; texts: ClearTexts }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  // The button is back in the page only after the question closed: focus it on the next frame.
  const backToButton = () => {
    requestAnimationFrame(() => {
      button.current?.focus();
    });
  };

  if (confirming) {
    return (
      <div className="setting">
        <InlineConfirm
          text={t(texts.confirm)}
          confirm={t("settings.clearYes")}
          onConfirm={() => {
            setConfirming(false);
            onClear()
              .then(() => {
                setStatus({ ok: true, text: t(texts.done) });
              })
              .catch((error: unknown) => {
                setStatus({ ok: false, text: errorText(error) });
              })
              .finally(backToButton);
          }}
          onCancel={() => {
            setConfirming(false);
            backToButton();
          }}
        />
      </div>
    );
  }
  return (
    <ActionRow
      setting={texts.setting}
      status={status ? status.text : t(texts.help)}
      error={status !== null && !status.ok}
      action={t(texts.action)}
      buttonRef={button}
      onAction={() => {
        setStatus(null);
        setConfirming(true);
      }}
    />
  );
}

/**
 * A dollar amount (the daily budget, a session's cost limit): taken when the field loses focus
 * or Enter is pressed; an empty field means none, an invalid entry goes back to the saved value.
 * `children` (the early warning) show only while an amount is set.
 */
function BudgetRow({
  setting,
  id,
  label,
  help,
  placeholder,
  value,
  onChange,
  children,
}: {
  setting: "dailyBudget" | "sessionCostLimit";
  id: string;
  label: string;
  help: string;
  placeholder: string;
  value: number | null;
  onChange: (value: number | null) => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const commit = () => {
    const parsed = budgetFromInput(text);
    if (parsed === null && text.trim() !== "") {
      setText(value === null ? "" : String(value));
      return;
    }
    setText(parsed === null ? "" : String(parsed));
    if (parsed !== value) onChange(parsed);
  };
  return (
    <SettingRow
      setting={setting}
      label={label}
      help={help}
      expanded={value !== null}
      control={({ labelId, helpId }) => (
        <input
          id={id}
          type="text"
          inputMode="decimal"
          className="text-input budget-input"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={text}
          aria-labelledby={labelId}
          aria-describedby={helpId}
          onChange={(event) => {
            setText(event.currentTarget.value);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
        />
      )}
    >
      {children}
    </SettingRow>
  );
}

/**
 * The early budget warning: off, or a share of the budget. A stored share that is not one of the
 * choices (the backend takes any from 1 to 99) is listed as well, so it never reads as off.
 */
function EarlyWarningRow({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const t = useT();
  const choices: readonly number[] =
    value === null || EARLY_PERCENTS.some((choice) => choice === value)
      ? EARLY_PERCENTS
      : [...EARLY_PERCENTS, value].sort((a, b) => a - b);
  return (
    <SettingRow
      setting="budgetEarly"
      label={t("costs.earlyWarning")}
      help={t("costs.earlyHelp")}
      control={({ labelId, helpId }) => (
        <select
          id="budget-early"
          className="select budget-select"
          value={value === null ? "off" : String(value)}
          aria-labelledby={labelId}
          aria-describedby={helpId}
          onChange={(event) => {
            onChange(parseEarlyPercent(Number(event.currentTarget.value)));
          }}
        >
          <option value="off">{t("costs.earlyOff")}</option>
          {choices.map((choice) => (
            <option key={choice} value={String(choice)}>
              {t("settings.percent", { count: choice })}
            </option>
          ))}
        </select>
      )}
    />
  );
}
