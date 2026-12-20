// One settings sync store for the window (ADR 0048): the Account settings show it, and the runner
// below (mounted once in App) reads the account's copy at start and on focus (at most every five
// minutes) and writes ten seconds after a change. The backend does the sealing, the merge and the
// files; this module only calls it and applies what it hands back.

import { useEffect, useRef, useSyncExternalStore } from "react";

import { isSignedIn } from "./account";
import { api } from "./api";
import type { Settings } from "./settings";
import {
  applySyncChanges,
  canonical,
  FOCUS_INTERVAL_MS,
  parseEnableResult,
  parsePendingResult,
  parseRunResult,
  parseSyncProblem,
  parseSyncView,
  retryDelayMs,
  SYNCED_KEYS,
  changedSince,
  planRun,
  settingsMarks,
  takeDelivery,
  WRITE_DELAY_MS,
  type HeldKeys,
  type PendingResult,
  type RunResult,
  type SyncProblem,
  type SyncView,
} from "./settingsSync";
import { useAccount } from "./useAccount";

export interface SyncSnapshot {
  /** `null` until the backend answered or while signed out. */
  view: SyncView | null;
  /** A command or a sync is running. */
  busy: boolean;
  /** This computer has its own setup and the account a copy: the person decides first. */
  needsChoice: boolean;
  problem: SyncProblem | null;
  /** The code of a copy this computer just started: shown once, until the person confirms. */
  newCode: string | null;
}

let snapshot: SyncSnapshot = {
  view: null,
  busy: false,
  needsChoice: false,
  problem: null,
  newCode: null,
};
const listeners = new Set<() => void>();

function update(patch: Partial<SyncSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function current(): SyncSnapshot {
  return snapshot;
}

/** What the runner needs from the window; set by [`useSettingsSyncRunner`]. */
interface Bridge {
  settings: () => Settings;
  apply: (change: (settings: Settings) => Settings) => void;
  reloadProfiles: () => void;
}

/**
 * The keys held at what this version made of another computer's value (see `HeldKeys`), per
 * account: a note belongs to the server and account it was made under and never applies to
 * another. Kept in the window's storage so a restart does not forget it. Every run the backend
 * hands the account's current value back and `takeDelivery` judges it again, so a note leaves when
 * a later version understands the value, the other computer changes or deletes it, or the key
 * is changed here.
 */
const HELD_STORE = "hangar.settingsSync.held";
/** The accounts whose notes are kept (the most recently used); older ones are forgotten. */
const MAX_HELD_ACCOUNTS = 8;

interface HeldAccount {
  scope: string;
  keys: Record<string, string>;
}

function readStore(): HeldAccount[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(HELD_STORE) ?? "null");
    const list: unknown =
      typeof raw === "object" && raw !== null ? Reflect.get(raw, "accounts") : null;
    if (!Array.isArray(list)) return [];
    const entries: unknown[] = list;
    const accounts: HeldAccount[] = [];
    for (const entry of entries) {
      if (typeof entry !== "object" || entry === null) continue;
      const scope: unknown = Reflect.get(entry, "scope");
      const stored: unknown = Reflect.get(entry, "keys");
      if (typeof scope !== "string" || typeof stored !== "object" || stored === null) continue;
      const keys: Record<string, string> = {};
      for (const [key, text] of Object.entries(stored)) {
        if (typeof text === "string") keys[key] = text;
      }
      accounts.push({ scope, keys });
    }
    return accounts;
  } catch {
    return [];
  }
}

function loadHeld(scope: string): HeldKeys {
  if (scope === "") return {};
  return readStore().find((account) => account.scope === scope)?.keys ?? {};
}

function saveHeld(scope: string, held: HeldKeys): void {
  if (scope === "") return;
  try {
    const others = readStore().filter((account) => account.scope !== scope);
    const accounts =
      Object.keys(held).length > 0 ? [{ scope, keys: { ...held } }, ...others] : others;
    localStorage.setItem(
      HELD_STORE,
      JSON.stringify({ accounts: accounts.slice(0, MAX_HELD_ACCOUNTS) }),
    );
  } catch {
    // Storage that cannot be written only means the note is lost at a restart.
  }
}

let bridge: Bridge | null = null;
let running: Promise<void> | null = null;
let runAgain = false;
let lastRunAt = 0;
let retryTimer: number | null = null;

function cancelRetry(): void {
  if (retryTimer !== null) window.clearTimeout(retryTimer);
  retryTimer = null;
}

/** Tries again after a problem that may pass, as the texts promise. */
function scheduleRetry(problem: SyncProblem): void {
  cancelRetry();
  const delay = retryDelayMs(problem);
  if (delay === null) return;
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void sync();
  }, delay);
}

/** Whether a sync would do anything: signed in, on, with a code, and not waiting for an answer. */
function isReady(state: SyncSnapshot): boolean {
  const view = state.view;
  return view !== null && view.available && view.enabled && !view.needsCode && !state.needsChoice;
}

/** A request came in while the last run was busy. */
function wantsAnother(): boolean {
  return runAgain;
}

/** One sync with the account's copy; a request while one runs makes it run once more. */
function sync(choice: "merge" | "account" | null = null): Promise<void> {
  if (bridge === null) return Promise.resolve();
  if (running !== null) {
    runAgain = true;
    return running;
  }
  cancelRetry();
  const task = (async () => {
    update({ busy: true });
    try {
      for (;;) {
        runAgain = false;
        await runOnce(choice);
        if (!wantsAnother() || !isReady(snapshot)) break;
        choice = null;
      }
    } finally {
      lastRunAt = Date.now();
      running = null;
      update({ busy: false });
    }
  })();
  running = task;
  return task;
}

async function runOnce(choice: "merge" | "account" | null): Promise<void> {
  const target = bridge;
  if (target === null) return;
  try {
    const scope = snapshot.view?.scope ?? "";
    const settings = target.settings();
    const marks = settingsMarks(settings);
    const plan = planRun(settings, loadHeld(scope));
    saveHeld(scope, plan.held);
    const answer = parseRunResult(
      await api.settingsSyncRun({
        settings: plan.send,
        knownKeys: SYNCED_KEYS,
        unreadableKeys: plan.unreadable,
        misreadKeys: plan.misread,
        choice,
      }),
    );
    if (answer === null) {
      update({ problem: { kind: "badResponse", detail: null } });
      return;
    }
    takeRun(answer, target, marks);
  } catch (error: unknown) {
    const problem = parseSyncProblem(error);
    update({ problem });
    scheduleRetry(problem);
    // A code that no longer opens the copy, or a sign-in that ended, changes what is offered.
    void refresh();
  }
}

function takeRun(answer: RunResult, target: Bridge, marks: Readonly<Record<string, string>>): void {
  if (answer.status === "needsChoice") {
    update({ view: answer.view, needsChoice: true, problem: null });
    return;
  }
  const scope = answer.view.scope;
  // What was changed here while the run was under way is newer than anything the account said.
  const current = target.settings();
  const delivery = takeDelivery(
    current,
    loadHeld(scope),
    answer.settings,
    changedSince(marks, current),
  );
  saveHeld(scope, delivery.held);
  if (delivery.apply.length > 0) {
    target.apply((settings) => applySyncChanges(settings, delivery.apply));
  }
  if (answer.profilesChanged) target.reloadProfiles();
  update({ view: answer.view, needsChoice: false, problem: null });
}

/** Asks the backend what it offers; hides everything while signed out. */
export async function refresh(): Promise<void> {
  try {
    const view = parseSyncView(await api.settingsSyncStatus());
    update({ view });
  } catch {
    update({ view: null });
  }
}

async function command<T>(
  task: () => Promise<T>,
  done: (value: T) => Partial<SyncSnapshot>,
): Promise<SyncProblem | null> {
  update({ busy: true, problem: null });
  try {
    const value = await task();
    update(done(value));
    return null;
  } catch (error: unknown) {
    const problem = parseSyncProblem(error);
    update({ problem });
    return problem;
  } finally {
    update({ busy: false });
  }
}

/** The answer to accepting or declining held-back profiles: a new view, maybe new profiles. */
function takePending(result: PendingResult | null): Partial<SyncSnapshot> {
  if (result === null) throw new Error("bad answer");
  if (result.profilesChanged) bridge?.reloadProfiles();
  return { view: result.view };
}

export const settingsSync = {
  /** Turns the sync on; a new code appears in `newCode`. */
  enable: async (): Promise<SyncProblem | null> => {
    const problem = await command(
      async () => {
        const result = parseEnableResult(await api.settingsSyncEnable());
        if (result === null) throw new Error("bad answer");
        return result;
      },
      (result) => ({ view: result.view, newCode: result.code, needsChoice: false }),
    );
    if (problem === null && isReady(snapshot)) void sync();
    return problem;
  },
  disable: () => {
    cancelRetry();
    return command(
      async () => parseSyncView(await api.settingsSyncDisable()),
      (view) => ({ view, newCode: null, needsChoice: false }),
    );
  },
  enterCode: async (code: string): Promise<SyncProblem | null> => {
    const problem = await command(
      async () => parseSyncView(await api.settingsSyncEnterCode(code)),
      (view) => ({ view }),
    );
    if (problem === null && isReady(snapshot)) void sync();
    return problem;
  },
  /** The code of this computer, for setting up another one. */
  showCode: async (): Promise<{ code: string } | { problem: SyncProblem }> => {
    try {
      return { code: await api.settingsSyncShowCode() };
    } catch (error: unknown) {
      return { problem: parseSyncProblem(error) };
    }
  },
  reset: () =>
    command(
      async () => parseSyncView(await api.settingsSyncReset()),
      (view) => ({ view, newCode: null, needsChoice: false }),
    ),
  /** Applies the profiles from another computer that waited for a yes. */
  acceptPending: (hash: string) =>
    command(async () => parsePendingResult(await api.settingsSyncAcceptPending(hash)), takePending),
  /** Keeps this computer's profiles; the same offer is not made again. */
  rejectPending: (hash: string) =>
    command(
      async () => parseSyncView(await api.settingsSyncRejectPending(hash)),
      (view) => ({ view }),
    ),
  choose: (choice: "merge" | "account"): Promise<void> => {
    update({ needsChoice: false });
    return sync(choice);
  },
  dismissCode: () => {
    update({ newCode: null });
  },
};

/** The sync state for the Account settings. */
export function useSettingsSync(): SyncSnapshot {
  return useSyncExternalStore(subscribe, current, current);
}

/**
 * Keeps this window's settings in step with the account's copy. Mounted once, in App: it asks
 * the backend what is on offer while signed in, then syncs at start, on focus (at most every five
 * minutes) and ten seconds after the portable settings or the profile list changed.
 * `touch` is anything that changes when profiles change; `reloadProfiles` rereads them after the
 * backend replaced `profiles.toml`.
 */
export function useSettingsSyncRunner(options: {
  settings: Settings;
  setSettings: (change: (settings: Settings) => Settings) => void;
  touch: unknown;
  reloadProfiles: () => void;
}): void {
  const { view } = useAccount();
  const signedIn = isSignedIn(view);
  const server = view?.baseUrl ?? null;
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    bridge = {
      settings: () => latest.current.settings,
      apply: (change) => {
        latest.current.setSettings(change);
      },
      reloadProfiles: () => {
        latest.current.reloadProfiles();
      },
    };
    return () => {
      bridge = null;
    };
  }, []);

  // What the backend offers depends on the account and the server.
  useEffect(() => {
    if (!signedIn) {
      cancelRetry();
      update({ view: null, needsChoice: false, problem: null, newCode: null });
      return;
    }
    void refresh();
  }, [signedIn, server]);

  const syncState = useSettingsSync();
  const active = isReady(syncState);
  const scope = syncState.view?.scope ?? "";

  // At start, and whenever the sync becomes ready.
  useEffect(() => {
    if (active) void sync();
  }, [active]);

  // On focus, at most every five minutes.
  useEffect(() => {
    if (!active) return;
    const onFocus = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastRunAt >= FOCUS_INTERVAL_MS) void sync();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [active]);

  // After a change: the portable settings as the backend gets them, or the profile list.
  const portable = canonical(planRun(options.settings, loadHeld(scope)).send);
  const sentBefore = useRef<string | null>(null);
  useEffect(() => {
    if (!active) {
      sentBefore.current = null;
      return;
    }
    // The first look only notes what is there; the start sync covers it.
    const before = sentBefore.current;
    sentBefore.current = portable;
    if (before === null || before === portable) return;
    const timer = window.setTimeout(() => {
      void sync();
    }, WRITE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [active, portable]);

  const touched = useRef(options.touch);
  useEffect(() => {
    if (!active) return;
    if (touched.current === options.touch) return;
    touched.current = options.touch;
    const timer = window.setTimeout(() => {
      void sync();
    }, WRITE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [active, options.touch]);
}
