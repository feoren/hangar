// The sessions' recaps (sessionRecap.ts) outside React, like the tree flow's rates
// (treeFlowStore.ts): the app notes tasks, attention changes and test runs here, the workspace
// reads them when it saves, and only the row of a session whose recap changed re-renders.
//
// Kept by the terminal's key, which stays the same across a restart and when a placeholder gets
// its process, so a recap read back from the workspace is there before the session has an id.

import { useSyncExternalStore } from "react";

import type { AttentionReason, AttentionState } from "./attention";
import { EMPTY_RECAP, withAttention, withTask, withTests, type SessionRecap } from "./sessionRecap";
import type { TestRun } from "./testRuns";

const recaps = new Map<string, SessionRecap>();
/** The key of each session id the app wired (App.tsx `wire`). */
const keyOfId = new Map<number, string>();
const rowListeners = new Map<number, Set<() => void>>();
const changeListeners = new Set<() => void>();

function notify(key: string): void {
  for (const [id, bound] of keyOfId) {
    if (bound !== key) continue;
    for (const listener of rowListeners.get(id) ?? []) listener();
  }
  for (const listener of changeListeners) listener();
}

function change(key: string, next: (recap: SessionRecap) => SessionRecap): void {
  const current = recaps.get(key) ?? EMPTY_RECAP;
  const updated = next(current);
  if (updated === current) return;
  recaps.set(key, updated);
  notify(key);
}

/** The session `id` runs in the terminal with `key` (again, after a placeholder started). */
export function bindRecap(id: number, key: string): void {
  if (keyOfId.get(id) === key) return;
  // One terminal runs one session at a time: the placeholder's id is gone.
  for (const [other, bound] of keyOfId) {
    if (bound === key) keyOfId.delete(other);
  }
  keyOfId.set(id, key);
  for (const listener of rowListeners.get(id) ?? []) listener();
}

/** The recap read back from the workspace, before the session starts. */
export function seedRecap(key: string, recap: SessionRecap): void {
  if (recap === EMPTY_RECAP) return;
  recaps.set(key, recap);
  notify(key);
}

/** The session was closed: its recap goes with it. */
export function forgetRecap(id: number): void {
  const key = keyOfId.get(id);
  keyOfId.delete(id);
  if (key === undefined) return;
  recaps.delete(key);
  for (const listener of rowListeners.get(id) ?? []) listener();
  for (const listener of changeListeners) listener();
}

export function noteTask(key: string, prompt: string): void {
  change(key, (recap) => withTask(recap, prompt));
}

export function noteAttention(
  key: string,
  state: AttentionState,
  reason: AttentionReason | null,
): void {
  change(key, (recap) => withAttention(recap, state, reason));
}

export function noteTestRun(key: string, run: TestRun): void {
  change(key, (recap) => withTests(recap, run));
}

/** For saving the workspace; `null` without anything to recall. */
export function recapOf(key: string): SessionRecap | null {
  return recaps.get(key) ?? null;
}

/** Every change of any recap, for saving the workspace. */
export function subscribeRecaps(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

function subscribeRow(id: number, listener: () => void): () => void {
  let set = rowListeners.get(id);
  if (set === undefined) {
    set = new Set();
    rowListeners.set(id, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) rowListeners.delete(id);
  };
}

function rowRecap(id: number): SessionRecap | null {
  const key = keyOfId.get(id);
  return key === undefined ? null : (recaps.get(key) ?? null);
}

/**
 * The recap of the session `id` for its row (placeholders have negative ids); `null` reads none
 * and never re-renders.
 */
export function useSessionRecap(id: number | null): SessionRecap | null {
  return useSyncExternalStore(
    (listener) => (id === null ? () => undefined : subscribeRow(id, listener)),
    () => (id === null ? null : rowRecap(id)),
  );
}

/** Forgets everything; for tests. */
export function resetRecaps(): void {
  recaps.clear();
  keyOfId.clear();
  rowListeners.clear();
  changeListeners.clear();
}
