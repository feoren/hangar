// Adding a model from Hugging Face to Ollama, LM Studio or Magnitude (wiki page
// `model-install`): the answers of the backend (`hf_hub.rs`, `model_install.rs`,
// `magnitude_cli.rs`) checked and worded. Pure: the dialog
// (AddModelDialog.tsx) renders, the backend searches and asks the program to download.

import type { MessageKey, Translate } from "./i18n";
import { formatGigabytes } from "./modelFit";
import { parseFit, UNKNOWN_FIT, type InstallServer, type ModelFit } from "./localLlm";

/** Event with an install view (`model_install.rs`). */
export const MODEL_INSTALL_PROGRESS = "model-install-progress";

function field(value: object, name: string): unknown {
  return Reflect.get(value, name);
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function text(value: unknown, max = 160): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : Array.from(trimmed).slice(0, max).join("");
}

// ---------------------------------------------------------------------------------------------
// Errors

const ERROR_CODES = [
  "offline",
  "rateLimited",
  "notFound",
  "tooLarge",
  "badAnswer",
  "invalid",
  "gated",
  "remote",
  "serverGone",
  "tooOld",
  "diskFull",
  "denied",
  "keyRefused",
  "busy",
  "failed",
  "cancelled",
  "stalled",
  "notOwned",
  "notReady",
  "wrongWindow",
] as const;

export type HubErrorCode = (typeof ERROR_CODES)[number];

export interface HubError {
  code: HubErrorCode;
  /** The program's own words, for `failed` only. */
  message?: string;
}

function isErrorCode(value: unknown): value is HubErrorCode {
  return ERROR_CODES.some((code) => code === value);
}

/**
 * What a rejected command carries: the backend's `{ code }`. Anything else (no backend, a string)
 * reads as no connection or a plain failure, never as a crash.
 */
export function parseHubError(value: unknown): HubError {
  if (isObject(value)) {
    const code = field(value, "code");
    if (isErrorCode(code)) {
      const message = text(field(value, "message"), 200);
      return message === undefined ? { code } : { code, message };
    }
  }
  return { code: "failed" };
}

const ERROR_TEXTS: Readonly<Record<HubErrorCode, MessageKey>> = {
  offline: "hf.error.offline",
  rateLimited: "hf.error.rateLimited",
  notFound: "hf.error.notFound",
  tooLarge: "hf.error.badAnswer",
  badAnswer: "hf.error.badAnswer",
  invalid: "hf.error.badAnswer",
  gated: "hf.error.gated",
  remote: "hf.error.remote",
  serverGone: "hf.error.serverGone",
  tooOld: "hf.error.tooOld",
  diskFull: "hf.error.diskFull",
  denied: "hf.error.denied",
  keyRefused: "hf.error.keyRefused",
  busy: "hf.error.busy",
  failed: "hf.error.failed",
  cancelled: "hf.cancelled",
  stalled: "hf.error.stalled",
  notOwned: "hf.error.notOwned",
  notReady: "hf.error.notReady",
  wrongWindow: "hf.error.badAnswer",
};

/** A friendly sentence for an error; the program's own words only when nothing better is known. */
export function hubErrorText(error: HubError, server: string, t: Translate): string {
  if (error.code === "failed" && error.message !== undefined) {
    return t("hf.error.failedWith", { server, message: error.message });
  }
  // Magnitude answers for itself; an answer Hangar cannot read is not Hugging Face's.
  if (server === "Magnitude" && error.code === "badAnswer") return t("hf.error.failed");
  return t(ERROR_TEXTS[error.code], { server });
}

// ---------------------------------------------------------------------------------------------
// The search

export interface HfRepo {
  id: string;
  downloads: number;
  gated: boolean;
  license?: string;
}

export interface HfPage {
  items: HfRepo[];
  next?: string;
}

/** As the backend validates a repo id (`hf_hub.rs` `valid_repo`). */
const REPO_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

export function validRepo(value: unknown): value is string {
  return typeof value === "string" && REPO_ID.test(value) && !value.includes("..");
}

const CURSOR = /^[A-Za-z0-9+/_=-]{1,1024}$/;

export function parseHfPage(value: unknown): HfPage | null {
  if (!isObject(value)) return null;
  const list = field(value, "items");
  if (!Array.isArray(list)) return null;
  const entries: readonly unknown[] = list;
  const items: HfRepo[] = [];
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    const id = field(entry, "id");
    if (!validRepo(id)) continue;
    const license = text(field(entry, "license"), 64);
    items.push({
      id,
      downloads: count(field(entry, "downloads")),
      // Anything but a plain false counts as gated: a repo not known to be open is not offered.
      gated: field(entry, "gated") !== false,
      ...(license === undefined ? {} : { license }),
    });
  }
  const next = field(value, "next");
  return typeof next === "string" && CURSOR.test(next) ? { items, next } : { items };
}

export interface HfVariant {
  quant: string;
  size: number;
  files: number;
  fit: ModelFit;
  recommended: boolean;
}

export interface HfVariants {
  repo: string;
  gated: boolean;
  license?: string;
  variants: HfVariant[];
  /** Variants left out because the program cannot load files in several parts. */
  multiFile: number;
}

const QUANT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
/** Magnitude names a version in its own words ("Q4_0 · QAD"). */
const MAGNITUDE_VERSION = /^[A-Za-z0-9][^\p{Cc}]{0,63}$/u;

/** A variant's name as the backend accepts it for `server`. */
function variantName(value: unknown, server: InstallServer | undefined): value is string {
  const pattern = server === "magnitude" ? MAGNITUDE_VERSION : QUANT;
  return typeof value === "string" && pattern.test(value);
}

export function parseHfVariants(value: unknown, server?: InstallServer): HfVariants | null {
  if (!isObject(value)) return null;
  const repo = field(value, "repo");
  const list = field(value, "variants");
  if (!validRepo(repo) || !Array.isArray(list)) return null;
  const entries: readonly unknown[] = list;
  const variants: HfVariant[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    const quant = field(entry, "quant");
    const size = count(field(entry, "size"));
    if (!variantName(quant, server) || size === 0 || seen.has(quant)) continue;
    seen.add(quant);
    const fit = field(entry, "fit");
    variants.push({
      quant,
      size,
      files: Math.max(1, count(field(entry, "files"))),
      fit: fit === undefined ? UNKNOWN_FIT : parseFit(fit),
      recommended: field(entry, "recommended") === true,
    });
  }
  const license = text(field(value, "license"), 64);
  return {
    repo,
    gated: field(value, "gated") !== false,
    ...(license === undefined ? {} : { license }),
    variants,
    multiFile: count(field(value, "multiFile")),
  };
}

/**
 * The variants to list. Those too big for this computer are held back behind one line ("3
 * variants are too big for this PC") and shown on request; when every variant is too big they
 * are all listed, since the list would be empty otherwise.
 */
export function splitVariants(variants: readonly HfVariant[]): {
  shown: HfVariant[];
  tooBig: HfVariant[];
  allTooBig: boolean;
} {
  const fitting = variants.filter((variant) => variant.fit.level !== "red");
  if (fitting.length === 0 && variants.length > 0) {
    return { shown: [...variants], tooBig: [], allTooBig: true };
  }
  return {
    shown: fitting,
    tooBig: variants.filter((variant) => variant.fit.level === "red"),
    allTooBig: false,
  };
}

// ---------------------------------------------------------------------------------------------
// The installation

export type InstallPhase = "starting" | "downloading" | "finishing" | "done" | "failed";

export interface InstallView {
  job: number;
  server: InstallServer;
  repo: string;
  quant: string;
  phase: InstallPhase;
  done: number;
  total: number;
  bytesPerSecond?: number;
  etaSeconds?: number;
  /** Done without a download: the program had the model already. */
  already: boolean;
  error?: HubError;
  /** How often a "Cancel" did not take. */
  cancelRefused?: number;
}

const PHASES: readonly InstallPhase[] = ["starting", "downloading", "finishing", "done", "failed"];

export function parseInstallView(value: unknown): InstallView | null {
  if (!isObject(value)) return null;
  const server = field(value, "server");
  const repo = field(value, "repo");
  const quant = field(value, "quant");
  const phase = PHASES.find((name) => name === field(value, "phase"));
  const job = field(value, "job");
  if (
    (server !== "ollama" && server !== "lmstudio" && server !== "magnitude") ||
    !validRepo(repo) ||
    !variantName(quant, server) ||
    phase === undefined ||
    typeof job !== "number" ||
    !Number.isSafeInteger(job)
  ) {
    return null;
  }
  const eta = field(value, "etaSeconds");
  const refused = field(value, "cancelRefused");
  const speed = field(value, "bytesPerSecond");
  const error = field(value, "error");
  return {
    job,
    server,
    repo,
    quant,
    phase,
    ...(typeof refused === "number" && refused > 0 ? { cancelRefused: refused } : {}),
    done: count(field(value, "done")),
    total: count(field(value, "total")),
    ...(typeof eta === "number" && Number.isFinite(eta) && eta >= 0
      ? { etaSeconds: Math.round(eta) }
      : {}),
    ...(typeof speed === "number" && Number.isFinite(speed) && speed > 0
      ? { bytesPerSecond: Math.round(speed) }
      : {}),
    already: field(value, "already") === true,
    ...(phase === "failed" ? { error: parseHubError(error) } : {}),
  };
}

export function parseInstallViews(value: unknown): InstallView[] {
  if (!Array.isArray(value)) return [];
  const entries: readonly unknown[] = value;
  return entries.flatMap((entry) => parseInstallView(entry) ?? []);
}

/** Whole percent of the download, `null` while the total is unknown. */
export function percentDone(view: Pick<InstallView, "done" | "total">): number | null {
  if (view.total <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((view.done / view.total) * 100)));
}

export function isActive(view: InstallView): boolean {
  return view.phase !== "done" && view.phase !== "failed";
}

/** The installation of a variant, the newest one when there were several. */
export function installFor(
  views: readonly InstallView[],
  server: InstallServer,
  repo: string,
  quant: string,
): InstallView | undefined {
  return views
    .filter((view) => view.server === server && view.repo === repo && view.quant === quant)
    .sort((a, b) => b.job - a.job)[0];
}

// ---------------------------------------------------------------------------------------------
// Words and numbers

/** "12.3M", "1,2 Mio." in the language's compact form. */
export function formatDownloads(value: number, language: string): string {
  return new Intl.NumberFormat(language, { notation: "compact", maximumFractionDigits: 1 }).format(
    value,
  );
}

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** A file size: "430 MB" below one gigabyte, else "4.3 GB"; rounded up, so it never reads smaller. */
export function formatSize(bytes: number, language: string): string {
  if (bytes < GIB) {
    const number = new Intl.NumberFormat(language, { maximumFractionDigits: 0 }).format(
      Math.max(1, Math.ceil(bytes / MIB)),
    );
    return `${number} MB`;
  }
  return formatGigabytes(bytes, "up", language);
}

/** "40 s", "3 min", "1 h 5 min". */
export function formatRemaining(seconds: number, t: Translate): string {
  if (seconds < 60) return t("hf.unitSeconds", { n: Math.max(1, Math.round(seconds)) });
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return t("hf.unitMinutes", { n: minutes });
  return t("hf.unitHours", { h: Math.floor(minutes / 60), m: minutes % 60 });
}

/** The line under the progress bar: "42 % of 4.3 GB · 3 min left". */
export function progressText(view: InstallView, t: Translate, language: string): string {
  switch (view.phase) {
    case "starting":
      return t("hf.starting");
    case "finishing":
      return view.server === "magnitude" ? t("hf.finishingMagnitude") : t("hf.finishing");
    case "downloading": {
      const percent = percentDone(view);
      const size = formatSize(view.total, language);
      const base =
        percent === null ? t("hf.downloadingUnknown") : t("hf.downloading", { percent, size });
      return view.etaSeconds === undefined
        ? base
        : `${base} · ${t("hf.remaining", { time: formatRemaining(view.etaSeconds, t) })}`;
    }
    default:
      return "";
  }
}
