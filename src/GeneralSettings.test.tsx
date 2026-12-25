// @vitest-environment happy-dom

// General: the language, what happens on close, and performance and costs. Settings that only
// matter while another one is on show only then, instead of greyed out.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GeneralSettings, type ClosedHistory } from "./GeneralSettings";
import { createTranslator, I18nContext } from "./i18n";
import { defaultSettings, type Settings } from "./settings";
import type { LimitsView } from "./resourceLimits";
import type { UsageConsent } from "./usageStats";

// A machine on battery, so the power saving switch shows as well.
vi.mock("./usePower", () => ({ usePowerState: () => "battery" }));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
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

interface Usage {
  consent?: UsageConsent | undefined;
  onConsent?: (enabled: boolean) => void;
  onOpenInfo?: () => void;
}

function render(
  changes: Partial<Settings> = {},
  onChange: (patch: Partial<Settings>) => void = () => undefined,
  onClearScrollbacks: () => Promise<void> = () => Promise.resolve(),
  usage: Usage = {},
  closed: Partial<ClosedHistory> = {},
  noteInstalled = false,
  limits?: LimitsView,
) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <GeneralSettings
          settings={{ ...defaultSettings("en"), ...changes }}
          onChange={onChange}
          onClearScrollbacks={onClearScrollbacks}
          usageConsent={"consent" in usage ? usage.consent : null}
          onUsageConsent={usage.onConsent ?? (() => undefined)}
          onOpenUsageInfo={usage.onOpenInfo ?? (() => undefined)}
          closedHistory={{
            enabled: "enabled" in closed ? closed.enabled : true,
            onEnabled: closed.onEnabled ?? (() => undefined),
            onClear: closed.onClear ?? (() => Promise.resolve()),
          }}
          resourceLimits={limits}
          onResourceLimits={() => undefined}
          noteInstalled={noteInstalled}
        />
      </I18nContext.Provider>,
    );
  });
}

/** The switch a row with this label carries. */
function switchFor(label: string): HTMLInputElement | null {
  const name = [...host.querySelectorAll(".setting-label")].find(
    (element) => element.textContent === label,
  );
  if (name === undefined) return null;
  return host.querySelector<HTMLInputElement>(`input[role="switch"][aria-labelledby="${name.id}"]`);
}

function groupTitles(): string[] {
  return [...host.querySelectorAll(".setting-group-title")].map((h) => h.textContent);
}

describe("GeneralSettings", () => {
  it("groups the settings under 'When closing', 'Performance and costs' and 'Privacy'", () => {
    render();
    expect(groupTitles()).toEqual([
      t("settings.groupOnClose"),
      t("settings.groupPerformance"),
      t("settings.groupPrivacy"),
    ]);
    expect(host.querySelector("#settings-language")).not.toBeNull();
  });

  it("offers the CPU limit only where the computer has one, the memory limit always", () => {
    const view: LimitsView = {
      limits: { cpuPercent: null, memoryMb: null },
      cpuSupported: true,
      memoryTotal: null,
    };
    const shown = () =>
      [...host.querySelectorAll<HTMLElement>("[data-setting]")].map((row) => row.dataset.setting);
    render({}, undefined, undefined, undefined, undefined, undefined, view);
    expect(shown()).toEqual(expect.arrayContaining(["cpuLimit", "memoryLimit"]));
    render({}, undefined, undefined, undefined, undefined, undefined, {
      ...view,
      cpuSupported: false,
    });
    expect(shown()).toContain("memoryLimit");
    expect(shown()).not.toContain("cpuLimit");
    render();
    expect(shown()).not.toContain("memoryLimit");
  });

  it("shows the history length and its delete button only while sessions are restored", () => {
    render({ restoreSessions: false });
    expect(switchFor(t("settings.restoreSessions"))?.checked).toBe(false);
    expect(host.querySelector("#scrollback-lines")).toBeNull();
    expect(host.textContent).not.toContain(t("settings.clearScrollbacks"));

    render({ restoreSessions: true });
    expect(host.querySelector("#scrollback-lines")).not.toBeNull();
    expect(host.textContent).toContain(t("settings.clearScrollbacks"));
  });

  it("says in the restore help that the history is unencrypted and can hold passwords", () => {
    expect(t("settings.restoreSessionsHelp")).toContain("unencrypted");
    expect(t("settings.restoreSessionsHelp")).toContain("passwords");
  });

  it("asks in place before deleting the histories and reports the result", async () => {
    const clear = vi.fn(() => Promise.resolve());
    render({ restoreSessions: true }, undefined, clear);
    const button = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === t("settings.clearScrollbacks"),
    );
    act(() => {
      button?.click();
    });
    expect(host.textContent).toContain(t("settings.clearConfirm"));
    expect(document.activeElement?.textContent).toBe(t("common.cancel"));
    const yes = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === t("settings.clearYes"),
    );
    await act(async () => {
      yes?.click();
      await Promise.resolve();
    });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      t("settings.clearScrollbacksDone"),
    );
  });

  it("gives the focus back to the delete button when the question is cancelled", async () => {
    render({ restoreSessions: true });
    const findButton = (text: string) =>
      [...host.querySelectorAll("button")].find((element) => element.textContent === text);
    act(() => {
      findButton(t("settings.clearScrollbacks"))?.click();
    });
    act(() => {
      findButton(t("common.cancel"))?.click();
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(host.textContent).not.toContain(t("settings.clearConfirm"));
    expect(document.activeElement).toBe(findButton(t("settings.clearScrollbacks")));
  });

  it("keeps the history of closed sessions by default, with its own delete button", async () => {
    const onEnabled = vi.fn();
    const onClear = vi.fn(() => Promise.resolve());
    render({}, undefined, undefined, {}, { enabled: true, onEnabled, onClear });
    expect(switchFor(t("settings.keepClosed"))?.checked).toBe(true);
    const button = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === t("settings.clearClosed"),
    );
    act(() => {
      button?.click();
    });
    expect(host.textContent).toContain(t("settings.clearClosedConfirm"));
    const yes = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === t("settings.clearYes"),
    );
    await act(async () => {
      yes?.click();
      await Promise.resolve();
    });
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain(t("settings.clearClosedDone"));
    act(() => {
      switchFor(t("settings.keepClosed"))?.click();
    });
    expect(onEnabled).toHaveBeenCalledWith(false);
  });

  it("hides the delete button while closed sessions are not kept and waits for the answer", () => {
    render({}, undefined, undefined, {}, { enabled: false });
    expect(switchFor(t("settings.keepClosed"))?.checked).toBe(false);
    expect(host.textContent).not.toContain(t("settings.clearClosed"));
    render({}, undefined, undefined, {}, { enabled: undefined });
    expect(switchFor(t("settings.keepClosed"))?.disabled).toBe(true);
  });

  it("saves a switch at once", () => {
    const onChange = vi.fn();
    render({ keepInTray: false }, onChange);
    act(() => {
      switchFor(t("settings.keepInTray"))?.click();
    });
    expect(onChange).toHaveBeenCalledWith({ keepInTray: true });
  });

  it("offers resources and power saving under performance", () => {
    render();
    expect(switchFor(t("settings.showResources"))).not.toBeNull();
    expect(switchFor(t("settings.powerSaving"))).not.toBeNull();
  });

  it("offers the early warning only with a budget, at 80 % unless chosen otherwise", () => {
    render({ dailyBudget: null });
    expect(host.querySelector("#daily-budget")).not.toBeNull();
    expect(host.querySelector("#budget-early")).toBeNull();
    render({ dailyBudget: 10 });
    expect(host.querySelector<HTMLSelectElement>("#budget-early")?.value).toBe("80");
    render({ dailyBudget: 10, budgetEarlyPercent: null });
    expect(host.querySelector<HTMLSelectElement>("#budget-early")?.value).toBe("off");
  });

  it("shows a stored cost hint per session in its own field, without anything below it", () => {
    render({ sessionCostLimit: 5 });
    const field = host.querySelector<HTMLInputElement>("#session-cost-limit");
    expect(field?.value).toBe("5");
    // The daily budget keeps its own field; the hint has no early warning below it.
    expect(host.querySelector("#daily-budget")).not.toBeNull();
    expect(host.querySelector("#budget-early")).toBeNull();
  });

  it("offers the cost hint per session off, and passes a typed amount on", () => {
    const patches: Partial<Settings>[] = [];
    render({}, (patch) => patches.push(patch));
    const input = host.querySelector<HTMLInputElement>("#session-cost-limit");
    expect(input?.value).toBe("");
    expect(input?.placeholder).toBe(t("costs.sessionLimitNone"));
    act(() => {
      if (input === null) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "$7,5",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(patches).toEqual([{ sessionCostLimit: 7.5 }]);
  });

  it("lists a stored share that is not one of the choices, so it never reads as off", () => {
    render({ dailyBudget: 10, budgetEarlyPercent: 65 });
    expect(host.querySelector<HTMLSelectElement>("#budget-early")?.value).toBe("65");
  });

  it("offers the morning summary, on by default", () => {
    render();
    expect(switchFor(t("morning.setting"))?.checked).toBe(true);
    render({ morningReview: false });
    expect(switchFor(t("morning.setting"))?.checked).toBe(false);
  });

  it("shows the usage statistics off until the person said yes", () => {
    render({}, undefined, undefined, { consent: null });
    expect(switchFor(t("usage.setting"))?.checked).toBe(false);
    render({}, undefined, undefined, { consent: false });
    expect(switchFor(t("usage.setting"))?.checked).toBe(false);
    render({}, undefined, undefined, { consent: true });
    expect(switchFor(t("usage.setting"))?.checked).toBe(true);
    // While the answer is being read, the switch waits instead of guessing.
    render({}, undefined, undefined, { consent: undefined });
    expect(switchFor(t("usage.setting"))?.disabled).toBe(true);
  });

  it("turns the usage statistics on and off with the switch", () => {
    const onConsent = vi.fn();
    render({}, undefined, undefined, { consent: null, onConsent });
    act(() => {
      switchFor(t("usage.setting"))?.click();
    });
    expect(onConsent).toHaveBeenLastCalledWith(true);
    render({}, undefined, undefined, { consent: true, onConsent });
    act(() => {
      switchFor(t("usage.setting"))?.click();
    });
    expect(onConsent).toHaveBeenLastCalledWith(false);
  });

  it("links the usage statistics to the list of what is sent, without toggling", () => {
    const onConsent = vi.fn();
    const onOpenInfo = vi.fn();
    render({}, undefined, undefined, { consent: false, onConsent, onOpenInfo });
    const link = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === t("usage.whatIsSent"),
    );
    act(() => {
      link?.click();
    });
    expect(onOpenInfo).toHaveBeenCalledTimes(1);
    expect(onConsent).not.toHaveBeenCalled();
    expect(t("usage.settingHelp")).toContain("No project or person names, paths or content");
  });

  it("leaves the paste question and the sub-agent switches to their own sections", () => {
    render();
    expect(switchFor(t("settings.warnMultilinePaste"))).toBeNull();
    expect(switchFor(t("settings.claims"))).toBeNull();
    expect(switchFor(t("settings.subAgentExcerpts"))).toBeNull();
    expect(switchFor(t("settings.crewColumn"))).toBeNull();
  });
});

// The notes settings (ADR 0037) only while Hangar Note is installed: without it they would do
// nothing. "Open notes in" hides while the notes panel is hidden, and keeps its value.
describe("GeneralSettings notes", () => {
  const notes = (changes: Partial<Settings>, installed: boolean, onChange = vi.fn()) => {
    render(changes, onChange, undefined, {}, {}, installed);
    return onChange;
  };

  it("shows the notes group only while Hangar Note is installed", () => {
    notes({}, false);
    expect(groupTitles()).not.toContain(t("settings.notesGroup"));
    notes({}, true);
    expect(groupTitles()).toContain(t("settings.notesGroup"));
    expect(host.textContent).toContain(t("settings.notesOpenIn"));
    expect(switchFor(t("settings.notesHide"))).not.toBeNull();
  });

  it("changes where notes open and hides the panel", () => {
    const onChange = notes({}, true);
    const hangar = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(
      (radio) => radio.value === "hangar",
    );
    act(() => {
      hangar?.click();
    });
    expect(onChange).toHaveBeenCalledWith({ notesOpenIn: "hangar" });
    act(() => {
      switchFor(t("settings.notesHide"))?.click();
    });
    expect(onChange).toHaveBeenCalledWith({ notesPanelHidden: true });
  });

  it("hides Open notes in while the panel is hidden and keeps its value", () => {
    const onChange = notes({ notesPanelHidden: true, notesOpenIn: "hangar" }, true);
    expect(host.textContent).not.toContain(t("settings.notesOpenIn"));
    act(() => {
      switchFor(t("settings.notesHide"))?.click();
    });
    expect(onChange).toHaveBeenCalledWith({ notesPanelHidden: false });
    expect(onChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ notesOpenIn: "hangarNote" }),
    );
    notes({ notesPanelHidden: false, notesOpenIn: "hangar" }, true);
    const checked = host.querySelector<HTMLInputElement>('input[type="radio"]:checked');
    expect(checked?.value).toBe("hangar");
  });
});
