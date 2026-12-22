// Where a local model lies: in the graphics card's memory (VRAM), in main memory (RAM) and on the
// drive (SSD). A loaded model's figures come from its server; before that the backend estimates
// them (model_fit.rs). Pure: which segments there are, their rounded figures and the words;
// MemorySplitBar.tsx draws them. VRAM, RAM and SSD are names, the same in every language.

import type { Translate } from "./i18n";
import type { LocalServerId } from "./api";
import { SERVER_NAMES, type LoadedMemory, type MemorySplit, type ModelFit } from "./localLlm";
import { fitLabel, fitTooltip, formatGigabytes } from "./modelFit";

/** `unified`: graphics and programs share one memory (Apple Silicon), so there is no VRAM. */
export type MemoryKind = "vram" | "ram" | "disk" | "unified";

export interface MemorySegment {
  kind: MemoryKind;
  bytes: number;
}

/** A local model as far as this module looks at it. */
export interface PlacedModel {
  fit?: ModelFit;
  memory?: LoadedMemory;
  loaded?: boolean;
}

/**
 * Servers of which the split is never known: Unsloth names no size, Strata may read from the
 * drive without saying how much.
 */
const SILENT: readonly LocalServerId[] = ["unsloth", "strata"];

/** What is known about where a model lies. */
export interface MemoryView {
  segments: readonly MemorySegment[];
  /** Reported by the server for a loaded model; `false`: an estimate. */
  measured: boolean;
  /** As the traffic light rounds the need, so the two never contradict each other. */
  round: "up" | "down";
}

const GIB = 1024 ** 3;

/** The parts of a split that hold something, fastest memory first. */
export function memorySegments(split: MemorySplit, unified: boolean): MemorySegment[] {
  const parts: MemorySegment[] = unified
    ? [
        { kind: "unified", bytes: split.vram + split.ram },
        { kind: "disk", bytes: split.disk },
      ]
    : [
        { kind: "vram", bytes: split.vram },
        { kind: "ram", bytes: split.ram },
        { kind: "disk", bytes: split.disk },
      ];
  return parts.filter((part) => part.bytes > 0);
}

/**
 * What to show for a model: the server's own figures while it is loaded, else the estimate,
 * `null` when neither is known.
 */
export function memoryView(model: PlacedModel): MemoryView | null {
  const { fit, memory } = model;
  const split = memory ?? fit?.split;
  if (split === undefined) return null;
  const segments = memorySegments(split, fit?.unified === true);
  if (segments.length === 0) return null;
  return {
    segments,
    measured: memory !== undefined,
    round: fit?.level === "green" ? "down" : "up",
  };
}

/**
 * The segments in steps of `1 / steps` GB whose sum is exactly the rounded total: the figures add
 * up, and a segment that holds something never reads "0 GB".
 */
export function allotSteps(view: MemoryView, steps: number): number[] {
  const exact = view.segments.map((segment) => (segment.bytes / GIB) * steps);
  const sum = exact.reduce((total, value) => total + value, 0);
  const total = Math.max(
    view.segments.length,
    view.round === "up" ? Math.ceil(sum - 1e-9) : Math.floor(sum + 1e-9),
  );
  const parts = exact.map((value) => Math.max(1, Math.floor(value + 1e-9)));
  let rest = total - parts.reduce((all, value) => all + value, 0);
  // The largest remainders get what is left; a segment lifted to one step takes it from the largest.
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - (parts[index] ?? 0) }))
    .sort((a, b) => b.remainder - a.remainder);
  for (let turn = 0; rest > 0; turn = (turn + 1) % byRemainder.length) {
    const index = byRemainder[turn]?.index ?? 0;
    parts[index] = (parts[index] ?? 0) + 1;
    rest -= 1;
  }
  while (rest < 0) {
    const index = parts.indexOf(Math.max(...parts));
    parts[index] = (parts[index] ?? 0) - 1;
    rest += 1;
  }
  return parts;
}

/** Tenths of a gigabyte in words: "9.2 GB". */
function gigabytes(tenths: number, language: string): string {
  const number = new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(tenths / 10);
  return `${number} GB`;
}

/** "VRAM", "RAM", "SSD", or the word for a memory shared with the graphics. */
export function memoryName(kind: MemoryKind, t: Translate): string {
  switch (kind) {
    case "vram":
      return "VRAM";
    case "ram":
      return "RAM";
    case "disk":
      return "SSD";
    case "unified":
      return t("split.unified");
  }
}

/**
 * "11 GB VRAM · 9 GB RAM"; an estimate says so: "about 11 GB VRAM · 9 GB RAM". A figure and its
 * memory stay on one line (no-break spaces); a narrow menu breaks between the parts.
 */
export function memoryText(view: MemoryView, t: Translate, language: string): string {
  const steps = allotSteps(view, 10);
  const split = view.segments
    .map((segment, index) =>
      `${gigabytes(steps[index] ?? 0, language)} ${memoryName(segment.kind, t)}`.replace(
        / /g,
        "\u00a0",
      ),
    )
    .join(" · ");
  return view.measured ? split : t("split.about", { split });
}

/**
 * The bar's figures with their shares, one line each, and where they come from. Rounded exactly
 * as beside the bar: two roundings of one figure would look like two figures.
 */
function memoryLines(
  view: MemoryView,
  loaded: boolean,
  server: string,
  t: Translate,
  language: string,
): string {
  const steps = allotSteps(view, 10);
  const total = steps.reduce((all, value) => all + value, 0);
  const bytes = view.segments.reduce((all, segment) => all + segment.bytes, 0);
  const percent = new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 0 });
  const lines = view.segments.map((segment, index) => {
    const figure = `${memoryName(segment.kind, t)}: ${gigabytes(steps[index] ?? 0, language)}`;
    return view.segments.length === 1
      ? figure
      : `${figure} (${percent.format(segment.bytes / bytes)})`;
  });
  return [
    view.measured
      ? t("split.measured", { server })
      : loaded
        ? t("split.expectedLoaded", { server })
        : t("split.expected"),
    ...lines,
    ...(view.segments.length === 1 ? [] : [t("split.total", { size: gigabytes(total, language) })]),
    ...(view.measured ? [] : [t("split.estimate")]),
  ].join("\n");
}

/**
 * The whole tooltip of a local model: the light's sentence, then where the model lies. The
 * sentence knows only graphics card and main memory, so it gives way once the drive is involved.
 * A server that never tells the split is named, so the missing bar is not a riddle.
 */
export function modelTooltip(
  model: PlacedModel,
  server: LocalServerId,
  id: string,
  t: Translate,
  language: string,
): string {
  const fit = model.fit ?? { level: "unknown" };
  const view = memoryView(model);
  const name = SERVER_NAMES[server];
  if (view === null && fit.level === "unknown" && runsInCloud(server, id)) return t("split.cloud");
  // Magnitude keeps reserves of its own: too big there may still be less than both memories.
  const light =
    server === "magnitude" && fit.level === "red"
      ? fit.need === undefined
        ? t("fit.tipRedMagnitudePlain")
        : t("fit.tipRedMagnitude", { need: formatGigabytes(fit.need, "up", language) })
      : fitTooltip(fit, t, language);
  if (view === null) {
    return SILENT.includes(server) && fit.level !== "red"
      ? `${light}\n${t("split.notReported", { server: name })}`
      : light;
  }
  const head = view.segments.some((segment) => segment.kind === "disk")
    ? fitLabel(fit.level, t)
    : light;
  const lines = memoryLines(view, model.loaded === true, name, t, language);
  return fit.level === "unknown" ? lines : `${head}\n${lines}`;
}

/** Ollama's models that run on its own servers end in "cloud" ("gpt-oss:120b-cloud"). */
const OLLAMA_CLOUD = /[:-]cloud$/i;

export function runsInCloud(server: LocalServerId, id: string): boolean {
  return server === "ollama" && OLLAMA_CLOUD.test(id);
}

/**
 * Whether to say that a model is too big for this computer: the light judges this one, so a model
 * that is loaded, or whose server has an address of its own, proves nothing of the kind.
 */
export function tooBigHere(model: PlacedModel, custom: boolean): boolean {
  return model.fit?.level === "red" && model.loaded !== true && !custom;
}

/**
 * What stands in the bar's place when there is nothing to draw: a short reason, never a guess.
 * `custom`: Settings name another address for the server ([`LocalServer.custom`]).
 */
export function memoryNote(
  model: PlacedModel,
  server: LocalServerId,
  id: string,
  custom: boolean,
  t: Translate,
): string {
  if (tooBigHere(model, custom)) return t("hf.tooBigForPc");
  if (runsInCloud(server, id)) return t("split.cloud");
  return SILENT.includes(server)
    ? t("split.silent", { server: SERVER_NAMES[server] })
    : t("split.unknown");
}
