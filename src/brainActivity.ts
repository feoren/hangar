// What the second brain shows of the live work (ADR 0040), from what the window already knows:
// the sessions in the brain's folder become glowing cores, the files their agents changed (the
// local claims, claims.ts) the neurons they think toward, and a file that just changed fires.
// Pure, tested in brainActivity.test.ts.

import type { BrainGraph } from "./brain";
import type { ClaimsSnapshot } from "./claims";
import { folderKeyOf, repoToTreeKey, rootOffset, treeKey } from "./fileTree";
import type { LookState } from "./stateLook";

/** A session as the brain shows it. */
export interface BrainSession {
  id: number;
  title: string;
  /** Its state look (stateLook.ts); `null` for a session that started or ended. */
  look: LookState | null;
  /** Its running sub-agents (subAgentCounts.ts). */
  subAgents: number;
}

/** A session's core with the neurons of the files its agent changed. */
export interface Core extends BrainSession {
  held: number[];
}

/** Files one core thinks toward at most; more would only be a tangle of lines. */
export const MAX_HELD = 24;

/** Each neuron by its tree key (no case on Windows), for the claims' paths. */
export function neuronKeys(graph: BrainGraph): Map<string, number> {
  const windows = folderKeyOf(graph.root).windows;
  const keys = new Map<string, number>();
  for (const [index, neuron] of graph.neurons.entries()) {
    if (index > 0) keys.set(treeKey(neuron.path, windows), index);
  }
  return keys;
}

/**
 * The cores of `sessions` with the neurons their claims name. A claim's path is relative to the
 * session's worktree root; one outside the brain's folder or not among its neurons is left out.
 */
export function coresOf(
  graph: BrainGraph,
  keys: ReadonlyMap<string, number>,
  sessions: readonly BrainSession[],
  claims: ClaimsSnapshot,
): Core[] {
  const windows = folderKeyOf(graph.root).windows;
  return sessions.map((session) => {
    const own = claims.sessions.find((entry) => entry.sessionId === session.id);
    const held: number[] = [];
    const offset = own === undefined ? null : rootOffset(graph.root, own.root);
    if (own !== undefined && offset !== null) {
      for (const claim of own.claims) {
        if (held.length >= MAX_HELD) break;
        const key = repoToTreeKey(claim.path, offset, windows);
        const neuron = key === null ? undefined : keys.get(key);
        if (neuron !== undefined && !held.includes(neuron)) held.push(neuron);
      }
    }
    return { ...session, held };
  });
}

/**
 * What each held file looks like right now, `session:neuron` to the claim's kind and lines; a
 * new key or a changed value means the agent just touched the file.
 */
export function touchStamps(
  graph: BrainGraph,
  keys: ReadonlyMap<string, number>,
  claims: ClaimsSnapshot,
  sessionIds: ReadonlySet<number>,
): Map<string, string> {
  const windows = folderKeyOf(graph.root).windows;
  const stamps = new Map<string, string>();
  for (const entry of claims.sessions) {
    if (!sessionIds.has(entry.sessionId)) continue;
    const offset = rootOffset(graph.root, entry.root);
    if (offset === null) continue;
    for (const claim of entry.claims) {
      const key = repoToTreeKey(claim.path, offset, windows);
      const neuron = key === null ? undefined : keys.get(key);
      if (neuron === undefined) continue;
      const lines = claim.ranges.map((range) => `${String(range.start)}-${String(range.end)}`);
      stamps.set(
        `${String(entry.sessionId)}:${String(neuron)}`,
        `${claim.kind}:${claim.wholeFile ? "*" : lines.join(",")}`,
      );
    }
  }
  return stamps;
}

/** The touches that are new or changed since `before`: the neurons that fire now. */
export function freshTouches(
  before: ReadonlyMap<string, string>,
  now: ReadonlyMap<string, string>,
): { sessionId: number; neuron: number }[] {
  const fresh: { sessionId: number; neuron: number }[] = [];
  for (const [key, stamp] of now) {
    if (before.get(key) === stamp) continue;
    const [session, neuron] = key.split(":").map(Number);
    if (session === undefined || neuron === undefined) continue;
    if (!Number.isInteger(session) || !Number.isInteger(neuron)) continue;
    fresh.push({ sessionId: session, neuron });
  }
  return fresh;
}

/**
 * The sessions whose folder is the brain's: compared as folder keys, so `C:\x` and `c:/x/` meet.
 */
export function sameFolder(a: string, b: string): boolean {
  const left = folderKeyOf(a);
  const right = folderKeyOf(b);
  return left.windows === right.windows && left.key === right.key;
}
