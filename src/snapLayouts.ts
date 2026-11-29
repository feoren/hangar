// Snap layouts: the arrangements of the panes area, like the snap layouts of Windows 11. Each
// layout is a list of zones (fractions of the panes area); one zone holds one session. Pure
// definitions and geometry, so the picker, the panes and the drop targets share one source.

import type { MessageKey, Translate } from "./i18n";

export const LAYOUT_IDS = ["single", "pair", "triple", "mainStack", "quad", "rows"] as const;
export type LayoutId = (typeof LAYOUT_IDS)[number];

/** Position of a zone as fractions of the panes area (left, top, width, height). */
export interface Zone {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a zone sits, for its name in the UI ("left", "top right"). */
export type ZonePlace =
  | "full"
  | "left"
  | "center"
  | "right"
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight"
  | "top"
  | "bottom";

interface PlacedZone extends Zone {
  place: ZonePlace;
}

/**
 * Splitter positions of a layout as fractions of the panes area, in a fixed order per layout:
 * - pair: the column split;
 * - triple: the two column splits, left to right;
 * - mainStack: the split between the main zone and the stack, then the row split in the stack;
 * - quad: the column split, then the row split (one line each, so the grid stays aligned);
 * - rows: the row split between the top and the bottom pane.
 * paneRatios.ts clamps and stores them; here they only turn into zones.
 */
export type Ratios = readonly number[];

export const DEFAULT_RATIOS: Record<LayoutId, Ratios> = {
  single: [],
  pair: [0.5],
  triple: [1 / 3, 2 / 3],
  mainStack: [0.6, 0.5],
  quad: [0.5, 0.5],
  rows: [0.5],
};

/** Ratios of the right length for this layout; anything else falls back to the default. */
function usable(layout: LayoutId, ratios: Ratios | undefined): Ratios {
  const fallback = DEFAULT_RATIOS[layout];
  if (ratios === undefined || ratios.length !== fallback.length) return fallback;
  return ratios.every((value) => Number.isFinite(value)) ? ratios : fallback;
}

/** Zones in reading order (left to right, top to bottom); the first one is the main zone. */
function placedZones(layout: LayoutId, ratios?: Ratios): readonly PlacedZone[] {
  const [a = 0.5, b = 0.5] = usable(layout, ratios);
  switch (layout) {
    case "single":
      return [{ place: "full", x: 0, y: 0, width: 1, height: 1 }];
    case "pair":
      return [
        { place: "left", x: 0, y: 0, width: a, height: 1 },
        { place: "right", x: a, y: 0, width: 1 - a, height: 1 },
      ];
    case "triple":
      return [
        { place: "left", x: 0, y: 0, width: a, height: 1 },
        { place: "center", x: a, y: 0, width: b - a, height: 1 },
        { place: "right", x: b, y: 0, width: 1 - b, height: 1 },
      ];
    case "mainStack":
      return [
        { place: "left", x: 0, y: 0, width: a, height: 1 },
        { place: "topRight", x: a, y: 0, width: 1 - a, height: b },
        { place: "bottomRight", x: a, y: b, width: 1 - a, height: 1 - b },
      ];
    case "quad":
      return [
        { place: "topLeft", x: 0, y: 0, width: a, height: b },
        { place: "topRight", x: a, y: 0, width: 1 - a, height: b },
        { place: "bottomLeft", x: 0, y: b, width: a, height: 1 - b },
        { place: "bottomRight", x: a, y: b, width: 1 - a, height: 1 - b },
      ];
    case "rows":
      return [
        { place: "top", x: 0, y: 0, width: 1, height: a },
        { place: "bottom", x: 0, y: a, width: 1, height: 1 - a },
      ];
  }
}

export function isLayoutId(value: unknown): value is LayoutId {
  return LAYOUT_IDS.some((id) => id === value);
}

/**
 * Stored value to layout: a layout ID as it is, the split modes of 0.2 ("columns", "grid")
 * migrate to their layout, anything else is `null`.
 */
export function migrateLayoutId(value: unknown): LayoutId | null {
  if (isLayoutId(value)) return value;
  if (value === "columns") return "pair";
  if (value === "grid") return "quad";
  return null;
}

/** Zones of a layout at these splitter positions (default: the layout's preset). */
export function zones(layout: LayoutId, ratios?: Ratios): readonly Zone[] {
  return placedZones(layout, ratios).map(({ x, y, width, height }) => ({ x, y, width, height }));
}

export function zoneCount(layout: LayoutId): number {
  return placedZones(layout).length;
}

/** Zone of a layout; out of range falls back to the whole area. */
export function zoneRect(layout: LayoutId, zone: number, ratios?: Ratios): Zone {
  const found = placedZones(layout, ratios)[zone];
  if (!found) return { x: 0, y: 0, width: 1, height: 1 };
  return { x: found.x, y: found.y, width: found.width, height: found.height };
}

export function zonePlace(layout: LayoutId, zone: number): ZonePlace {
  return placedZones(layout)[zone]?.place ?? "full";
}

/** Zone under a point given as fractions of the panes area; `null` outside of it. */
export function zoneAt(layout: LayoutId, fx: number, fy: number, ratios?: Ratios): number | null {
  if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return null;
  const index = placedZones(layout, ratios).findIndex(
    (zone) =>
      fx >= zone.x && fx <= zone.x + zone.width && fy >= zone.y && fy <= zone.y + zone.height,
  );
  return index < 0 ? null : index;
}

/** Share of a pane's width or height at each edge where a dragged session splits the pane. */
export const SPLIT_EDGE = 0.25;

type PaneEdge = "left" | "right" | "top" | "bottom";

/**
 * Where dropping on one edge of a pane puts the session: the layout one pane larger in which the
 * session takes that side and every visible session keeps its place in reading order
 * (split.ts `placeSession` fills the other zones in that order). `null` for an edge no layout
 * splits that way.
 */
const EDGE_SPLITS: Partial<
  Record<LayoutId, readonly Partial<Record<PaneEdge, { layout: LayoutId; zone: number }>>[]>
> = {
  single: [
    {
      left: { layout: "pair", zone: 0 },
      right: { layout: "pair", zone: 1 },
      top: { layout: "rows", zone: 0 },
      bottom: { layout: "rows", zone: 1 },
    },
  ],
  pair: [
    { left: { layout: "triple", zone: 0 }, right: { layout: "triple", zone: 1 } },
    {
      left: { layout: "triple", zone: 1 },
      right: { layout: "triple", zone: 2 },
      top: { layout: "mainStack", zone: 1 },
      bottom: { layout: "mainStack", zone: 2 },
    },
  ],
};

/**
 * A drag over pane `zone` of `layout` at (`fx`, `fy`), fractions of that pane: near an edge the
 * pane splits and the session takes that side (`{ layout, zone }` of the new arrangement); in the
 * middle, or at an edge that cannot split, `null`, and the session takes the pane as it is.
 */
export function splitAt(
  layout: LayoutId,
  zone: number,
  fx: number,
  fy: number,
): { layout: LayoutId; zone: number } | null {
  const edges = EDGE_SPLITS[layout]?.[zone];
  if (edges === undefined) return null;
  const distance: [PaneEdge, number][] = [
    ["left", fx],
    ["right", 1 - fx],
    ["top", fy],
    ["bottom", 1 - fy],
  ];
  const near = distance
    .filter(([, value]) => value >= 0 && value < SPLIT_EDGE)
    .sort((a, b) => a[1] - b[1]);
  for (const [edge] of near) {
    const split = edges[edge];
    if (split !== undefined) return split;
  }
  return null;
}

/** Smallest layout for this many sessions (after "Send to several"), at most four. */
export function layoutForCount(count: number): LayoutId {
  if (count <= 1) return "single";
  if (count === 2) return "pair";
  if (count === 3) return "triple";
  return "quad";
}

/** One zone of one layout: a target in the layout picker. */
export interface SnapTarget {
  layout: LayoutId;
  zone: number;
}

/** Every zone of every layout in picker order: layouts left to right, zones in reading order. */
export const SNAP_TARGETS: readonly SnapTarget[] = LAYOUT_IDS.flatMap((layout) =>
  placedZones(layout).map((_, zone) => ({ layout, zone })),
);

export function sameTarget(a: SnapTarget | null, b: SnapTarget | null): boolean {
  return a !== null && b !== null && a.layout === b.layout && a.zone === b.zone;
}

/**
 * Keyboard in the picker: Right and Down go to the next zone, Left and Up to the previous one,
 * across layouts and without wrapping; Home and End jump to the ends. Other keys: `null`.
 */
export function stepTarget(index: number, key: string, count = SNAP_TARGETS.length): number | null {
  const last = count - 1;
  const clampIndex = (value: number) => Math.min(Math.max(value, 0), last);
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return clampIndex(index + 1);
    case "ArrowLeft":
    case "ArrowUp":
      return clampIndex(index - 1);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}

/** Index in SNAP_TARGETS, `-1` when unknown. */
export function targetIndex(target: SnapTarget): number {
  return SNAP_TARGETS.findIndex((other) => sameTarget(other, target));
}

export const LAYOUT_NAMES: Record<LayoutId, MessageKey> = {
  single: "layout.single",
  pair: "layout.pair",
  triple: "layout.triple",
  mainStack: "layout.mainStack",
  quad: "layout.quad",
  rows: "layout.rows",
};

const PLACE_NAMES: Record<ZonePlace, MessageKey> = {
  full: "zone.full",
  left: "zone.left",
  center: "zone.center",
  right: "zone.right",
  topLeft: "zone.topLeft",
  topRight: "zone.topRight",
  bottomLeft: "zone.bottomLeft",
  bottomRight: "zone.bottomRight",
  top: "zone.top",
  bottom: "zone.bottom",
};

export function placeName(t: Translate, layout: LayoutId, zone: number): string {
  return t(PLACE_NAMES[zonePlace(layout, zone)]);
}

/** Name of a zone for screen readers and tooltips: "Two side by side, right". */
export function zoneLabel(t: Translate, layout: LayoutId, zone: number): string {
  return t("snap.zoneLabel", {
    layout: t(LAYOUT_NAMES[layout]),
    zone: placeName(t, layout, zone),
  });
}
