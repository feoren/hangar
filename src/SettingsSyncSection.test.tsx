// @vitest-environment happy-dom

// Settings, Account: the settings sync switch. Hidden unless the server offers it; a new code is
// shown once; a new computer is asked for the code; a computer with its own setup is asked what
// counts. The store and the clipboard are stubbed.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { SyncProblem, SyncView } from "./settingsSync";

const mocks = vi.hoisted(() => {
  const state: {
    snapshot: {
      view: SyncView | null;
      busy: boolean;
      needsChoice: boolean;
      problem: SyncProblem | null;
      newCode: string | null;
    };
    calls: string[];
    refreshes: number;
    enterResult: SyncProblem | null;
  } = {
    snapshot: { view: null, busy: false, needsChoice: false, problem: null, newCode: null },
    calls: [],
    refreshes: 0,
    enterResult: null,
  };
  return state;
});

vi.mock("./useSettingsSync", () => ({
  useSettingsSync: () => mocks.snapshot,
  refresh: () => {
    mocks.refreshes += 1;
    return Promise.resolve();
  },
  settingsSync: {
    enable: () => {
      mocks.calls.push("enable");
      return Promise.resolve(null);
    },
    disable: () => {
      mocks.calls.push("disable");
      return Promise.resolve(null);
    },
    enterCode: (code: string) => {
      mocks.calls.push(`enterCode:${code}`);
      return Promise.resolve(mocks.enterResult);
    },
    showCode: () => Promise.resolve({ code: "SABC-DEFG" }),
    acceptPending: (hash: string) => {
      mocks.calls.push(`accept:${hash}`);
      return Promise.resolve(null);
    },
    rejectPending: (hash: string) => {
      mocks.calls.push(`reject:${hash}`);
      return Promise.resolve(null);
    },
    reset: () => {
      mocks.calls.push("reset");
      return Promise.resolve(null);
    },
    choose: (choice: string) => {
      mocks.calls.push(`choose:${choice}`);
      return Promise.resolve();
    },
    dismissCode: () => {
      mocks.calls.push("dismissCode");
    },
  },
}));

vi.mock("./clipboard", () => ({ writeClipboard: () => Promise.resolve() }));

import { SettingsSyncSection } from "./SettingsSyncSection";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

const ON: SyncView = {
  available: true,
  scope: "s#1",
  enabled: true,
  hasKey: true,
  needsCode: false,
  lastSyncAt: 1_700_000_000_000,
  pendingProfiles: [],
  pendingHash: null,
  refusedAgents: [],
  profilesTooLarge: false,
};
const OFF: SyncView = { ...ON, enabled: false, lastSyncAt: null };

beforeEach(() => {
  mocks.snapshot = { view: null, busy: false, needsChoice: false, problem: null, newCode: null };
  mocks.calls = [];
  mocks.refreshes = 0;
  mocks.enterResult = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

function render(patch: Partial<typeof mocks.snapshot>) {
  mocks.snapshot = { ...mocks.snapshot, ...patch };
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <SettingsSyncSection />
      </I18nContext.Provider>,
    );
  });
}

const button = (text: string) =>
  [...host.querySelectorAll("button")].find((element) => element.textContent === text);

function type(input: HTMLInputElement | null, value: string) {
  if (input === null) throw new Error("no field");
  act(() => {
    // React tracks the value itself; only the prototype's setter makes it see the change.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter !== undefined) Reflect.apply(setter, input, [value]);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("SettingsSyncSection", () => {
  it("shows nothing while the server's offer is unknown, missing or signed out", () => {
    render({ view: null });
    expect(host.textContent).toBe("");
    render({ view: { ...OFF, available: false } });
    expect(host.textContent).toBe("");
  });

  it("offers one switch while off, with no further controls", () => {
    render({ view: OFF });
    expect(host.textContent).toContain(t("sync.title"));
    const toggle = host.querySelector<HTMLInputElement>(
      'input[role="switch"], input[type="checkbox"]',
    );
    expect(toggle?.checked).toBe(false);
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("turns the sync on and off through the switch", () => {
    render({ view: OFF });
    const toggle = host.querySelector<HTMLInputElement>(
      'input[type="checkbox"], input[role="switch"]',
    );
    act(() => {
      toggle?.click();
    });
    expect(mocks.calls).toEqual(["enable"]);
    render({ view: ON });
    act(() => {
      host.querySelector<HTMLInputElement>('input[type="checkbox"], input[role="switch"]')?.click();
    });
    expect(mocks.calls).toEqual(["enable", "disable"]);
  });

  it("shows a new code once, with a note to write it down", () => {
    render({ view: ON, newCode: "SABC-DEFG-HJKM-NPQR-STVW-XYZ0-1234-5678" });
    expect(host.querySelector("output.sync-code")?.textContent).toBe(
      "SABC-DEFG-HJKM-NPQR-STVW-XYZ0-1234-5678",
    );
    expect(host.textContent).toContain(t("sync.codeHelp"));
    // The last sync line waits until the code was confirmed.
    expect(button(t("sync.reset"))).toBeUndefined();
    act(() => {
      button(t("sync.codeDone"))?.click();
    });
    expect(mocks.calls).toEqual(["dismissCode"]);
  });

  it("asks a new computer for the code and sends what was typed", async () => {
    render({ view: { ...ON, hasKey: false, needsCode: true } });
    const input = host.querySelector<HTMLInputElement>("#sync-code-input");
    expect(input).not.toBeNull();
    expect(button(t("sync.join"))?.hasAttribute("disabled")).toBe(true);
    type(input, "sabc-defg");
    await act(async () => {
      host
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(mocks.calls).toEqual(["enterCode:sabc-defg"]);
  });

  it("says why a code was refused, once, at the field", () => {
    render({
      view: { ...ON, hasKey: false, needsCode: true },
      problem: { kind: "wrongCode", detail: null },
    });
    const alerts = host.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toBe(t("sync.error.wrongCode"));
    expect(host.querySelector("form")?.contains(alerts[0] ?? null)).toBe(true);
  });

  it("asks again when the Account settings open, and on focus while it is not on offer", () => {
    render({ view: null });
    expect(mocks.refreshes).toBe(1);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(mocks.refreshes).toBe(2);
    render({ view: ON });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(mocks.refreshes).toBe(2);
  });

  it("says when profiles of another computer were too large to show", () => {
    render({ view: { ...ON, profilesTooLarge: true } });
    expect(host.textContent).toContain(t("sync.profilesTooLarge"));
    render({ view: ON });
    expect(host.textContent).not.toContain(t("sync.profilesTooLarge"));
  });

  it("shows what a changed profile will start and asks before it is used", () => {
    render({
      view: {
        ...ON,
        pendingHash: "h1",
        pendingProfiles: [
          {
            name: "Tool",
            isNew: false,
            toml: null,
            keys: [{ key: "cwd", old: null, new: '"/somewhere"' }],
          },
          {
            name: "Other",
            isNew: false,
            toml: null,
            keys: [
              { key: "command", old: '"a"', new: '"b"' },
              { key: "env", old: null, new: '{ ANTHROPIC_BASE_URL = "https://example.invalid" }' },
            ],
          },
          { name: "Fresh", isNew: true, toml: 'command = "fresh"\nargs = ["--x"]', keys: [] },
        ],
        refusedAgents: ["helper"],
      },
    });
    expect(host.textContent).toContain(t("sync.pendingTitle", { names: "Tool, Other, Fresh" }));
    const items = [...host.querySelectorAll(".sync-commands li")];
    expect(items).toHaveLength(3);
    expect(items[0]?.textContent).toContain(t("sync.pendingChanged", { fields: "cwd" }));
    expect(items[0]?.textContent).toContain('"/somewhere"');
    // A key that was not set before has no "before" line.
    expect(items[0]?.textContent).not.toContain(t("sync.pendingWas"));
    expect(items[1]?.textContent).toContain(t("sync.pendingChanged", { fields: "command, env" }));
    expect(items[1]?.textContent).toContain(t("sync.pendingWas"));
    expect(items[1]?.textContent).toContain("ANTHROPIC_BASE_URL");
    expect(items[2]?.textContent).toContain(t("sync.pendingNew"));
    expect(items[2]?.querySelector("pre")?.textContent).toBe('command = "fresh"\nargs = ["--x"]');
    expect(host.textContent).toContain(t("sync.refusedAgents", { names: "helper" }));
    act(() => {
      button(t("sync.pendingAccept"))?.click();
    });
    act(() => {
      button(t("sync.pendingReject"))?.click();
    });
    expect(mocks.calls).toEqual(["accept:h1", "reject:h1"]);
  });

  it("asks what counts when both sides have settings, merging first", () => {
    render({ view: ON, needsChoice: true });
    const labels = [...host.querySelectorAll(".sync-block button")].map((b) => b.textContent);
    expect(labels).toEqual([t("sync.choiceMerge"), t("sync.choiceAccount")]);
    expect(host.querySelector(".primary-button")?.textContent).toBe(t("sync.choiceMerge"));
    act(() => {
      button(t("sync.choiceAccount"))?.click();
    });
    expect(mocks.calls).toEqual(["choose:account"]);
  });

  it("shows when it last synced and can show the code again", async () => {
    render({ view: ON });
    expect(host.textContent).toContain(t("sync.last", { time: "" }).replace(/\s*$/, ""));
    await act(async () => {
      button(t("sync.showCode"))?.click();
      await Promise.resolve();
    });
    expect(host.querySelector("output.sync-code")?.textContent).toBe("SABC-DEFG");
    expect(button(t("sync.hideCode"))).toBeDefined();
  });

  it("says it has not synced yet", () => {
    render({ view: { ...ON, lastSyncAt: null } });
    expect(host.textContent).toContain(t("sync.never"));
  });

  it("asks before it resets, and resets only after the confirmation", () => {
    render({ view: ON });
    act(() => {
      button(t("sync.reset"))?.click();
    });
    expect(host.textContent).toContain(t("sync.resetAsk"));
    expect(mocks.calls).toEqual([]);
    act(() => {
      button(t("common.cancel"))?.click();
    });
    expect(host.textContent).not.toContain(t("sync.resetAsk"));
    act(() => {
      button(t("sync.reset"))?.click();
    });
    act(() => {
      button(t("sync.resetConfirm"))?.click();
    });
    expect(mocks.calls).toEqual(["reset"]);
  });

  it("shows a problem of the last sync", () => {
    render({ view: ON, problem: { kind: "network", detail: null } });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("sync.error.network"));
  });

  it("says why the sync is off while the switch is off, once and outside the closed part", () => {
    for (const kind of ["resetElsewhere", "keychain"] as const) {
      render({ view: OFF, problem: { kind, detail: null } });
      const alerts = host.querySelectorAll('[role="alert"]');
      expect(alerts, kind).toHaveLength(1);
      expect(alerts[0]?.textContent).toBe(t(`sync.error.${kind}`));
      expect(alerts[0]?.closest(".sync-body")).toBeNull();
    }
    render({ view: OFF, problem: null });
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
  });

  it("shows a problem only once while the switch is on", () => {
    render({ view: ON, problem: { kind: "resetElsewhere", detail: null } });
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')?.closest(".sync-body")).not.toBeNull();
  });
});
