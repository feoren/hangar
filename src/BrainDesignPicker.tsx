// The choice of the second brain's design in the settings (ADR 0040, "Designs"): one tile per
// design with a small swatch of its ground and its colors (files, notes, links, impulses), in the
// theme shown now, so the tile looks like the brain will. The standard tile shows the theme's own
// tokens. A design combines with every shape; the shape's choice sits right above.

import { BRAIN_DESIGNS, DESIGN_NAMES, DESIGN_SHOWS, type BrainDesign } from "./brainDesign";
import { designLook } from "./brainDesigns";
import { useT } from "./i18n";
import { WideRow } from "./SettingsParts";

/** The swatch's dots: where they sit in the tile and which of the design's colors they take. */
const DOTS = [
  { x: 18, y: 26, r: 4.5, part: "file" },
  { x: 38, y: 14, r: 3.5, part: "note" },
  { x: 58, y: 30, r: 4, part: "together" },
  { x: 76, y: 16, r: 5, part: "impulse" },
] as const;

/** The standard design's colors are the theme's tokens. */
const TOKENS = {
  file: "var(--accent)",
  note: "var(--link-0)",
  together: "var(--link-1)",
  impulse: "var(--accent)",
  link: "var(--link-0)",
} as const;

function DesignSwatch({ design, dark }: { design: BrainDesign; dark: boolean }) {
  const look = designLook(design, dark);
  const colors = look ?? TOKENS;
  return (
    <svg
      className="design-swatch"
      viewBox="0 0 94 44"
      aria-hidden="true"
      focusable="false"
      style={{ background: look?.background ?? "var(--bg)" }}
    >
      <path
        d="M18 26 Q 28 8 38 14 T 58 30 T 76 16"
        fill="none"
        stroke={colors.link}
        strokeWidth={1.2}
        opacity={0.75}
      />
      {DOTS.map((dot) => (
        <circle key={dot.part} cx={dot.x} cy={dot.y} r={dot.r} fill={colors[dot.part]} />
      ))}
    </svg>
  );
}

export function BrainDesignPicker({
  value,
  dark,
  onChange,
}: {
  value: BrainDesign;
  /** The theme shown now: a design's tile looks as the brain will. */
  dark: boolean;
  onChange: (design: BrainDesign) => void;
}) {
  const t = useT();
  return (
    <WideRow
      setting="brainDesign"
      label={t("settings.brainDesign")}
      help={t("settings.brainDesignHelp")}
    >
      {({ labelId, helpId }) => (
        <>
          <div
            className="shape-tiles design-tiles"
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={helpId}
          >
            {BRAIN_DESIGNS.map((design) => (
              <label key={design} className="shape-tile" title={t(DESIGN_SHOWS[design])}>
                <input
                  type="radio"
                  name="brain-design"
                  value={design}
                  checked={value === design}
                  onChange={() => {
                    onChange(design);
                  }}
                />
                <DesignSwatch design={design} dark={dark} />
                <span className="shape-name">{t(DESIGN_NAMES[design])}</span>
              </label>
            ))}
          </div>
          <p className="shape-shows" role="status">
            {t(DESIGN_SHOWS[value])}
          </p>
        </>
      )}
    </WideRow>
  );
}
