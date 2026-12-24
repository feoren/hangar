// Context meter of a session row: how full the agent's context window is, and how fast the agent
// writes (backend: src-tauri/src/context_usage.rs). Checks the backend's snapshot and formats it.
// Pure, so it is tested without React; numbers only, nothing here is persisted.

import type { Translate } from "./i18n";
import { validModelId } from "./localLlm";
import { formatTokens } from "./subAgents";

/** Context use of one session (Rust: `SessionContext`). */
export interface SessionContext {
  /** Tokens in the context after the newest response. */
  used: number;
  /** Size of the model's context window. */
  window: number;
  /** The model that wrote the newest response, as the transcript names it; absent when unknown. */
  model?: string;
}

/** Output tokens per second of a session (Rust: `Rate`). */
export interface OutputRate {
  value: number;
  /**
   * A response ended in the last 30 s; otherwise `value` is the rate of the last such window,
   * kept so the row never loses its number between turns.
   */
  live: boolean;
}

/** From this share on the meter warns: the agent will soon compact or run out of room. */
export const HIGH_SHARE = 0.8;

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Checks a `context-usage-changed` payload or the answer of `context_usage`: session id to its
 * use. Broken entries (and a window of zero) are dropped, as is a session whose `used` is `null`:
 * its conversation was compacted and no response told the new size yet. Anything else yields `null`.
 */
export function parseContextSnapshot(value: unknown): Map<number, SessionContext> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const list: unknown = Reflect.get(value, "sessions");
  if (!Array.isArray(list)) return null;
  const sessions = new Map<number, SessionContext>();
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const id = count(Reflect.get(item, "sessionId"));
    const used = count(Reflect.get(item, "used"));
    const window = count(Reflect.get(item, "window"));
    if (id === null || used === null || window === null || window === 0) continue;
    const model: unknown = Reflect.get(item, "model");
    // An odd model costs only the model, not the meter.
    sessions.set(id, validModelId(model) ? { used, window, model } : { used, window });
  }
  return sessions;
}

/**
 * The model of each session's newest response in the same payload, also while its context use is
 * not known (after a compaction); anything else yields `null`.
 */
export function parseSessionModels(value: unknown): Map<number, string> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const list: unknown = Reflect.get(value, "sessions");
  if (!Array.isArray(list)) return null;
  const models = new Map<number, string>();
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const id = count(Reflect.get(item, "sessionId"));
    const model: unknown = Reflect.get(item, "model");
    if (id !== null && validModelId(model)) models.set(id, model);
  }
  return models;
}

/** Share of the window in use, 0 to 1 (a context beyond its window counts as full). */
export function contextShare(context: SessionContext): number {
  return context.window > 0 ? Math.min(1, context.used / context.window) : 0;
}

/** "12 %", "12%", "%12": the language's percent format, whole numbers. */
export function formatShare(share: number, language: string): string {
  return new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 0 }).format(
    share,
  );
}

/** "123k", "96.3k", "1M": compact token counts, without a trailing ".0". */
export function compactTokens(tokens: number): string {
  return formatTokens(tokens).replace(/\.0(?=[kM]$)/, "");
}

/** Tooltip and accessible name: the share, the compact numbers and the exact ones. */
export function contextHint(context: SessionContext, language: string, t: Translate): string {
  const exact = new Intl.NumberFormat(language);
  return [
    t("context.hint", {
      percent: formatShare(contextShare(context), language),
      used: compactTokens(context.used),
      window: compactTokens(context.window),
    }),
    t("context.exact", {
      used: exact.format(context.used),
      window: exact.format(context.window),
    }),
  ].join("\n");
}

/**
 * The output rates of a `context-usage-changed` payload or the answer of `context_usage`:
 * session id to its rate (Rust: `SessionContext.output_rate`). A session without a rate (no
 * response measured yet, or no Claude Code transcript) and a broken rate are missing; anything
 * else yields `null`.
 */
export function parseOutputRates(value: unknown): Map<number, OutputRate> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const list: unknown = Reflect.get(value, "sessions");
  if (!Array.isArray(list)) return null;
  const rates = new Map<number, OutputRate>();
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const id = count(Reflect.get(item, "sessionId"));
    const rate: unknown = Reflect.get(item, "outputRate");
    if (id === null || typeof rate !== "object" || rate === null) continue;
    const value = count(Reflect.get(rate, "value"));
    const live: unknown = Reflect.get(rate, "live");
    if (value === null || value === 0 || typeof live !== "boolean") continue;
    rates.set(id, { value, live });
  }
  return rates;
}

/** "84", "1,250", "1.250": output tokens per second as a whole number in the UI language. */
export function formatOutputRate(rate: number, language: string): string {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 0 }).format(rate);
}

/** The rate in words: "is writing 84 tokens per second" live, else "Last response: 84 …". */
export function outputRateHint(rate: OutputRate, language: string, t: Translate): string {
  const value = formatOutputRate(rate.value, language);
  return rate.live ? t("speed.hint", { value }) : t("speed.last", { value });
}
