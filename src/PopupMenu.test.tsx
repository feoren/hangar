// @vitest-environment happy-dom

// Roles of the floating menu's rows: a choice among neighbors is a radio item (the group menu's
// grouping and lines per row), a switch of its own a checkbox item, so screen readers do not count
// it to the group.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { PopupMenu, type PopupItem } from "./PopupMenu";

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

const run = () => undefined;

describe("PopupMenu roles", () => {
  it("renders a toggle as a checkbox item beside radio choices", () => {
    const items: PopupItem[] = [
      { type: "heading", key: "h", label: "Group sessions" },
      { type: "action", key: "program", label: "By program", current: true, run },
      { type: "action", key: "project", label: "By project", current: false, run },
      { type: "separator", key: "s" },
      { type: "action", key: "one-line", label: "One line", current: false, toggle: true, run },
      { type: "action", key: "plain", label: "Plain", run },
    ];
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nContext.Provider value={createTranslator("en")}>
          <PopupMenu items={items} label="Group" position={{ x: 0, y: 0 }} onClose={run} />
        </I18nContext.Provider>,
      );
    });
    const role = (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === label);
    expect(role("By program")?.getAttribute("role")).toBe("menuitemradio");
    expect(role("By program")?.getAttribute("aria-checked")).toBe("true");
    expect(role("One line")?.getAttribute("role")).toBe("menuitemcheckbox");
    expect(role("One line")?.getAttribute("aria-checked")).toBe("false");
    expect(role("Plain")?.getAttribute("role")).toBe("menuitem");
  });
});

describe("a row that only opens its submenu", () => {
  function renderList() {
    const runRow = vi.fn();
    const pick = vi.fn();
    const source = vi.fn();
    const onClose = vi.fn();
    const items: PopupItem[] = [
      {
        type: "action",
        key: "top",
        label: "Top 2",
        opensSubmenu: true,
        submenu: {
          label: "Top 2 on OpenRouter",
          items: [
            { type: "action", key: "a", label: "Model A", run: pick },
            { type: "action", key: "b", label: "Model B", run: pick },
            { type: "separator", key: "s" },
            { type: "action", key: "source", label: "Source", quiet: true, run: source },
          ],
        },
        run: runRow,
      },
    ];
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nContext.Provider value={createTranslator("en")}>
          <PopupMenu items={items} label="Models" position={{ x: 0, y: 0 }} onClose={onClose} />
        </I18nContext.Provider>,
      );
    });
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith(label));
    return { runRow, pick, source, onClose, button };
  }

  it("opens the submenu with its first entry focused on a click and stays open", () => {
    const { runRow, onClose, button } = renderList();
    act(() => {
      button("Top 2")?.click();
    });
    expect(runRow).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector(".popup-submenu")).not.toBeNull();
    expect(document.activeElement?.textContent).toBe("Model A");
    expect(button("Top 2")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens it with Enter, and its entries run and close the menu", () => {
    const { pick, source, onClose, button } = renderList();
    act(() => {
      button("Top 2")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.activeElement?.textContent).toBe("Model A");
    // The source row is quiet but a real entry.
    const sourceRow = button("Source");
    expect(sourceRow?.classList.contains("quiet")).toBe(true);
    act(() => {
      sourceRow?.click();
    });
    expect(source).toHaveBeenCalledTimes(1);
    expect(pick).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledWith("action");
  });
});

describe("removing a row", () => {
  function Folders({ start }: { start: string[] }) {
    const [keys, setKeys] = useState(start);
    const items: PopupItem[] = keys.map((key) => ({
      type: "action",
      key,
      label: key,
      remove: {
        label: `Remove ${key}`,
        run: () => {
          setKeys((all) => all.filter((other) => other !== key));
        },
      },
      run,
    }));
    return <PopupMenu items={items} label="Folders" position={{ x: 0, y: 0 }} onClose={run} />;
  }

  const press = (key: string) => {
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  };

  it("moves the focus to the next row, at the end to the one before", () => {
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nContext.Provider value={createTranslator("en")}>
          <Folders start={["alpha", "beta", "gamma"]} />
        </I18nContext.Provider>,
      );
    });
    press("ArrowDown");
    expect(document.activeElement?.textContent).toContain("beta");
    press("Delete");
    expect(document.activeElement?.textContent).toContain("gamma");
    press("Delete");
    expect(document.activeElement?.textContent).toContain("alpha");
  });
});

describe("a menu with submenus, like the session menu", () => {
  const link = vi.fn();
  const onClose = vi.fn();
  const base: PopupItem[] = [
    { type: "action", key: "rename", label: "Rename", run },
    {
      type: "action",
      key: "collaboration",
      label: "Collaboration",
      opensSubmenu: true,
      submenu: {
        label: "Collaboration",
        items: [
          { type: "action", key: "link", label: "Link with", run: link },
          { type: "action", key: "partner", label: "Send to partner", run },
        ],
      },
      run,
    },
    { type: "action", key: "close", label: "Close", run },
  ];

  const show = (items: PopupItem[]) => {
    root ??= createRoot(host);
    act(() => {
      root?.render(
        <I18nContext.Provider value={createTranslator("en")}>
          <PopupMenu items={items} label="Session" position={{ x: 0, y: 0 }} onClose={onClose} />
        </I18nContext.Provider>,
      );
    });
  };
  const press = (key: string) => {
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  };
  const focused = () => document.activeElement?.querySelector(".menu-label")?.textContent;
  const submenu = () => document.querySelector(".popup-submenu");

  beforeEach(() => {
    link.mockClear();
    onClose.mockClear();
  });

  it("opens with Right, Enter and Space and closes one level with Left and Escape", () => {
    show(base);
    press("ArrowDown");
    expect(focused()).toBe("Collaboration");
    expect(submenu()).toBeNull();
    for (const [open, close] of [
      ["ArrowRight", "ArrowLeft"],
      ["Enter", "Escape"],
      [" ", "Escape"],
    ] as const) {
      press(open);
      expect(focused()).toBe("Link with");
      expect(submenu()?.getAttribute("aria-label")).toBe("Collaboration");
      press(close);
      expect(submenu()).toBeNull();
      expect(focused()).toBe("Collaboration");
    }
    expect(onClose).not.toHaveBeenCalled();
    press("Escape");
    expect(onClose).toHaveBeenCalledWith("dismiss");
  });

  it("runs an entry of the submenu and closes the whole menu", () => {
    show(base);
    press("c");
    press("ArrowRight");
    press("Enter");
    expect(link).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("action");
  });

  it("keeps the focus in the submenu when rows appear above its row", () => {
    show(base);
    press("ArrowDown");
    press("ArrowRight");
    press("ArrowDown");
    expect(focused()).toBe("Send to partner");
    show([{ type: "action", key: "interrupt", label: "Send Ctrl+C", run }, ...base]);
    expect(focused()).toBe("Send to partner");
    press("ArrowLeft");
    expect(focused()).toBe("Collaboration");
  });

  it("keeps the keyboard in the menu when the submenu with the focus goes", () => {
    show(base);
    press("ArrowDown");
    press("ArrowRight");
    show(base.filter((item) => item.key !== "collaboration"));
    expect(focused()).toBe("Rename");
  });
});
