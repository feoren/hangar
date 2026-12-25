// @vitest-environment happy-dom

// The Settings dialog's view of its settings (ADR 0041): only the essential ones until "Show all
// settings" is on, and a search that finds every setting and jumps to it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { NO_UPDATES } from "./programUpdates";
import { defaultSettings, type Settings } from "./settings";
import { trimmedInSimpleMode, type SettingId } from "./settingsCatalog";
import { FLASH_MS, SettingsDialog } from "./SettingsDialog";
import { SETTINGS_SECTIONS, type SettingsSection } from "./settingsSections";

// A machine on battery, so the power saving switch shows as well.
vi.mock("./usePower", async (original) => ({
  ...(await original<object>()),
  usePowerState: () => "battery",
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  localStorage.clear();
  vi.useRealTimers();
});

interface Open {
  settings?: Partial<Settings>;
  section?: SettingsSection;
  setting?: SettingId | null;
  onChange?: (patch: Partial<Settings>) => void;
}

function render({ settings = {}, section = "general", setting = null, onChange }: Open = {}) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <SettingsDialog
          initialSection={section}
          initialSetting={setting}
          settings={{ ...defaultSettings("en"), ...settings }}
          profiles={[]}
          versions={new Map()}
          badgeFor={() => ({ kind: "letters", text: "C", color: "#336699" })}
          fontSize={13}
          appearance="dark"
          theme="dark"
          update={{ kind: "idle" }}
          updateCheckedAt={null}
          version={null}
          programUpdates={{
            updates: NO_UPDATES,
            checking: false,
            error: null,
            checkedAt: null,
            checkNow: () => undefined,
            recheck: () => undefined,
          }}
          updateActions={{
            updating: new Set(),
            confirming: null,
            request: () => undefined,
            confirm: () => undefined,
            cancel: () => undefined,
          }}
          onInstall={() => undefined}
          onChange={onChange ?? (() => undefined)}
          driveReady={false}
          noteInstalled={false}
          onClearScrollbacks={() => Promise.resolve()}
          onOpenProfileFile={() => Promise.resolve()}
          onOpenHangarMd={() => Promise.resolve()}
          onReloadProfiles={() => Promise.resolve()}
          onProfiles={() => undefined}
          onFontSize={() => undefined}
          onResetLayout={() => undefined}
          onCheckUpdates={() => undefined}
          usageConsent={false}
          onUsageConsent={() => undefined}
          onOpenUsageInfo={() => undefined}
          closedHistory={{
            enabled: false,
            onEnabled: () => undefined,
            onClear: () => Promise.resolve(),
          }}
          resourceLimits={{
            limits: { cpuPercent: null, memoryMb: null },
            cpuSupported: true,
            memoryTotal: 32 * 1024 ** 3,
          }}
          onResourceLimits={() => undefined}
          onSkillTask={() => undefined}
          onClose={() => undefined}
        />
      </I18nContext.Provider>,
    );
  });
}

const rows = () =>
  Array.from(
    host.ownerDocument.querySelectorAll<HTMLElement>(".settings-panel [data-setting]"),
  ).map((element) => element.dataset.setting);
const tabs = () =>
  Array.from(host.ownerDocument.querySelectorAll('[role="tab"]')).map((tab) => tab.id);
const search = () => {
  const input = host.ownerDocument.querySelector<HTMLInputElement>(".settings-search");
  if (input === null) throw new Error("no search field");
  return input;
};
const showAll = () => {
  const input = host.ownerDocument.querySelector<HTMLInputElement>(".settings-show-all input");
  if (input === null) throw new Error("no show-all switch");
  return input;
};

function type(text: string) {
  const input = search();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string) {
  act(() => {
    search().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

describe("simple mode", () => {
  it("shows only the essential settings of a section, with what belongs to them", () => {
    render();
    // The scrollback's length and "Delete histories" sit below "Restore sessions".
    expect(rows()).toEqual([
      "language",
      "keepInTray",
      "restoreSessions",
      "scrollbackLines",
      "clearScrollbacks",
    ]);
    expect(host.ownerDocument.body.textContent).toContain(t("settings.simpleNote"));
  });

  it("lists only the sections with essential settings", () => {
    render();
    expect(tabs()).toEqual([
      "settings-tab-general",
      "settings-tab-appearance",
      "settings-tab-attention",
      "settings-tab-programs",
      "settings-tab-providers",
      "settings-tab-dictation",
      "settings-tab-updates",
    ]);
    expect(showAll().checked).toBe(false);
  });

  it("trims Providers to the local model servers and keeps the rest one switch away", () => {
    render({ section: "providers" });
    expect(rows()).not.toContain("providerKey");
    expect(rows()).not.toContain("modelSources");
    expect(host.ownerDocument.body.textContent).toContain(t("settings.simpleNote"));
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    render({ section: "providers", settings: { showAllSettings: true } });
    expect(rows()).toContain("providerKey");
    // The OpenRouter key and the row that leads to its page show as one group.
    const group = host.ownerDocument.querySelector('[data-setting="providerKey"]');
    expect(group?.textContent).toContain(t("providers.getKey", { provider: "OpenRouter" }));
  });

  it("shows a section without essential settings whole when opened directly", () => {
    render({ section: "security" });
    expect(tabs()).toContain("settings-tab-security");
    expect(rows()).toEqual(["warnMultilinePaste", "claims", "gate", "commandGuard"]);
    expect(host.ownerDocument.body.textContent).not.toContain(t("settings.simpleNote"));
  });

  it("shows what System shows with the appearance, and the accent only when jumped to", () => {
    // The pair belongs to "System" as the scrollback belongs to "Restore sessions".
    render({ section: "appearance" });
    expect(rows().slice(0, 3)).toEqual(["theme", "lightAppearance", "darkAppearance"]);
    expect(rows()).not.toContain("accent");
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    // "Accent color and more" in the sidebar's appearance menu opens Settings on the accent.
    render({ setting: "accent" });
    expect(rows()).toContain("accent");
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    // A fixed appearance has no pair to show.
    render({ section: "appearance", settings: { theme: "paper" } });
    expect(rows()).not.toContain("lightAppearance");
  });

  it("remembers the switch through the settings", () => {
    const onChange = vi.fn();
    render({ onChange });
    act(() => {
      showAll().click();
    });
    expect(onChange).toHaveBeenCalledWith({ showAllSettings: true });
  });
});

describe("all settings", () => {
  it("shows every row and every section", () => {
    render({ settings: { showAllSettings: true } });
    expect(rows()).toEqual(
      expect.arrayContaining([
        "language",
        "keepInTray",
        "restoreSessions",
        "showResources",
        "powerSaving",
        "dailyBudget",
        "morningReview",
        "usageStats",
        "keepClosed",
      ]),
    );
    expect(tabs()).toHaveLength(12);
    expect(host.ownerDocument.body.textContent).not.toContain(t("settings.simpleNote"));
  });
});

describe("every row of a trimmed section", () => {
  it("belongs to a catalog entry, so simple mode never hides it beyond the search's reach", () => {
    // Switches on, so the rows below them are on the page too.
    const on: Partial<Settings> = {
      showAllSettings: true,
      restoreSessions: true,
      secondBrain: true,
      chime: true,
      dictationEnabled: true,
    };
    const loose: string[] = [];
    for (const section of SETTINGS_SECTIONS.filter(trimmedInSimpleMode)) {
      act(() => {
        root.unmount();
      });
      root = createRoot(host);
      render({ section, settings: on });
      const blocks = host.ownerDocument.querySelectorAll<HTMLElement>(
        ".settings-panel .setting, .settings-panel .setting-group",
      );
      for (const block of blocks) {
        const anchored =
          block.closest("[data-setting]") !== null ||
          block.querySelector("[data-setting]") !== null;
        if (!anchored) loose.push(`${section}: ${block.textContent.slice(0, 60)}`);
      }
    }
    expect(loose).toEqual([]);
  });
});

describe("search", () => {
  it("lists matching settings and sections in place of the section", () => {
    render();
    type("cursor");
    const options = host.ownerDocument.querySelectorAll('[role="option"]');
    expect(options.length).toBeGreaterThan(0);
    expect(options[0]?.textContent).toContain(t("settings.cursor"));
    expect(search().getAttribute("aria-activedescendant")).toBe(options[0]?.id);
    expect(host.ownerDocument.querySelector('[role="tabpanel"]')).toBeNull();
  });

  it("says so when nothing matches", () => {
    render();
    type("qqqxqqq");
    expect(host.ownerDocument.body.textContent).toContain(t("settings.searchNone"));
  });

  it("jumps to a hidden setting, shows it and lights it up", () => {
    render();
    type("cursor");
    press("Enter");
    expect(search().value).toBe("");
    expect(host.ownerDocument.querySelector('[role="tab"][aria-selected="true"]')?.id).toBe(
      "settings-tab-appearance",
    );
    const row = host.ownerDocument.querySelector('[data-setting="cursor"]');
    expect(row).not.toBeNull();
    expect(row?.classList.contains("setting-flash")).toBe(true);
    act(() => {
      vi.advanceTimersByTime(FLASH_MS);
    });
    expect(row?.classList.contains("setting-flash")).toBe(false);
  });

  it("moves through the hits with the arrows", () => {
    render();
    type("update");
    const options = Array.from(host.ownerDocument.querySelectorAll('[role="option"]'));
    expect(options.length).toBeGreaterThan(1);
    press("ArrowDown");
    expect(search().getAttribute("aria-activedescendant")).toBe(options[1]?.id);
    press("ArrowUp");
    expect(search().getAttribute("aria-activedescendant")).toBe(options[0]?.id);
  });

  it("empties on the first Escape and leaves the second to the dialog", () => {
    render();
    type("cursor");
    press("Escape");
    expect(search().value).toBe("");
    expect(host.ownerDocument.querySelector('[role="tabpanel"]')).not.toBeNull();
  });
});

describe("opening on a setting", () => {
  it("opens its section and lights it up", () => {
    render({ setting: "chimeVolume" });
    expect(host.ownerDocument.querySelector('[role="tab"][aria-selected="true"]')?.id).toBe(
      "settings-tab-attention",
    );
    expect(
      host.ownerDocument
        .querySelector('[data-setting="chimeVolume"]')
        ?.classList.contains("setting-flash"),
    ).toBe(true);
  });

  it("falls back to the setting it sits under when its row is not on the page", () => {
    // The chime is off, so its volume is not on the page; the chime row lights up instead.
    render({ setting: "chimeVolume", settings: { chime: false } });
    expect(host.ownerDocument.querySelector('[data-setting="chimeVolume"]')).toBeNull();
    expect(
      host.ownerDocument
        .querySelector('[data-setting="chime"]')
        ?.classList.contains("setting-flash"),
    ).toBe(true);
  });
});
