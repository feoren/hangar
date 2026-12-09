// @vitest-environment happy-dom

// Choosing an appearance: the tiles in Settings, the pair while "System" is chosen, the accent
// dots, and the sidebar's quick menu.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APPEARANCE_SETTINGS, type Appearance, type AppearanceSetting } from "./appearance";
import { AppearanceQuickMenu } from "./AppearanceQuickMenu";
import { AppearanceSettings } from "./AppearanceSettings";
import { createTranslator, I18nContext } from "./i18n";
import { defaultSettings, type Settings } from "./settings";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLElement;
let root: Root | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

function renderSettings(settings: Settings, onChange: (patch: Partial<Settings>) => void) {
  root = createRoot(host);
  act(() => {
    root?.render(
      <I18nContext.Provider value={createTranslator("en")}>
        <AppearanceSettings settings={settings} appearance="dark" onChange={onChange} />
      </I18nContext.Provider>,
    );
  });
}

const radios = (name: string) => [
  ...host.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${name}"]`),
];

describe("appearance tiles", () => {
  it("offers System and every appearance in one radio group, the stored one checked", () => {
    renderSettings({ ...defaultSettings("en"), theme: "paper" }, vi.fn());
    const tiles = radios("appearance");
    expect(tiles.map((input) => input.value)).toEqual([...APPEARANCE_SETTINGS]);
    expect(tiles.find((input) => input.checked)?.value).toBe("paper");
    expect(host.querySelector('[role="radiogroup"] .appearance-option')).not.toBeNull();
    const names = [...host.querySelectorAll(".appearance-option-name")].map((n) => n.textContent);
    expect(names).toContain("High contrast");
  });

  it("switches with one click", () => {
    const onChange = vi.fn();
    renderSettings(defaultSettings("en"), onChange);
    act(() => {
      radios("appearance")
        .find((input) => input.value === "midnight")
        ?.click();
    });
    expect(onChange).toHaveBeenCalledWith({ theme: "midnight" });
  });

  it("asks for the pair only while System is chosen, each side of its own mode", () => {
    const onChange = vi.fn();
    renderSettings({ ...defaultSettings("en"), theme: "system" }, onChange);
    const selects = [...host.querySelectorAll("select")];
    expect(selects).toHaveLength(2);
    const options = selects.map((select) => [...select.options].map((option) => option.value));
    expect(options).toEqual([
      ["light", "paper", "sage", "blossom", "fog"],
      ["twilight", "ocean", "plum", "espresso", "dark", "midnight", "contrast"],
    ]);
    act(() => {
      const dark = selects[1];
      if (dark === undefined) throw new Error("no select");
      dark.value = "midnight";
      dark.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith({ darkAppearance: "midnight" });
    act(() => {
      root?.unmount();
    });
    renderSettings({ ...defaultSettings("en"), theme: "fog" }, onChange);
    expect(host.querySelectorAll("select")).toHaveLength(0);
  });

  it("names every accent dot and stores the chosen one", () => {
    const onChange = vi.fn();
    renderSettings(defaultSettings("en"), onChange);
    const dots = radios("accent");
    expect(dots.map((input) => input.getAttribute("aria-label"))).toEqual([
      "Blue",
      "Green",
      "Violet",
      "Orange",
      "Pink",
    ]);
    expect(dots.find((input) => input.checked)?.value).toBe("blue");
    act(() => {
      dots.find((input) => input.value === "orange")?.click();
    });
    expect(onChange).toHaveBeenCalledWith({ accent: "orange" });
  });
});

describe("the sidebar's quick menu", () => {
  function renderMenu(
    onChoose: (setting: AppearanceSetting) => void,
    onMore = vi.fn(),
    shown: { appearance: Appearance; setting: AppearanceSetting; systemAppearance: Appearance } = {
      appearance: "dark",
      setting: "system",
      systemAppearance: "dark",
    },
  ) {
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nContext.Provider value={createTranslator("en")}>
          <AppearanceQuickMenu
            appearance={shown.appearance}
            setting={shown.setting}
            systemAppearance={shown.systemAppearance}
            onChoose={onChoose}
            onMore={onMore}
          />
        </I18nContext.Provider>,
      );
    });
    return host.querySelector<HTMLButtonElement>(".footer-theme");
  }

  it("names what is on screen and opens a menu of every choice", () => {
    const button = renderMenu(vi.fn());
    expect(button?.getAttribute("aria-label")).toBe("Theme: Dark");
    expect(button?.getAttribute("aria-haspopup")).toBe("menu");
    act(() => {
      button?.click();
    });
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    expect(items).toHaveLength(APPEARANCE_SETTINGS.length);
    // System says what it shows right now.
    expect(items[0]?.textContent).toContain("System");
    expect(items[0]?.textContent).toContain("Dark");
    expect(items[0]?.getAttribute("aria-checked")).toBe("true");
  });

  it("names what System would show, not the fixed appearance on screen", () => {
    // Paper is stored, the system is dark: System would show the dark side of the pair.
    const button = renderMenu(vi.fn(), vi.fn(), {
      appearance: "paper",
      setting: "paper",
      systemAppearance: "dark",
    });
    expect(button?.getAttribute("aria-label")).toBe("Theme: Paper");
    act(() => {
      button?.click();
    });
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    expect(items[0]?.textContent).toContain("Dark");
    expect(items[0]?.textContent).not.toContain("Paper");
    expect(items[0]?.getAttribute("aria-checked")).toBe("false");
    expect(items.find((item) => item.textContent === "Paper")?.getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("stores a choice and closes", () => {
    const onChoose = vi.fn();
    const button = renderMenu(onChoose);
    act(() => {
      button?.click();
    });
    act(() => {
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find((item) => item.textContent === "Paper")
        ?.click();
    });
    expect(onChoose).toHaveBeenCalledWith("paper");
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("leads to Settings for the accent and the pair", () => {
    const onMore = vi.fn();
    const button = renderMenu(vi.fn(), onMore);
    act(() => {
      button?.click();
    });
    act(() => {
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((item) => item.textContent.startsWith("Accent color"))
        ?.click();
    });
    expect(onMore).toHaveBeenCalled();
  });
});
