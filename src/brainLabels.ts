// The names of the project's top folders in the second brain (ADR 0040, "Names"): which folders
// are named, where each name belongs in the shape, and how the names are placed on the stage
// without covering each other. Pure, tested in brainLabels.test.ts; the view draws them
// (BrainView.tsx), the loop tells where they are (brainController.ts).

import type { Neuron } from "./brain";
import type { Vec3 } from "./brainLayout";
import type { BrainShape } from "./brainShape";

/** Names shown at most: the biggest folders. */
export const MAX_LABELS = 8;
/** How far outside its files a name stands, in brain units. */
const CLEARANCE = 0.05;
/** Room kept between two names, and to the stage's edge, in CSS pixels. */
const GAP = 6;

export interface FolderLabel {
  /** The folder's neuron. */
  index: number;
  name: string;
  /** Every file and note below it. */
  files: readonly number[];
}

/** The top folders with the most files below them, the biggest first. */
export function labelFolders(neurons: readonly Neuron[], most = MAX_LABELS): FolderLabel[] {
  const top = new Int32Array(neurons.length).fill(-1);
  const files = new Map<number, number[]>();
  for (const [index, neuron] of neurons.entries()) {
    if (index === 0) continue;
    const folder = neuron.kind === "dir";
    // Folders come before what they hold, so a parent's top folder is known already.
    const own = neuron.parent === 0 ? (folder ? index : -1) : (top[neuron.parent] ?? -1);
    top[index] = own;
    if (own < 0 || folder) continue;
    const list = files.get(own);
    if (list === undefined) files.set(own, [index]);
    else list.push(index);
  }
  return [...files]
    .sort((a, b) => b[1].length - a[1].length || a[0] - b[0])
    .slice(0, most)
    .map(([index, list]) => ({ index, name: neurons[index]?.name ?? "", files: list }));
}

/**
 * Where a folder's name belongs: just outside its files, seen from the middle of the shape; in a
 * city above the roofs of its quarter.
 */
export function labelAnchor(
  shape: BrainShape,
  files: readonly number[],
  positions: Float32Array,
): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const file of files) {
    x += positions[file * 3] ?? 0;
    y += positions[file * 3 + 1] ?? 0;
    z += positions[file * 3 + 2] ?? 0;
  }
  const count = Math.max(1, files.length);
  x /= count;
  y /= count;
  z /= count;
  const length = Math.hypot(x, y, z);
  const d: Vec3 =
    shape === "city" || length < 0.04 ? [0, 1, 0] : [x / length, y / length, z / length];
  const mean = x * d[0] + y * d[1] + z * d[2];
  let reach = mean;
  for (const file of files) {
    const along =
      (positions[file * 3] ?? 0) * d[0] +
      (positions[file * 3 + 1] ?? 0) * d[1] +
      (positions[file * 3 + 2] ?? 0) * d[2];
    reach = Math.max(reach, along);
  }
  const move = reach + CLEARANCE - mean;
  return [x + d[0] * move, y + d[1] * move, z + d[2] * move];
}

/** A name on the stage: the point it belongs to, its size, and whether it may show at all. */
export interface LabelBox {
  x: number;
  y: number;
  width: number;
  height: number;
  /** In front of the shape's middle; a name behind the shape stays away. */
  front: boolean;
}

/**
 * The top left corner of each name, centered on its point and pushed back into the stage; `null`
 * for one that would cover an earlier (bigger) one, lies behind the shape or outside the stage.
 */
export function placeLabels(
  labels: readonly LabelBox[],
  stage: { width: number; height: number },
): ({ left: number; top: number } | null)[] {
  const taken: { left: number; top: number; right: number; bottom: number }[] = [];
  return labels.map((label) => {
    const { x, y, width, height } = label;
    if (!label.front || width <= 0) return null;
    if (x < 0 || y < 0 || x > stage.width || y > stage.height) return null;
    if (width + 2 * GAP > stage.width || height + 2 * GAP > stage.height) return null;
    const left = Math.min(stage.width - GAP - width, Math.max(GAP, x - width / 2));
    const top = Math.min(stage.height - GAP - height, Math.max(GAP, y - height / 2));
    const covers = taken.some(
      (other) =>
        left < other.right + GAP &&
        other.left < left + width + GAP &&
        top < other.bottom + GAP &&
        other.top < top + height + GAP,
    );
    if (covers) return null;
    taken.push({ left, top, right: left + width, bottom: top + height });
    return { left, top };
  });
}
