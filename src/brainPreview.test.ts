import { describe, expect, it } from "vitest";

import { sampleNeurons } from "./brainBodyParts";
import { BRAIN_DESIGNS } from "./brainDesign";
import { MATERIALS } from "./brainMesh";
import { previewColors, previewPicture, previewSteps } from "./brainPreview";
import { BRAIN_SHAPES } from "./brainShape";

const WIDTH = 80;
const HEIGHT = 44;
const colors = previewColors("standard", true);

/** The share of the picture's pixels that show something, and the box they fill. */
function ink(pixels: Uint8ClampedArray) {
  let count = 0;
  let [left, right, top, bottom] = [WIDTH, 0, HEIGHT, 0];
  for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel += 1) {
    if ((pixels[pixel * 4 + 3] ?? 0) < 40) continue;
    count += 1;
    left = Math.min(left, pixel % WIDTH);
    right = Math.max(right, pixel % WIDTH);
    top = Math.min(top, Math.floor(pixel / WIDTH));
    bottom = Math.max(bottom, Math.floor(pixel / WIDTH));
  }
  return { share: count / (WIDTH * HEIGHT), width: right - left, height: bottom - top };
}

describe("the still pictures of the settings", () => {
  it.each(BRAIN_SHAPES)("show the %s big and whole", (shape) => {
    const pixels = previewPicture(shape, WIDTH, HEIGHT, colors);
    expect(pixels).toHaveLength(WIDTH * HEIGHT * 4);
    const { share, width, height } = ink(pixels);
    expect(share).toBeGreaterThan(0.08);
    // It fills the tile one way at least.
    expect(Math.max(width / WIDTH, height / HEIGHT)).toBeGreaterThan(0.7);
  });

  it("are the same each time and differ from shape to shape", () => {
    const sums = BRAIN_SHAPES.map((shape) => {
      const pixels = previewPicture(shape, WIDTH, HEIGHT, colors);
      expect(previewPicture(shape, WIDTH, HEIGHT, colors)).toEqual(pixels);
      return pixels.reduce((sum, value, at) => (sum * 31 + value + at) % 1_000_003, 7);
    });
    expect(new Set(sums).size).toBe(BRAIN_SHAPES.length);
  });

  it("come in many small steps, so the settings answer while they are painted", () => {
    for (const shape of ["nebula", "brain"] as const) {
      const steps = previewSteps(shape, WIDTH, HEIGHT, colors);
      let count = 0;
      for (let step = steps.next(); step.done !== true; step = steps.next()) count += 1;
      expect(count, shape).toBeGreaterThan(20);
    }
  });

  it("trace the body's edges in the color of the design", () => {
    const plain = { ...colors, surface: { ...colors.surface, edge: 0 } };
    const light = (own: typeof colors) =>
      previewPicture("city", WIDTH, HEIGHT, own).reduce((sum, value) => sum + value, 0);
    expect(light(colors)).toBeGreaterThan(light(plain) * 1.02);
  });

  it("take every design's colors in both themes", () => {
    for (const dark of [true, false]) {
      const files = BRAIN_DESIGNS.map((design) => {
        const own = previewColors(design, dark);
        expect(own.materials).toHaveLength(MATERIALS.length);
        return own.file.join();
      });
      expect(new Set(files).size).toBe(BRAIN_DESIGNS.length);
    }
  });

  it("show a project whose folders come before what they hold", () => {
    const neurons = sampleNeurons();
    expect(neurons.length).toBeGreaterThan(50);
    for (const [index, neuron] of neurons.entries()) expect(neuron.parent).toBeLessThan(index);
  });
});
