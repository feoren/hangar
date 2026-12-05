// @vitest-environment happy-dom

// The shortcut overview ("?"): every group with its keys, written as the platform writes them,
// and the dictation key only while dictation is on.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { Platform } from "./platform";
import { SHORTCUT_GROUPS, type DictationKey } from "./shortcuts";
import { overviewGroups, ShortcutsDialog } from "./ShortcutsDialog";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("de");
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

function render(platform: Platform, dictationKey: DictationKey | null = null, onClose = vi.fn()) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <ShortcutsDialog dictationKey={dictationKey} platform={platform} onClose={onClose} />
      </I18nContext.Provider>,
    );
  });
  return onClose;
}

/** The keys of the line whose description is `label`, as one string. */
function keysOf(label: string): string | undefined {
  const lines = Array.from(host.ownerDocument.querySelectorAll(".shortcut-line"));
  return lines.find((line) => line.querySelector("dt")?.textContent === label)?.querySelector("dd")
    ?.textContent;
}

describe("ShortcutsDialog", () => {
  it("shows every group under its title", () => {
    render("windows");
    const titles = Array.from(host.ownerDocument.querySelectorAll(".shortcut-group-title")).map(
      (title) => title.textContent,
    );
    expect(titles).toEqual(SHORTCUT_GROUPS.map((group) => t(group.title)));
  });

  it("writes Ctrl in the UI language on Windows", () => {
    render("windows");
    expect(keysOf(t("launcher.title"))).toBe("Strg+Umschalt+P");
    expect(keysOf(t("shortcuts.help"))).toBe("?");
    expect(keysOf(t("shortcuts.rowMove"))).toBe("Alt+↑ / Alt+↓");
  });

  it("writes the Mac's symbols on macOS, ⌘ for the select click", () => {
    render("mac");
    expect(keysOf(t("launcher.title"))).toBe("⌃⇧P");
    expect(keysOf(t("shortcuts.selectClick"))).toBe("⌘Klick");
  });

  it("names lines without a trailing ellipsis", () => {
    render("windows");
    expect(keysOf("Im Verlauf suchen")).toBe("Strg+Umschalt+F");
  });

  it("lists the dictation key only while dictation is on", () => {
    render("windows");
    expect(keysOf(t("shortcuts.dictation"))).toBeUndefined();
    render("windows", "f9");
    expect(keysOf(t("shortcuts.dictation"))).toBe("F9");
    render("windows", "ctrlShiftSpace");
    expect(keysOf(t("shortcuts.dictation"))).toBe("Strg+Umschalt+Leertaste");
    render("windows", "controlRight");
    expect(keysOf(t("shortcuts.dictation"))).toBe(t("dictation.keyRightCtrl"));
  });

  it("closes with Escape", () => {
    const onClose = render("windows");
    act(() => {
      host.ownerDocument
        .querySelector(".dialog")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("overviewGroups", () => {
  it("adds the dictation key to the terminal group only", () => {
    const groups = overviewGroups("f8");
    const terminal = groups.find((group) => group.id === "terminal");
    expect(terminal?.lines.at(-1)?.id).toBe("dictation");
    const others = groups.filter((group) => group.id !== "terminal");
    expect(others.every((group) => group.lines.every((line) => line.id !== "dictation"))).toBe(
      true,
    );
    expect(overviewGroups(null)).toBe(SHORTCUT_GROUPS);
  });
});
