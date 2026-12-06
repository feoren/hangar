// The marker's line icons (ADR 0042): drawn like icons.tsx from the shapes in markerIconShapes.ts, in
// the color of the text around them or, in a session row, in the marker's color.

import { LANGUAGES, type Language } from "./i18n";
import { MARKER_ICON_SHAPES, type MarkerIconShape } from "./markerIconShapes";
import { MARKER_ICON_NAMES } from "./markerIconNames";

const SHAPES: Readonly<Record<string, MarkerIconShape>> = MARKER_ICON_SHAPES;

export const MARKER_ICON_IDS: readonly string[] = Object.keys(MARKER_ICON_SHAPES);

/** The icon's name in a language, for screen readers, tooltips and the search; its id if unknown. */
export function markerIconName(id: string, language: Language): string {
  const names = MARKER_ICON_NAMES[id];
  return names?.[LANGUAGES.indexOf(language)] ?? names?.[1] ?? id;
}

/** Whether the icon matches a search text: its names in every language and its id. */
export function markerIconMatches(id: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return (
    id.includes(needle) ||
    (MARKER_ICON_NAMES[id] ?? []).some((name) => name.toLowerCase().includes(needle))
  );
}

export function MarkerIcon({ id, size = 14 }: { id: string; size?: number }) {
  const shape = SHAPES[id];
  if (shape === undefined) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shape.d.map((d) => (
        <path key={d} d={d} />
      ))}
      {shape.c.map(([cx, cy, r]) => (
        <circle key={`${String(cx)} ${String(cy)} ${String(r)}`} cx={cx} cy={cy} r={r} />
      ))}
      {shape.r.map(([x, y, w, h, rx]) => (
        <rect key={`${String(x)} ${String(y)}`} x={x} y={y} width={w} height={h} rx={rx} />
      ))}
    </svg>
  );
}
