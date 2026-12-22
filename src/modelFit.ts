// The traffic light next to a local model (ADR 0022, model_fit.rs): three dots, a short word and
// a tooltip with the numbers. Always dots plus color plus text, so it reads without seeing
// colors. Pure: the backend estimates, this only words it.

import type { MessageKey, Translate } from "./i18n";
import type { FitLevel, ModelFit } from "./localLlm";

const DOTS: Readonly<Record<FitLevel, string>> = {
  green: "●●●",
  yellow: "●●○",
  red: "●○○",
  unknown: "?",
};

const LABELS: Readonly<Record<FitLevel, MessageKey>> = {
  green: "fit.green",
  yellow: "fit.yellow",
  red: "fit.red",
  unknown: "fit.unknown",
};

const GIB = 1024 ** 3;

/** The dots of a stop: "●●●", "●●○", "●○○", or "?" when nothing is known. */
export function fitDots(level: FitLevel): string {
  return DOTS[level];
}

/** The short word after the dots: "Smooth", "Slow", "Too big", "Size unknown". */
export function fitLabel(level: FitLevel, t: Translate): string {
  return t(LABELS[level]);
}

/**
 * Bytes as "9 GB" or "9.5 GB" in the language's number format ("9,5 GB" in German); binary
 * gigabytes, as graphics cards and the task manager state their memory. `up` rounds a need up and
 * `down` a capacity down, so a rounded figure never claims a fit the exact one does not have.
 */
export function formatGigabytes(value: number, round: "up" | "down", language: string): string {
  const tenths = (value / GIB) * 10;
  const rounded = (round === "up" ? Math.ceil(tenths - 1e-9) : Math.floor(tenths + 1e-9)) / 10;
  const number = new Intl.NumberFormat(language, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  }).format(rounded);
  return `${number} GB`;
}

/** The tooltip: what it means, the numbers behind it, and that it is an estimate. */
export function fitTooltip(fit: ModelFit, t: Translate, language: string): string {
  const { level, need, vram, ram } = fit;
  if (level === "unknown" || need === undefined || vram === undefined || ram === undefined) {
    // Magnitude may call a model too big without its figures.
    return level === "red" ? t("hf.tooBigForPc") : t("fit.tipUnknown");
  }
  // A fit rounds both figures the same way, so "12.1 GB of 12 GB" can never appear; a miss
  // rounds the need up and the memory down, so the two never look equal.
  const params = {
    need: formatGigabytes(need, level === "green" ? "down" : "up", language),
    vram: formatGigabytes(vram, "down", language),
    ram: formatGigabytes(ram, "down", language),
  };
  const unified = fit.unified === true;
  const key: MessageKey =
    level === "green"
      ? unified
        ? "fit.tipGreenUnified"
        : "fit.tipGreen"
      : level === "yellow"
        ? vram === 0
          ? "fit.tipYellowNoGpu"
          : "fit.tipYellow"
        : unified
          ? "fit.tipRedUnified"
          : "fit.tipRed";
  return `${t(key, params)} ${t("fit.estimate")}`;
}
