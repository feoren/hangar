// @vitest-environment happy-dom

// The settings sync runner: it tries again after a problem that may pass (the texts promise it),
// when the server said how long, then that long, and not at all after a problem waiting cannot
// mend. The account store and the backend are stubbed; time is faked.

import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountView } from "./account";
import { defaultSettings, type Settings } from "./settings";

const mocks = vi.hoisted(() => {
  const state: {
    runs: number;
    failures: unknown[];
    /** What the next runs report as changed settings, one entry per run. */
    changes: { key: string; value: string | null }[][];
    inputs: { unreadableKeys: string[]; misreadKeys: string[]; settings: unknown[] }[];
    /** The account the backend names in its views. */
    scope: string;
    /** How many times the runner handed settings to the window. */
    applied: number;
    /** Runs while the backend "works": a change made in the window meanwhile. */
    during: (() => void) | null;
  } = { runs: 0, failures: [], changes: [], inputs: [], scope: "s#1", applied: 0, during: null };
  return state;
});

const viewOf = () => ({
  available: true,
  scope: mocks.scope,
  enabled: true,
  hasKey: true,
  needsCode: false,
  lastSyncAt: null,
  pendingProfiles: [],
  refusedAgents: [],
  profilesTooLarge: false,
});

vi.mock("./api", () => ({
  api: {
    settingsSyncStatus: () => Promise.resolve(viewOf()),
    settingsSyncRun: (input: (typeof mocks.inputs)[number]) => {
      mocks.runs += 1;
      mocks.inputs.push(input);
      mocks.during?.();
      mocks.during = null;
      const failure = mocks.failures.shift();
      // The command rejects with `{ kind, detail }`, not with an Error.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      if (failure !== undefined) return Promise.reject(failure);
      return Promise.resolve({
        status: "synced",
        settings: mocks.changes.shift() ?? [],
        profilesChanged: false,
        agentsChanged: 0,
        view: viewOf(),
      });
    },
  },
}));

const signedIn: AccountView = {
  baseUrl: "https://hangar.example.com/api/v1",
  official: true,
  devicesUrl: "https://hangar.example.com/devices",
  state: { kind: "signedIn", user: null },
  otherSignIns: [],
  revision: 1,
};

vi.mock("./useAccount", () => ({
  useAccount: () => ({
    view: signedIn,
    unavailable: false,
    projects: null,
    projectsError: null,
    loadingProjects: false,
    avatar: null,
  }),
}));

import { refresh, useSettingsSyncRunner } from "./useSettingsSync";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const seen: { settings: Settings; set: (change: (settings: Settings) => Settings) => void } = {
  settings: defaultSettings("en"),
  set: () => undefined,
};

function Runner() {
  const [settings, setSettings] = useState(seen.settings);
  useEffect(() => {
    seen.settings = settings;
    seen.set = setSettings;
  }, [settings]);
  useSettingsSyncRunner({
    settings,
    setSettings: (change) => {
      mocks.applied += 1;
      setSettings(change);
    },
    touch: null,
    reloadProfiles: () => undefined,
  });
  return null;
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.runs = 0;
  mocks.failures = [];
  mocks.changes = [];
  mocks.inputs = [];
  mocks.scope = "s#1";
  mocks.applied = 0;
  mocks.during = null;
  seen.settings = defaultSettings("en");
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
});

async function start() {
  await act(async () => {
    root.render(<Runner />);
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("the runner's second try", () => {
  it("tries again after a network problem, not before", async () => {
    mocks.failures = [{ kind: "network", detail: null }];
    await start();
    expect(mocks.runs).toBe(1);
    await wait(60_000);
    expect(mocks.runs).toBe(1);
    await wait(5 * 60_000);
    expect(mocks.runs).toBe(2);
  });

  it("waits as long as the server said", async () => {
    mocks.failures = [{ kind: "rateLimited", detail: "3600" }];
    await start();
    await wait(3_599_000);
    expect(mocks.runs).toBe(1);
    await wait(2_000);
    expect(mocks.runs).toBe(2);
  });

  it("never waits longer than a day", async () => {
    mocks.failures = [{ kind: "rateLimited", detail: "99999999" }];
    await start();
    await wait(24 * 60 * 60 * 1000 + 1000);
    expect(mocks.runs).toBe(2);
  });

  it("does not try again after a problem that waiting will not mend", async () => {
    mocks.failures = [{ kind: "wrongCode", detail: null }];
    await start();
    await wait(48 * 60 * 60 * 1000);
    expect(mocks.runs).toBe(1);
  });
});

describe("a value this version does not understand", () => {
  async function focusAgain() {
    await wait(6 * 60_000);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  it("is reported as misread on every later run, applied once and never sent", async () => {
    // A number outside its limits is pulled in; the cut value must not replace the original.
    const unknown = [{ key: "quietSeconds", value: "99999999" }];
    mocks.changes = [unknown, unknown, unknown];
    await start();
    expect(mocks.inputs[0]?.misreadKeys).toEqual([]);
    await focusAgain();
    await focusAgain();
    expect(mocks.runs).toBe(3);
    expect(mocks.inputs[1]?.misreadKeys).toEqual(["quietSeconds"]);
    expect(mocks.inputs[2]?.misreadKeys).toEqual(["quietSeconds"]);
    expect(mocks.inputs[2]?.settings).toEqual([]);
    expect(mocks.applied).toBe(1);
    // The sync does not go on by itself: three runs for three triggers.
    await wait(60 * 60_000);
    expect(mocks.runs).toBe(3);
  });

  it("is let go once the account's value is understood", async () => {
    mocks.changes = [
      [{ key: "quietSeconds", value: "99999999" }],
      [{ key: "quietSeconds", value: "9" }],
    ];
    await start();
    await focusAgain();
    await focusAgain();
    expect(mocks.inputs[1]?.misreadKeys).toEqual(["quietSeconds"]);
    expect(mocks.inputs[2]?.misreadKeys).toEqual([]);
    expect(seen.settings.quietSeconds).toBe(9);
  });

  it("is not used for another account, and is still there when the first one comes back", async () => {
    mocks.changes = [[{ key: "quietSeconds", value: "99999999" }]];
    await start();
    await focusAgain();
    expect(mocks.inputs.at(-1)?.misreadKeys).toEqual(["quietSeconds"]);
    for (const scope of ["s#2", "s#1"]) {
      mocks.scope = scope;
      await act(async () => {
        await refresh();
      });
      await focusAgain();
    }
    // The other account has no note: the cut value counts as this computer's own there.
    expect(
      mocks.inputs.some((input) => input.misreadKeys.length === 0 && input.settings.length > 0),
    ).toBe(true);
    expect(mocks.inputs.at(-1)?.misreadKeys).toEqual(["quietSeconds"]);
  });

  it("remembers only a few accounts", async () => {
    mocks.changes = [[{ key: "quietSeconds", value: "99999999" }]];
    await start();
    for (let index = 2; index < 14; index += 1) {
      mocks.scope = `s#${String(index)}`;
      await act(async () => {
        await refresh();
      });
      seen.settings = { ...seen.settings, quietSeconds: 1 };
      mocks.changes = [[{ key: "quietSeconds", value: "99999999" }]];
      await focusAgain();
    }
    const stored: unknown = JSON.parse(localStorage.getItem("hangar.settingsSync.held") ?? "{}");
    const accounts: unknown = Reflect.get(Object(stored), "accounts");
    const count = Array.isArray(accounts) ? accounts.length : -1;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(8);
  });

  it("does not overwrite what was changed here while the run was under way", async () => {
    // The account says 30 (an older value); meanwhile this window changes the setting to 7.
    mocks.changes = [[{ key: "quietSeconds", value: "30" }]];
    mocks.during = () => {
      seen.set((settings) => ({ ...settings, quietSeconds: 7 }));
    };
    await start();
    expect(seen.settings.quietSeconds).toBe(7);
  });
});
