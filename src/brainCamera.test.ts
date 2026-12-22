import { describe, expect, it } from "vitest";

import {
  aimAt,
  clampPan,
  ease,
  flyCamera,
  homeCamera,
  PAN_LIMIT,
  panCamera,
  wheelDistance,
  wheelIntent,
} from "./brainCamera";
import type { Vec3 } from "./brainLayout";
import { project, viewMatrix, type Camera } from "./brainRender";

const LIMITS = { pitch: 1.15, min: 1.5 };
const START: Camera = { yaw: 1.2, pitch: 0.16, distance: 2.45 };

/** Where a point lands on a square canvas of 400 pixels for the camera (as brainRender draws). */
function onScreen(camera: Camera, point: Vec3): { x: number; y: number } | null {
  const f = 1 / Math.tan((38 * Math.PI) / 360);
  const near = 0.05;
  const far = 20;
  const range = 1 / (near - far);
  const projection = [
    f,
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    0,
    0,
    (far + near) * range,
    -1,
    0,
    0,
    2 * far * near * range,
    0,
  ];
  const view = viewMatrix(camera);
  const mvp = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1)
        sum += (projection[k * 4 + row] ?? 0) * (view[col * 4 + k] ?? 0);
      mvp[col * 4 + row] = sum;
    }
  }
  return project(mvp, point, 400, 400);
}

describe("aimAt", () => {
  it("puts the neuron in the middle of the view, in front of the brain's middle", () => {
    const points: Vec3[] = [
      [0.6, 0.2, -0.4],
      [-0.8, -0.3, 0.1],
      [0.05, 0.5, 0.7],
      [0, 0, -0.9],
    ];
    for (const point of points) {
      const camera = aimAt(point, START, LIMITS);
      const seen = onScreen(camera, point);
      expect(seen).not.toBeNull();
      expect(Math.abs((seen?.x ?? 0) - 200)).toBeLessThan(0.5);
      expect(Math.abs((seen?.y ?? 0) - 200)).toBeLessThan(0.5);
    }
  });

  it("comes closer but never farther, and never past the zoom limit", () => {
    expect(aimAt([0.3, 0, 0.3], START, LIMITS).distance).toBeLessThan(START.distance);
    expect(aimAt([0.9, 0, 0], { ...START, distance: 1.6 }, LIMITS).distance).toBe(1.6);
    expect(aimAt([0.01, 0, 0], START, LIMITS).distance).toBeLessThan(START.distance);
    expect(aimAt([0.5, 0, 0], { ...START, distance: 1.2 }, LIMITS).distance).toBe(LIMITS.min);
  });

  it("turns the short way round and keeps the pitch in its limits", () => {
    const far = { ...START, yaw: 40 };
    const camera = aimAt([0.5, 0, 0.5], far, LIMITS);
    expect(Math.abs(camera.yaw - far.yaw)).toBeLessThanOrEqual(Math.PI);
    expect(aimAt([0, 0.9, 0.01], START, LIMITS).pitch).toBeCloseTo(LIMITS.pitch);
  });

  it("only comes closer for a neuron in the brain's middle", () => {
    const camera = aimAt([0, 0, 0], START, LIMITS);
    expect(camera.yaw).toBe(START.yaw);
    expect(camera.pitch).toBe(START.pitch);
  });
});

describe("flyCamera", () => {
  it("starts and lands where it should, calm at both ends", () => {
    const to: Camera = { yaw: 2, pitch: -0.3, distance: 1.8 };
    expect(flyCamera(START, to, 0)).toEqual(START);
    expect(flyCamera(START, to, 1)).toEqual(to);
    expect(flyCamera(START, to, 2)).toEqual(to);
    expect(ease(0.5)).toBeCloseTo(0.5);
    expect(ease(0.05)).toBeLessThan(0.05);
    expect(ease(0.95)).toBeGreaterThan(0.95);
  });
});

describe("wheelDistance", () => {
  const ZOOM = { min: 1.5, max: 4.6, fitted: 2.45 };

  it("zooms in and out within the zoom's limits in a wide view", () => {
    expect(wheelDistance(2.45, 100, ZOOM)).toBeGreaterThan(2.45);
    expect(wheelDistance(2.45, -100, ZOOM)).toBeLessThan(2.45);
    expect(wheelDistance(4.5, 1000, ZOOM)).toBe(4.6);
    expect(wheelDistance(1.6, -1000, ZOOM)).toBe(1.5);
  });

  it("goes out as far as a narrow pane needs to fit the whole brain", () => {
    const narrow = { ...ZOOM, fitted: 8.5 };
    expect(wheelDistance(8.5, 100, narrow)).toBe(8.5);
    expect(wheelDistance(8.5, -100, narrow)).toBeLessThan(8.5);
    expect(wheelDistance(7, 1000, narrow)).toBe(8.5);
  });

  it("never comes closer on a step out after the view got wider", () => {
    // Zoomed in a narrow pane to 7.5, then the pane got wide: the fit is 2.45 again.
    expect(wheelDistance(7.5, 100, ZOOM)).toBe(7.5);
    const closer = wheelDistance(7.5, -100, ZOOM);
    expect(closer).toBeLessThan(7.5);
    expect(closer).toBeGreaterThan(4.6);
  });
});

describe("shifting the brain", () => {
  it("moves the brain's middle with the pointer, from every side", () => {
    for (const camera of [START, { ...START, yaw: -2.3, pitch: -0.6 }, { ...START, pitch: 1 }]) {
      const before = onScreen(camera, [0, 0, 0]);
      const shifted = panCamera(camera, 30, -20, 400);
      const after = onScreen(shifted, [0, 0, 0]);
      expect((after?.x ?? 0) - (before?.x ?? 0)).toBeCloseTo(30, 1);
      expect((after?.y ?? 0) - (before?.y ?? 0)).toBeCloseTo(-20, 1);
      // Only the middle moves: the camera keeps its turn and its distance.
      expect(shifted.yaw).toBe(camera.yaw);
      expect(shifted.pitch).toBe(camera.pitch);
      expect(shifted.distance).toBe(camera.distance);
    }
  });

  it("never shifts the middle further than the limit, so the brain stays in view", () => {
    let camera: Camera = START;
    for (let step = 0; step < 50; step += 1) camera = panCamera(camera, 80, 40, 400);
    const [x, y, z] = camera.pan ?? [0, 0, 0];
    expect(Math.hypot(x, y, z)).toBeCloseTo(PAN_LIMIT, 6);
    expect(clampPan([0.1, 0.2, 0])).toEqual([0.1, 0.2, 0]);
    // Part of the frame (radius 0.95 round the middle) stays in front of the camera's middle.
    expect(PAN_LIMIT).toBeLessThan(0.95);
  });

  it("never flies below the lowest pitch a shape allows", () => {
    const low: Vec3 = [0.5, -0.4, 0.2];
    expect(aimAt(low, START, LIMITS).pitch).toBeLessThan(0);
    expect(aimAt(low, START, { ...LIMITS, lowest: 0.06 }).pitch).toBe(0.06);
  });

  it("goes home the short way round, to the shape's own framing", () => {
    const far: Camera = {
      yaw: 1.2 + 4 * Math.PI + 0.4,
      pitch: -0.9,
      distance: 1.6,
      pan: [0.3, 0, 0],
    };
    const home = homeCamera(far, { yaw: 1.2, distance: 2.45, pitch: 0.2, middle: -0.1 });
    expect(home.pitch).toBe(0.2);
    expect(home.distance).toBe(2.45);
    // The middle of the shape, not the shift, is in the middle of the view.
    expect(home.pan).toEqual([0, -0.1, 0]);
    expect(home.yaw).toBeCloseTo(1.2 + 4 * Math.PI, 9);
    expect(homeCamera(START, { yaw: 2.2, distance: 2.45, pitch: 0.2, middle: 0 }).yaw).toBe(2.2);
  });

  it("flies to a match from a shifted view and lands it in the middle", () => {
    const shifted = panCamera(START, 60, 30, 400);
    const point: Vec3 = [0.5, 0.1, -0.3];
    const aim = aimAt(point, shifted, LIMITS);
    expect(aim.pan).toEqual([0, 0, 0]);
    const seen = onScreen(aim, point);
    expect(Math.abs((seen?.x ?? 0) - 200)).toBeLessThan(0.5);
    expect(Math.abs((seen?.y ?? 0) - 200)).toBeLessThan(0.5);
    // On the way the shift eases out with the turn; unshifted cameras stay without one.
    const half = flyCamera(shifted, aim, 0.5).pan ?? [9, 9, 9];
    const start = shifted.pan ?? [0, 0, 0];
    expect(Math.hypot(...half)).toBeLessThan(Math.hypot(...start));
    expect(aimAt(point, START, LIMITS).pan).toBeUndefined();
    expect(flyCamera(START, aimAt(point, START, LIMITS), 0.5).pan).toBeUndefined();
  });
});

describe("wheelIntent", () => {
  const wheel = (deltaX: number, ctrlKey = false, deltaMode = 0) => ({
    ctrlKey,
    deltaX,
    deltaMode,
  });

  it("zooms with a mouse wheel and a pinch, shifts with two fingers that move sideways", () => {
    expect(wheelIntent(wheel(0), null, 0)).toBe("zoom");
    expect(wheelIntent(wheel(12), null, 0)).toBe("pan");
    expect(wheelIntent(wheel(12, true), null, 0)).toBe("zoom");
    // Lines or pages: a mouse with a tilting wheel, never a touchpad.
    expect(wheelIntent(wheel(3, false, 1), null, 0)).toBe("zoom");
  });

  it("keeps the intent through one gesture and decides again after a pause", () => {
    expect(wheelIntent(wheel(0), { intent: "pan", at: 1000 }, 1100)).toBe("pan");
    expect(wheelIntent(wheel(8), { intent: "zoom", at: 1000 }, 1100)).toBe("zoom");
    expect(wheelIntent(wheel(0), { intent: "pan", at: 1000 }, 1400)).toBe("zoom");
    // A pinch zooms even in the middle of a shift.
    expect(wheelIntent(wheel(0, true), { intent: "pan", at: 1000 }, 1050)).toBe("zoom");
  });
});
