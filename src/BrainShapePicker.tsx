// The choice of the second brain's shape in the settings (ADR 0040, "Shapes"): one tile per shape
// with a small still picture of its body in the design and theme chosen now, painted in software
// (brainPreview.ts), so it needs no second WebGL context. The painter loads on demand, together
// with the brain's own chunk, and paints one tile at a time (brainPictures.ts).

import { useEffect, useRef } from "react";

import type { BrainDesign } from "./brainDesign";
import { designLook } from "./brainDesigns";
import { pictureQueue } from "./brainPictures";
import { BRAIN_SHAPES, SHAPE_NAMES, SHAPE_SHOWS, type BrainShape } from "./brainShape";
import { useT } from "./i18n";
import { WideRow } from "./SettingsParts";

/** The picture's own pixels: sharp in the widest tile on a screen scaled to 150 percent. */
const WIDTH = 240;
const HEIGHT = 132;

/** The pictures of two looks (a design in a theme), so going back and forth paints nothing anew. */
const KEPT = 2 * BRAIN_SHAPES.length;

interface Wish {
  shape: BrainShape;
  design: BrainDesign;
  dark: boolean;
}

const askPicture = pictureQueue<Wish, Uint8ClampedArray<ArrayBuffer>>({
  key: ({ shape, design, dark }) => `${shape} ${design} ${dark ? "dark" : "light"}`,
  start: async ({ shape, design, dark }) => {
    const { previewColors, previewSteps } = await import("./brainPreview");
    return previewSteps(shape, WIDTH, HEIGHT, previewColors(design, dark));
  },
  limit: KEPT,
});

function ShapePicture({
  shape,
  design,
  dark,
}: {
  shape: BrainShape;
  design: BrainDesign;
  dark: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    void askPicture({ shape, design, dark }, () => alive).then((pixels) => {
      const context = canvas.current?.getContext("2d");
      if (!alive || pixels === null || !context) return;
      context.putImageData(new ImageData(pixels, WIDTH, HEIGHT), 0, 0);
    });
    return () => {
      alive = false;
    };
  }, [shape, design, dark]);
  return (
    <canvas
      ref={canvas}
      className="shape-picture"
      width={WIDTH}
      height={HEIGHT}
      aria-hidden="true"
      style={{ background: designLook(design, dark)?.background }}
    />
  );
}

export function BrainShapePicker({
  value,
  design,
  dark,
  onChange,
}: {
  value: BrainShape;
  /** The design and the theme shown now: the pictures look as the brain will. */
  design: BrainDesign;
  dark: boolean;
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
                <ShapePicture shape={shape} design={design} dark={dark} />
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
