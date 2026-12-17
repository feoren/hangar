import { useT } from "./i18n";
import { LeafIcon } from "./icons";
import {
  barPending,
  formatShare,
  gaugeAmount,
  gaugeAmountLabel,
  GAUGES,
  gaugeWarns,
  SPARK_HEIGHT,
  SPARK_WIDTH,
  sparkPaths,
  type Gauge,
  type History,
} from "./systemUsage";
import { usePowerSavingReason } from "./usePower";
import { useSystemUsage } from "./useSystemUsage";

const NAME_KEYS = { cpu: "system.cpu", memory: "system.memory", gpu: "system.gpu" } as const;

/**
 * One row above New session: CPU, RAM and GPU of the whole machine, each a sparkline of the last
 * minute and the current share; RAM and GPU add the amount in use where the bar is wide enough,
 * and always in the tooltip. A value the platform cannot give hides its gauge; with none at
 * all (setting off, first reading pending) the row is gone, unless it carries the power saving
 * mark alone.
 */
export function SystemBar({ language }: { language: string }) {
  const t = useT();
  const { usage, history, tick } = useSystemUsage();
  const saving = usePowerSavingReason();
  // The very first reading knows memory only (CPU and GPU are rates and need a second one):
  // waiting for it keeps the bar from showing RAM alone and then jumping to three gauges.
  const shown = barPending(usage, tick) ? [] : GAUGES.filter((gauge) => usage[gauge] !== null);
  if (shown.length === 0 && saving === null) return null;
  return (
    <div className="system-bar" role="group" aria-label={t("system.usage")}>
      {shown.map((gauge) => (
        <SystemGauge
          key={gauge}
          gauge={gauge}
          value={usage[gauge] ?? 0}
          amount={gaugeAmount(gauge, usage, language)}
          amountLabel={gaugeAmountLabel(gauge, usage, language, t)}
          history={history[gauge]}
          tick={tick}
          name={t(NAME_KEYS[gauge])}
          language={language}
        />
      ))}
      <PowerIndicator reason={saving} />
    </div>
  );
}

/**
 * A quiet leaf at the bar's end while Hangar saves energy, on battery or because the window is
 * drawn without a graphics processor; nothing otherwise.
 */
export function PowerIndicator({ reason }: { reason: "battery" | "software" | null }) {
  const t = useT();
  if (reason === null) return null;
  return (
    <span
      className="power-indicator"
      role="img"
      aria-label={t("power.active")}
      title={t(reason === "software" ? "power.softwareHint" : "power.activeHint")}
    >
      <LeafIcon size={12} />
    </span>
  );
}

function SystemGauge({
  gauge,
  value,
  amount,
  amountLabel,
  history,
  tick,
  name,
  language,
}: {
  gauge: Gauge;
  value: number;
  /** "19.8 GB", shown after the share where the bar is wide enough (CSS container query). */
  amount: string | null;
  /** "19.8 GB of 31.9 GB", for the tooltip and screen readers. */
  amountLabel: string | null;
  history: History;
  tick: number;
  name: string;
  language: string;
}) {
  const t = useT();
  const text = formatShare(value, language);
  const paths = sparkPaths(history);
  const label = t("system.gauge", { name, value: text });
  const full = amountLabel === null ? label : `${label} · ${amountLabel}`;
  return (
    <span
      className={gaugeWarns(value) ? `gauge gauge-${gauge} warn` : `gauge gauge-${gauge}`}
      title={amountLabel === null ? undefined : full}
    >
      <span className="gauge-name" aria-hidden="true">
        {name}
      </span>
      <span className="gauge-graph" aria-hidden="true">
        {/* Animated: slides one reading to the left over the poll interval. */}
        <svg
          className="gauge-spark"
          viewBox={`0 0 ${String(SPARK_WIDTH)} ${String(SPARK_HEIGHT)}`}
          preserveAspectRatio="none"
        >
          {paths !== null && (
            // A new key per reading restarts the scroll animation.
            <g key={tick} className="gauge-scroll">
              <path className="gauge-area" d={paths.area} />
              <path className="gauge-line" d={paths.line} />
            </g>
          )}
        </svg>
        {/* Reduced motion: the current share as a still bar instead. */}
        <span className="gauge-bar">
          <span className="gauge-fill" style={{ width: `${String(value)}%` }} />
        </span>
      </span>
      <span className="gauge-value" aria-hidden="true">
        {text}
        {amount !== null && <span className="gauge-amount">{amount}</span>}
      </span>
      <span className="sr-only">{full}</span>
    </span>
  );
}
