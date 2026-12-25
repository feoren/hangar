import { useId, useState, type ReactNode } from "react";

import { useT } from "./i18n";
import {
  CPU_LIMIT,
  cpuFromInput,
  gigabyteUnit,
  LIMIT_STEPS,
  MEMORY_LIMIT_MB,
  memoryBoundText,
  memoryFromInput,
  memoryInputText,
  memorySteps,
  type LimitsView,
  type ResourceLimits,
} from "./resourceLimits";
import { formatCpu, formatMemory } from "./resources";
import { SettingRow } from "./SettingsParts";

/** What the own-value field starts with when nothing was chosen before; for the memory half of
 * the computer's, or this where that is unknown. */
const FIRST_CPU = 60;
const FIRST_MEMORY_MB = 8 * 1024;

const MB = 1024 * 1024;

/**
 * The limits all sessions share: the CPU cap, only where this computer has one, and the memory
 * from which Hangar warns. Each offers steps and an own value.
 */
export function LimitRows({
  view,
  language,
  onChange,
}: {
  view: LimitsView;
  language: string;
  /** Only the limit that changed, so it never carries an old value of the other one. */
  onChange: (change: Partial<ResourceLimits>) => void;
}) {
  const t = useT();
  const { limits, memoryTotal } = view;
  const steps = memorySteps(memoryTotal);
  return (
    <>
      {view.cpuSupported && (
        <LimitRow
          setting="cpuLimit"
          label={t("limits.cpu")}
          help={t("limits.cpuHelp")}
          none={t("limits.unlimited")}
          value={limits.cpuPercent}
          steps={LIMIT_STEPS.map((percent) => ({
            value: percent,
            label: formatCpu(percent, language),
          }))}
          first={FIRST_CPU}
          unit="%"
          range={{
            min: formatCpu(CPU_LIMIT.min, language),
            max: formatCpu(CPU_LIMIT.max, language),
          }}
          format={String}
          parse={cpuFromInput}
          onChange={(cpuPercent) => {
            onChange({ cpuPercent });
          }}
        />
      )}
      <LimitRow
        setting="memoryLimit"
        label={t("limits.memory")}
        help={t("limits.memoryHelp")}
        none={t("limits.noWarning")}
        value={limits.memoryMb}
        steps={steps.map(({ percent, mb }) => ({
          value: mb,
          label: `${formatCpu(percent, language)} (${formatMemory(mb * MB, language)})`,
        }))}
        first={steps.find(({ percent }) => percent === 50)?.mb ?? FIRST_MEMORY_MB}
        unit={gigabyteUnit(language)}
        range={{
          min: memoryBoundText(MEMORY_LIMIT_MB.min, language),
          max: memoryBoundText(MEMORY_LIMIT_MB.max, language),
        }}
        format={(mb) => memoryInputText(mb, language)}
        parse={(text) => memoryFromInput(text, language)}
        onChange={(memoryMb) => {
          onChange({ memoryMb });
        }}
      />
    </>
  );
}

function LimitRow({
  setting,
  label,
  help,
  none,
  value,
  steps,
  first,
  unit,
  range,
  format,
  parse,
  onChange,
}: {
  setting: "cpuLimit" | "memoryLimit";
  label: string;
  help: string;
  /** The choice for no limit. */
  none: string;
  value: number | null;
  steps: readonly { value: number; label: string }[];
  first: number;
  unit: string;
  /** The bounds of an own value, as text. */
  range: { min: string; max: string };
  format: (value: number) => string;
  /** The field's text as a value; `null` for an invalid entry. */
  parse: (text: string) => number | null;
  onChange: (value: number | null) => void;
}) {
  const t = useT();
  /** "Own value" chosen while the value is still one of the steps. */
  const [own, setOwn] = useState(false);
  const isStep = steps.some((step) => step.value === value);
  const showOwn = value !== null && (own || !isStep);
  return (
    <SettingRow
      setting={setting}
      label={label}
      help={help}
      control={({ labelId, helpId }): ReactNode => (
        <span className="limit-control">
          {showOwn && (
            <OwnValue
              value={value}
              unit={unit}
              format={format}
              parse={parse}
              label={`${label}: ${t("limits.own")}`}
              hint={t("limits.range", range)}
              helpId={helpId}
              onChange={onChange}
            />
          )}
          <select
            className="select limit-select"
            value={value === null ? "none" : showOwn ? "own" : String(value)}
            aria-labelledby={labelId}
            aria-describedby={helpId}
            onChange={(event) => {
              const choice = event.currentTarget.value;
              setOwn(choice === "own");
              if (choice === "none") onChange(null);
              else if (choice !== "own") onChange(Number(choice));
              else if (value === null) onChange(first);
            }}
          >
            <option value="none">{none}</option>
            {steps.map((step) => (
              <option key={step.value} value={String(step.value)}>
                {step.label}
              </option>
            ))}
            <option value="own">{t("limits.own")}</option>
          </select>
        </span>
      )}
    />
  );
}

/**
 * Taken on Enter or when the field loses focus. An invalid entry stays with the allowed range
 * below it. The field shows the limit in force again as soon as an entry was handed on, so a
 * refused one never stays.
 */
function OwnValue({
  value,
  unit,
  format,
  parse,
  label,
  hint,
  helpId,
  onChange,
}: {
  value: number;
  unit: string;
  format: (value: number) => string;
  parse: (text: string) => number | null;
  label: string;
  hint: string;
  helpId: string | undefined;
  onChange: (value: number) => void;
}) {
  const hintId = useId();
  /** What is being typed; `null` while the field shows the value. */
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const commit = () => {
    if (draft === null) return;
    // Unchanged text is no entry: the shown value may be rounded.
    const parsed = draft === format(value) ? value : parse(draft);
    setInvalid(parsed === null);
    if (parsed === null) return;
    setDraft(null);
    if (parsed !== value) onChange(parsed);
  };
  return (
    <span className="limit-own">
      <input
        type="text"
        inputMode="decimal"
        className="text-input"
        autoComplete="off"
        spellCheck={false}
        value={draft ?? format(value)}
        aria-label={`${label} (${unit})`}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? hintId : helpId}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
      />
      <span aria-hidden="true">{unit}</span>
      {invalid && (
        <span id={hintId} className="limit-hint" role="alert">
          {hint}
        </span>
      )}
    </span>
  );
}
