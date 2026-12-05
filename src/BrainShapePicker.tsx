// The choice of the second brain's shape in the settings (ADR 0040, "Shapes"): one tile per shape
// with a small still picture of it, drawn as SVG from the shape's own dust so it always matches
// the real view and needs no second WebGL context. The picture's code loads on demand, together
// with the brain's own chunk, so the settings stay light.

import { useEffect, useState } from "react";

import { BRAIN_SHAPES, SHAPE_NAMES, SHAPE_SHOWS, type BrainShape } from "./brainShape";
import type { PreviewSpeck } from "./brainShapes";
import { useT } from "./i18n";
import { WideRow } from "./SettingsParts";

const pictures = new Map<BrainShape, readonly PreviewSpeck[]>();

/** The still picture of a shape; empty until the shapes' code has loaded. */
function usePicture(shape: BrainShape): readonly PreviewSpeck[] {
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    if (pictures.has(shape)) return;
    let alive = true;
    void import("./brainShapes").then((module) => {
      pictures.set(shape, module.previewSpecks(shape));
      if (alive) setLoaded((count) => count + 1);
    });
    return () => {
      alive = false;
    };
  }, [shape, loaded]);
  return pictures.get(shape) ?? [];
}

function ShapePicture({ shape }: { shape: BrainShape }) {
  const specks = usePicture(shape);
  return (
    <svg className="shape-picture" viewBox="-1 -0.8 2 1.6" aria-hidden="true" focusable="false">
      {specks.map((speck, index) => (
        <circle
          key={index}
          cx={speck.x}
          cy={speck.y}
          r={0.012 + 0.018 * speck.size}
          opacity={0.25 + 0.75 * speck.depth}
        />
      ))}
    </svg>
  );
}

export function BrainShapePicker({
  value,
  onChange,
}: {
  value: BrainShape;
  onChange: (shape: BrainShape) => void;
}) {
  const t = useT();
  return (
    <WideRow
      setting="brainShape"
      label={t("settings.brainShape")}
      help={t("settings.brainShapeHelp")}
    >
      {({ labelId, helpId }) => (
        <>
          <div
            className="shape-tiles"
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={helpId}
          >
            {BRAIN_SHAPES.map((shape) => (
              <label key={shape} className="shape-tile" title={t(SHAPE_SHOWS[shape])}>
                <input
                  type="radio"
                  name="brain-shape"
                  value={shape}
                  checked={value === shape}
                  onChange={() => {
                    onChange(shape);
                  }}
                />
                <ShapePicture shape={shape} />
                <span className="shape-name">{t(SHAPE_NAMES[shape])}</span>
              </label>
            ))}
          </div>
          <p className="shape-shows" role="status">
            {t(SHAPE_SHOWS[value])}
          </p>
        </>
      )}
    </WideRow>
  );
}
