// The choice of the second brain's shape in the settings (ADR 0040, "Shapes"): one tile per shape
// with a small still picture in the drawing, the design and the theme chosen now: the body painted
// in software (brainPreview.ts, one tile at a time, brainPictures.ts), the points of light as SVG
// from the shape's own dust (brainPointsShapes.ts). So it needs no second WebGL context. Each
// drawing's painter loads on demand, together with that drawing's own code.

import { useEffect, useRef, useState, type ComponentType } from "react";

import type { BrainDesign } from "./brainDesign";
import { designLook } from "./brainDesigns";
import type { BrainDrawing } from "./brainDrawing";
import { pictureQueue } from "./brainPictures";
import type { PreviewSpeck } from "./brainPointsShapes";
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

function BodyPicture({ shape, design, dark }: Wish) {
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

const specksOf = new Map<BrainShape, readonly PreviewSpeck[]>();

/** The still picture of a shape's points; empty until their code has loaded. */
function useSpecks(shape: BrainShape): readonly PreviewSpeck[] {
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    if (specksOf.has(shape)) return;
    let alive = true;
    void import("./brainPointsShapes").then((module) => {
      specksOf.set(shape, module.previewSpecks(shape));
      if (alive) setLoaded((count) => count + 1);
    });
    return () => {
      alive = false;
    };
  }, [shape, loaded]);
  return specksOf.get(shape) ?? [];
}

function PointsPicture({ shape, design, dark }: Wish) {
  const specks = useSpecks(shape);
  const look = designLook(design, dark);
  return (
    <svg
      className="shape-picture"
      viewBox="-1 -0.8 2 1.6"
      aria-hidden="true"
      focusable="false"
      style={look === null ? undefined : { background: look.background, color: look.text }}
    >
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

const PICTURES: Record<BrainDrawing, ComponentType<Wish>> = {
  bodies: BodyPicture,
  points: PointsPicture,
};

export function BrainShapePicker({
  value,
  drawing,
  design,
  dark,
  onChange,
}: {
  value: BrainShape;
  /** The drawing, the design and the theme shown now: the pictures look as the brain will. */
  drawing: BrainDrawing;
  design: BrainDesign;
  dark: boolean;
  onChange: (shape: BrainShape) => void;
}) {
  const t = useT();
  const Picture = PICTURES[drawing];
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
                <Picture shape={shape} design={design} dark={dark} />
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
