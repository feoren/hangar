// How much of the computer all sessions together may use (ADR 0053; Rust: resource_limits.rs).
// CPU is a hard cap where the platform has one, memory only a warning, since a hard limit would
// abort builds halfway. The backend keeps both, never localStorage. Pure, so it is tested.

/** `null`: no limit. */
export interface ResourceLimits {
  /** Percent of the whole machine for all sessions together. */
  cpuPercent: number | null;
  /** Memory of all sessions together from which Hangar warns, in MiB. */
  memoryMb: number | null;
}

export interface LimitsView {
  limits: ResourceLimits;
  /** Whether this computer can cap the CPU; otherwise that limit is not offered. */
  cpuSupported: boolean;
  /** Physical memory in bytes; `null` where unknown. */
  memoryTotal: number | null;
}

/** The sessions' memory against the limit, in bytes (event `session-memory-changed`). */
export interface MemoryState {
  over: boolean;
  used: number;
  limit: number;
}

/** The steps offered, in percent of the machine. */
export const LIMIT_STEPS = [75, 50, 25] as const;
/** Bounds of an own value (backend `CPU_PERCENT`, `MEMORY_MB`). */
export const CPU_LIMIT = { min: 10, max: 99 } as const;
export const MEMORY_LIMIT_MB = { min: 512, max: 16 * 1024 * 1024 } as const;

const MB = 1024 * 1024;

function field(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function wholeWithin(value: unknown, bounds: { min: number; max: number }): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= bounds.min &&
    value <= bounds.max
    ? value
    : null;
}

function byteCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** The backend's answer; `null` for anything malformed. */
export function parseLimitsView(value: unknown): LimitsView | null {
  if (typeof value !== "object" || value === null) return null;
  const limits = field(value, "limits");
  const cpuSupported = field(value, "cpuSupported");
  if (typeof limits !== "object" || limits === null || typeof cpuSupported !== "boolean") {
    return null;
  }
  return {
    limits: {
      cpuPercent: wholeWithin(field(limits, "cpuPercent"), CPU_LIMIT),
      memoryMb: wholeWithin(field(limits, "memoryMb"), MEMORY_LIMIT_MB),
    },
    cpuSupported,
    memoryTotal: byteCount(field(value, "memoryTotal")),
  };
}

export function parseMemoryState(value: unknown): MemoryState | null {
  if (typeof value !== "object" || value === null) return null;
  const over = field(value, "over");
  const used = byteCount(field(value, "used"));
  const limit = byteCount(field(value, "limit"));
  return typeof over === "boolean" && used !== null && limit !== null
    ? { over, used, limit }
    : null;
}

/** One step of the memory limit: its share and what that is on this computer. */
export interface MemoryStep {
  percent: number;
  mb: number;
}

/** The memory steps for this computer; none where its memory is unknown. */
export function memorySteps(memoryTotal: number | null): MemoryStep[] {
  if (memoryTotal === null) return [];
  return LIMIT_STEPS.map((percent) => ({
    percent,
    mb: Math.round((memoryTotal * percent) / 100 / MB),
  })).filter(({ mb }) => wholeWithin(mb, MEMORY_LIMIT_MB) !== null);
}

/** "40", "40 %" as whole percent; `null` for anything out of bounds. */
export function cpuFromInput(input: string): number | null {
  // Turkish writes the sign in front.
  const text = input.trim().replace(/^%\s*|\s*%$/, "");
  return /^\d{1,3}$/.test(text) ? wholeWithin(Number(text), CPU_LIMIT) : null;
}

/**
 * "12", "12.5", "12,5 GB" as MiB; `null` for anything out of bounds. Only gigabytes, as "GB" or
 * as the language writes them: "512 MB" must not become 512 GB.
 */
export function memoryFromInput(input: string, language: string): number | null {
  const match = /^(\d{1,5}(?:[.,]\d*)?)\s*(\p{L}*)$/u.exec(input.trim());
  if (match === null) return null;
  const [, amount = "", unit = ""] = match;
  const units = ["", "gb", gigabyteUnit(language).toLowerCase()];
  if (!units.includes(unit.toLowerCase())) return null;
  return wholeWithin(Math.round(Number(amount.replace(",", ".")) * 1024), MEMORY_LIMIT_MB);
}

/** MiB as the own-value field shows it, in GB with at most one decimal, as the language writes it. */
export function memoryInputText(mb: number, language: string): string {
  return new Intl.NumberFormat(language, {
    maximumFractionDigits: 1,
    useGrouping: false,
  }).format(mb / 1024);
}

/** "GB" as the language writes it. */
export function gigabyteUnit(language: string): string {
  const parts = new Intl.NumberFormat(language, {
    style: "unit",
    unit: "gigabyte",
    unitDisplay: "short",
  }).formatToParts(1);
  return parts.find((part) => part.type === "unit")?.value ?? "GB";
}

/** An amount as the own-value field takes it, with its unit: "0.5 GB". */
export function memoryBoundText(mb: number, language: string): string {
  return `${memoryInputText(mb, language)} ${gigabyteUnit(language)}`;
}
