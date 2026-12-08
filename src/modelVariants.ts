// What "Add model" (AddModelDialog.tsx) says about a repo before and after it is opened: the
// quality a quantization keeps in plain words, the variants counted per traffic light, the
// recommended one, and the installations that belong to the repo. Pure, so every rule is tested
// without the dialog.

import type { MessageKey, Translate } from "./i18n";
import type { FitLevel, InstallServer } from "./localLlm";
import type { HfVariant, InstallView } from "./modelHub";

/** How much of the model a quantization keeps, in four steps a layperson can compare. */
export type QuantQuality = "best" | "veryGood" | "good" | "small";

/** Formats that name their bits in letters rather than in a leading digit. */
const NAMED_BITS: Readonly<Record<string, number>> = {
  F32: 32,
  FP32: 32,
  F16: 16,
  FP16: 16,
  BF16: 16,
  FP8: 8,
  MXFP4: 4,
  NVFP4: 4,
};

/**
 * The nominal bits per weight a quantization's name states: `Q4_K_M` 4, `IQ3_XXS` 3, `TQ1_0` 1,
 * `BF16` 16, `MXFP4` 4. Unsloth's `UD-` prefix and the case do not matter. `null` for a name
 * that states none. Nominal, not exact: `Q4_K_M` stores about 4.8 bits, but the step it belongs
 * to is what the quality word needs.
 */
export function quantBits(quant: string): number | null {
  const name = quant.toUpperCase().replace(/^UD-/, "");
  const named = NAMED_BITS[name];
  if (named !== undefined) return named;
  const match = /^(?:I|T)?Q(\d{1,2})(?:_|$)/.exec(name);
  if (match?.[1] === undefined) return null;
  const bits = Number(match[1]);
  return bits >= 1 && bits <= 16 ? bits : null;
}

/**
 * The quality step of a quantization: 8 bits and more keep practically everything, 5 and 6 bits
 * very nearly, 4 bits is the common default, below that the model gets visibly weaker. The steps
 * follow the usual guidance (Q8 near lossless, Q4_K_M the default); they are judgment, not a
 * measurement of a particular model. `null` when the name states no bits.
 */
export function quantQuality(quant: string): QuantQuality | null {
  const bits = quantBits(quant);
  if (bits === null) return null;
  if (bits >= 8) return "best";
  if (bits >= 5) return "veryGood";
  if (bits === 4) return "good";
  return "small";
}

const QUALITY_KEYS: Readonly<Record<QuantQuality, MessageKey>> = {
  best: "hf.quality.best",
  veryGood: "hf.quality.veryGood",
  good: "hf.quality.good",
  small: "hf.quality.small",
};

/** The quality word for a quantization ("good"), or "" when its name states no bits. */
export function qualityLabel(quant: string, t: Translate): string {
  const quality = quantQuality(quant);
  return quality === null ? "" : t(QUALITY_KEYS[quality]);
}

/** A repo's variants at a glance: how many per light, and the one to take. */
export interface VariantSummary {
  counts: Readonly<Record<FitLevel, number>>;
  total: number;
  /** The backend's pick (never one too big); `null` when none fits well enough. */
  recommended: HfVariant | null;
}

export function summarizeVariants(variants: readonly HfVariant[]): VariantSummary {
  const counts: Record<FitLevel, number> = { green: 0, yellow: 0, unknown: 0, red: 0 };
  for (const variant of variants) counts[variant.fit.level] += 1;
  return {
    counts,
    total: variants.length,
    recommended: variants.find((variant) => variant.recommended) ?? null,
  };
}

/** The order the summary names the lights in: what fits first. */
export const SUMMARY_LEVELS: readonly FitLevel[] = ["green", "yellow", "unknown", "red"];

/** "unsloth/Qwen3-8B-GGUF" as its maker and its name. */
export function repoParts(id: string): { owner: string; name: string } {
  const slash = id.indexOf("/");
  return slash < 0
    ? { owner: "", name: id }
    : { owner: id.slice(0, slash), name: id.slice(slash + 1) };
}

/**
 * The installations of one repo in one program, the newest per variant, newest first: what the
 * repo's card shows, opened or not.
 */
export function repoInstalls(
  views: readonly InstallView[],
  server: InstallServer,
  repo: string,
): InstallView[] {
  const newest = new Map<string, InstallView>();
  for (const view of views) {
    if (view.server !== server || view.repo !== repo) continue;
    const known = newest.get(view.quant);
    if (known === undefined || view.job > known.job) newest.set(view.quant, view);
  }
  return [...newest.values()].sort((a, b) => b.job - a.job);
}
