// The project's second brain (ADR 0040): the graph the backend builds of a
// project folder (`project_brain`, src-tauri/src/brain.rs), checked here, plus the folder to
// file synapses that follow from the paths, the neighbors of each neuron and the search. Pure,
// tested in brain.test.ts; the layout lives in brainLayout.ts, the impulses in brainPulse.ts.

import { field, isCount } from "./claims";

export type NeuronKind = "dir" | "file" | "note";
/** `tree`: a folder holds the file or folder; `link`: a note links to it; `together`: git saw both change in the same commits. */
export type SynapseKind = "tree" | "link" | "together";

export interface Neuron {
  /** `/` separated below the root, as the file tree names it; the root is `""`. */
  path: string;
  kind: NeuronKind;
  /** The last part of the path; the project's folder name for the root. */
  name: string;
  /** Folder levels below the root; the root is 0. */
  depth: number;
  /** The folder that holds it; `-1` for the root. */
  parent: number;
  /** When the file last changed, in seconds since the epoch; `null` for folders and unknown. */
  time: number | null;
}

export interface Synapse {
  from: number;
  to: number;
  kind: SynapseKind;
  /** Links or shared commits; 1 for a folder's synapse. */
  weight: number;
}

export interface BrainGraph {
  root: string;
  repoRoot: string | null;
  neurons: Neuron[];
  synapses: Synapse[];
  truncated: boolean;
}

/** Neurons and synapses the window accepts at most; the backend sends fewer (MAX_NODES etc.). */
export const MAX_NEURONS = 2000;
export const MAX_SYNAPSES = 6000;

const NEURON_KINDS: readonly NeuronKind[] = ["dir", "file", "note"];

function isNeuronKind(value: unknown): value is NeuronKind {
  return NEURON_KINDS.some((kind) => kind === value);
}

function nameOf(path: string, root: string): string {
  if (path === "") {
    const parts = root.split(/[\\/]/).filter((part) => part !== "");
    return parts[parts.length - 1] ?? root;
  }
  const at = path.lastIndexOf("/");
  return at < 0 ? path : path.slice(at + 1);
}

function parentPath(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

/**
 * Checks the backend's answer and adds the folder synapses: every neuron hangs off the folder
 * that holds it. Neurons whose folder is missing (or that come twice) are dropped, synapses that
 * name a missing neuron too. `null` for anything that is no graph.
 */
export function parseBrainGraph(value: unknown): BrainGraph | null {
  const root = field(value, "root");
  const repoRoot = field(value, "repoRoot");
  const nodes = field(value, "nodes");
  const links = field(value, "synapses");
  if (typeof root !== "string" || !Array.isArray(nodes) || !Array.isArray(links)) return null;
  const neurons: Neuron[] = [];
  const byPath = new Map<string, number>();
  const remap = new Map<number, number>();
  for (const [index, node] of nodes.entries()) {
    if (neurons.length >= MAX_NEURONS) break;
    const path = field(node, "path");
    const kind = field(node, "kind");
    if (typeof path !== "string" || !isNeuronKind(kind) || byPath.has(path)) continue;
    const isRoot = path === "";
    if (isRoot !== (neurons.length === 0)) continue;
    const parent = isRoot ? -1 : byPath.get(parentPath(path));
    if (parent === undefined) continue;
    const depth = isRoot ? 0 : path.split("/").length;
    remap.set(index, neurons.length);
    byPath.set(path, neurons.length);
    const time = field(node, "time");
    neurons.push({
      path,
      kind: isRoot ? "dir" : kind,
      name: nameOf(path, root),
      depth,
      parent,
      time: kind !== "dir" && !isRoot && isCount(time) ? time : null,
    });
  }
  if (neurons.length === 0) return null;
  const synapses: Synapse[] = [];
  for (const [index, neuron] of neurons.entries()) {
    if (neuron.parent >= 0)
      synapses.push({ from: neuron.parent, to: index, kind: "tree", weight: 1 });
  }
  for (const link of links) {
    if (synapses.length >= MAX_SYNAPSES) break;
    const from = remap.get(Number(field(link, "from")));
    const to = remap.get(Number(field(link, "to")));
    const kind = field(link, "kind");
    const weight = field(link, "weight");
    if (from === undefined || to === undefined || from === to) continue;
    if (kind !== "link" && kind !== "together") continue;
    synapses.push({ from, to, kind, weight: isCount(weight) && weight > 0 ? weight : 1 });
  }
  return {
    root,
    repoRoot: typeof repoRoot === "string" ? repoRoot : null,
    neurons,
    synapses,
    truncated: field(value, "truncated") === true,
  };
}

/** For each neuron the synapses it takes part in (indices into `synapses`). */
export function synapsesByNeuron(
  count: number,
  synapses: readonly Pick<Synapse, "from" | "to">[],
): number[][] {
  const lists: number[][] = Array.from({ length: count }, () => []);
  for (const [index, synapse] of synapses.entries()) {
    lists[synapse.from]?.push(index);
    lists[synapse.to]?.push(index);
  }
  return lists;
}

/** The other end of a synapse seen from `neuron`. */
export function otherEnd(synapse: Synapse, neuron: number): number {
  return synapse.from === neuron ? synapse.to : synapse.from;
}

/** Search results at most; a short query in a large project would light up everything. */
export const MAX_MATCHES = 200;

/**
 * How well a neuron's own name fits the query: 0 the name itself (or without its extension), 1 a
 * name holding every word that starts with the first, 2 a name holding every word, 3 only the
 * path holds them.
 */
function nameFit(name: string, words: readonly string[]): number {
  const lower = name.toLowerCase();
  const whole = words.join(" ");
  if (lower === whole || lower.replace(/\.[^.]+$/, "") === whole) return 0;
  if (!words.every((word) => lower.includes(word))) return 3;
  return lower.startsWith(words[0] ?? "") ? 1 : 2;
}

/**
 * Neurons whose path contains every word of `query` (no case), empty for an empty query. The best
 * match first, which is where the search flies: a neuron named like the query, then one whose
 * name starts with it, then one whose name holds it, then one whose path does; within each,
 * files and notes before folders, then shallow before deep. So typing a folder's name finds the
 * folder before the files inside it, and a file's name the file.
 */
export function searchNeurons(neurons: readonly Neuron[], query: string): number[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) return [];
  const found: { index: number; rank: number; depth: number }[] = [];
  for (const [index, neuron] of neurons.entries()) {
    if (index === 0) continue;
    const path = neuron.path.toLowerCase();
    if (!words.every((word) => path.includes(word))) continue;
    const rank = nameFit(neuron.name, words) * 2 + (neuron.kind === "dir" ? 1 : 0);
    found.push({ index, rank, depth: neuron.depth });
  }
  found.sort((a, b) => a.rank - b.rank || a.depth - b.depth || a.index - b.index);
  return found.slice(0, MAX_MATCHES).map((entry) => entry.index);
}

/**
 * The match after (`step` 1) or before (`step` -1) the `current` one, round the list; the first
 * for none yet. `null` without matches.
 */
export function stepMatch(count: number, current: number | null, step: 1 | -1): number | null {
  if (count <= 0) return null;
  if (current === null) return step > 0 ? 0 : count - 1;
  return (((current + step) % count) + count) % count;
}

/** What the brain holds, for its caption. */
export interface BrainCounts {
  files: number;
  notes: number;
  links: number;
}

export function brainCounts(graph: BrainGraph): BrainCounts {
  let files = 0;
  let notes = 0;
  for (const neuron of graph.neurons) {
    if (neuron.kind === "file") files += 1;
    if (neuron.kind === "note") notes += 1;
  }
  const links = graph.synapses.filter((synapse) => synapse.kind !== "tree").length;
  return { files, notes, links };
}

/** The folder of a neuron as the hover card names it: empty for the root's own entries. */
export function folderOf(neuron: Neuron): string {
  return parentPath(neuron.path);
}

/**
 * A computed CSS color as 0..1 RGB: `rgb()` and `rgba()` in either syntax, `color(srgb ...)`
 * (what Chromium computes for `color-mix`) and `#rrggbb`; `null` for anything else.
 */
export function parseCssColor(text: string): [number, number, number] | null {
  const value = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{6})$/.exec(value);
  if (hex?.[1] !== undefined) {
    const n = Number.parseInt(hex[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(value);
  if (rgb !== null) return triple([rgb[1], rgb[2], rgb[3]], 255);
  const srgb = /^color\(srgb\s+([-\d.e]+)\s+([-\d.e]+)\s+([-\d.e]+)/.exec(value);
  if (srgb !== null) return triple([srgb[1], srgb[2], srgb[3]], 1);
  return null;
}

function triple(parts: (string | undefined)[], scale: number): [number, number, number] | null {
  const values = parts.map((part) => Number(part) / scale);
  if (!values.every((value) => Number.isFinite(value))) return null;
  const clamp = (value: number | undefined) => Math.min(1, Math.max(0, value ?? 0));
  return [clamp(values[0]), clamp(values[1]), clamp(values[2])];
}
