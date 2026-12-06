// Session marker: an optional color and a short emoji per session, so sessions can be told apart
// at a glance (sidebar, rail, pane header). Saved in the workspace; the backend validates again
// (`#rrggbb`, emoji 1 to 16 bytes UTF-8 without control characters, never an empty string).

import type { MessageKey } from "./i18n";
import { MARKER_ICON_IDS } from "./markerIcons";

export interface Marker {
  /** `#rrggbb`, lowercase. */
  color: string | null;
  emoji: string | null;
  /** The id of a line icon (markerIcons.tsx); an unknown id is not kept. Missing: none. */
  icon?: string | null | undefined;
}

export const NO_MARKER: Marker = { color: null, emoji: null };

/**
 * Fixed palette: medium tones that stay visible on the dark and the light sidebar. A stored color
 * outside the palette (hand-edited workspace) is shown as it is.
 */
export const MARKER_COLORS = [
  { id: "red", color: "#e5534b" },
  { id: "orange", color: "#e0823d" },
  { id: "yellow", color: "#c9a227" },
  { id: "green", color: "#46a758" },
  { id: "teal", color: "#2fa6a0" },
  { id: "blue", color: "#4a8fe7" },
  { id: "purple", color: "#986ee2" },
  { id: "pink", color: "#d6609e" },
] as const;

export type MarkerColorId = (typeof MARKER_COLORS)[number]["id"];

/**
 * The big palette of the marker dialog (ADR 0042): twelve hues in rows, each light, medium and
 * vivid. The medium tones of the first eight hues are `MARKER_COLORS` above, so every color saved
 * before stays in the palette. The tones were chosen for at least 1.85 : 1 (light) against the light
 * sidebar and at least 3 : 1 (vivid) against the dark one, and the dot carries a hairline so a
 * light tone still reads on white.
 */
export const MARKER_PALETTE = [
  { id: "red", light: "#f09b97", medium: "#e5534b", vivid: "#dd2016" },
  { id: "orange", light: "#e8a472", medium: "#e0823d", vivid: "#c96217" },
  { id: "yellow", light: "#d7b032", medium: "#c9a227", vivid: "#9c7c17" },
  { id: "lime", light: "#92c143", medium: "#84b13a", vivid: "#638726" },
  { id: "green", light: "#75c583", medium: "#46a758", vivid: "#307f3f" },
  { id: "teal", light: "#38c6bf", medium: "#2fa6a0", vivid: "#1d7b76" },
  { id: "cyan", light: "#6abee1", medium: "#2a9fcf", vivid: "#197ba2" },
  { id: "blue", light: "#89b6ef", medium: "#4a8fe7", vivid: "#136de1" },
  { id: "indigo", light: "#abafed", medium: "#6b73e0", vivid: "#4b55e2" },
  { id: "purple", light: "#bfa5ed", medium: "#986ee2", vivid: "#7b40e2" },
  { id: "pink", light: "#e69dc3", medium: "#d6609e", vivid: "#cd2c81" },
  { id: "gray", light: "#acb3be", medium: "#8a94a3", vivid: "#6a7586" },
] as const;

export type MarkerHueId = (typeof MARKER_PALETTE)[number]["id"];
export type MarkerTone = "light" | "medium" | "vivid";
export const MARKER_TONES: readonly MarkerTone[] = ["light", "medium", "vivid"];

export const MARKER_HUE_NAMES: Record<MarkerHueId, MessageKey> = {
  red: "marker.red",
  orange: "marker.orange",
  yellow: "marker.yellow",
  lime: "marker.lime",
  green: "marker.green",
  teal: "marker.teal",
  cyan: "marker.cyan",
  blue: "marker.blue",
  indigo: "marker.indigo",
  purple: "marker.purple",
  pink: "marker.pink",
  gray: "marker.gray",
};

/** Hue and tone of a palette color, `null` outside the palette. */
export function markerColorParts(
  color: string | null,
): { hue: MarkerHueId; tone: MarkerTone } | null {
  if (color === null) return null;
  const lower = color.toLowerCase();
  for (const entry of MARKER_PALETTE) {
    for (const tone of MARKER_TONES) {
      if (entry[tone] === lower) return { hue: entry.id, tone };
    }
  }
  return null;
}

export const MARKER_COLOR_NAMES: Record<MarkerColorId, MessageKey> = {
  red: "marker.red",
  orange: "marker.orange",
  yellow: "marker.yellow",
  green: "marker.green",
  teal: "marker.teal",
  blue: "marker.blue",
  purple: "marker.purple",
  pink: "marker.pink",
};

/** Quick picks; any other emoji can be typed or pasted. */
export const MARKER_EMOJIS = [
  "\u{1F525}",
  "\u{2B50}",
  "\u{1F680}",
  "\u{1F41B}",
  "\u{1F9EA}",
  "\u{1F4DD}",
  "\u{1F512}",
  "\u{2705}",
] as const;

export const MAX_EMOJI_BYTES = 16;

const encoder = new TextEncoder();

export function normalizeMarkerColor(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

/**
 * Validated emoji: trimmed, 1 to 16 bytes UTF-8, no control characters. Empty input means no
 * emoji (`null`); anything else that does not fit is `undefined` (invalid, show a hint).
 */
export function parseEmoji(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text === "") return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) return undefined;
  if (encoder.encode(text).length > MAX_EMOJI_BYTES) return undefined;
  return text;
}

/** For stored data: invalid values become "no emoji" instead of an error. */
export function storedEmoji(value: unknown): string | null {
  return parseEmoji(value) ?? null;
}

/** For stored data: an icon id this version does not know (a newer one wrote it) becomes none. */
export function storedIcon(value: unknown): string | null {
  return typeof value === "string" && MARKER_ICON_IDS.includes(value) ? value : null;
}

export function parseMarker(value: unknown): Marker {
  if (typeof value !== "object" || value === null) return NO_MARKER;
  const icon = storedIcon(Reflect.get(value, "icon"));
  return {
    color: normalizeMarkerColor(Reflect.get(value, "color")),
    emoji: storedEmoji(Reflect.get(value, "emoji")),
    ...(icon === null ? {} : { icon }),
  };
}

export function hasMarker(marker: Marker | undefined): marker is Marker {
  return (
    marker !== undefined &&
    (marker.color !== null || marker.emoji !== null || (marker.icon ?? null) !== null)
  );
}

/** Name of the hue of a palette color for screen readers and tooltips; `null` outside it. */
export function markerColorName(color: string | null): MessageKey | null {
  const parts = markerColorParts(color);
  return parts === null ? null : MARKER_HUE_NAMES[parts.hue];
}
