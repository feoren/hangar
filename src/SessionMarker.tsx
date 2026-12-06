import { getCurrentLanguage, useT, type Translate } from "./i18n";
import { hasMarker, MARKER_HUE_NAMES, markerColorParts, type Marker } from "./marker";
import { MarkerIcon, markerIconName } from "./markerIcons";

/** Spoken name of the marker color, e.g. "Marker red"; empty without a color. */
export function markerColorText(marker: Marker | undefined, t: Translate): string {
  const color = marker?.color ?? null;
  if (color === null) return "";
  const parts = markerColorParts(color);
  let name = t("marker.custom");
  if (parts !== null) {
    const hue = t(MARKER_HUE_NAMES[parts.hue]);
    name =
      parts.tone === "light"
        ? t("marker.toneLight", { color: hue })
        : parts.tone === "vivid"
          ? t("marker.toneVivid", { color: hue })
          : hue;
  }
  return t("marker.colorLabel", { color: name });
}

/**
 * Session marker before the title: a small color dot, the icon (in the marker's color, or neutral
 * without one) and the emoji. The color and the icon are named for screen readers, the emoji is
 * read as part of the text. `tooltip` off leaves the dot without a tooltip (session rows have none).
 */
export function SessionMarker({
  marker,
  tooltip = true,
}: {
  marker: Marker | undefined;
  tooltip?: boolean;
}) {
  const t = useT();
  if (!hasMarker(marker)) return null;
  const colorText = markerColorText(marker, t);
  const icon = marker.icon ?? null;
  const iconName = icon === null ? "" : markerIconName(icon, getCurrentLanguage());
  return (
    <span className="session-marker">
      {marker.color !== null && (
        <span
          className="marker-dot"
          style={{ background: marker.color }}
          title={tooltip ? colorText : undefined}
        >
          <span className="sr-only">{colorText}</span>
        </span>
      )}
      {icon !== null && (
        <span
          className="marker-icon"
          style={marker.color === null ? undefined : { color: marker.color }}
        >
          <MarkerIcon id={icon} size={13} />
          <span className="sr-only">{iconName}</span>
        </span>
      )}
      {marker.emoji !== null && <span className="marker-emoji">{marker.emoji}</span>}
    </span>
  );
}
