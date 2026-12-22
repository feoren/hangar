// @vitest-environment happy-dom

// The model search opened from a server's badge: closing it returns the focus to the badge, also
// on the home screen, where no terminal could take it.

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    api: { ...actual.api, hfSearch: () => new Promise<unknown>(() => undefined) },
  };
});

import { createTranslator, I18nContext } from "./i18n";
import { LocalLlmBadges } from "./LocalLlmBadges";
import type { InstallServer, LocalLlmState } from "./localLlm";
import { ModelSearch } from "./ModelSearch";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const off = { running: false, models: [] };
const STATE: LocalLlmState = {
  ollama: { running: true, models: [] },
  lmstudio: off,
  llamaapp: off,
  strata: off,
  unsloth: off,
  magnitude: off,
};

/** The top bar and the dialog as App wires them, without any session. */
function Harness() {
  const [search, setSearch] = useState<InstallServer | null>(null);
  return (
    <I18nContext.Provider value={createTranslator("en")}>
      <LocalLlmBadges state={STATE} onAddModel={setSearch} />
      {search !== null && (
        <ModelSearch
          server={search}
          onClose={() => {
            setSearch(null);
          }}
        />
      )}
    </I18nContext.Provider>
  );
}

describe("ModelSearch", () => {
  it("returns the focus to the server's badge", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => {
      root.render(<Harness />);
    });
    const badge = host.querySelector<HTMLButtonElement>('button[data-server="ollama"]');
    act(() => {
      badge?.click();
    });
    const row = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (item) => item.textContent === "Find and install models",
    );
    act(() => {
      row?.click();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.contains(document.activeElement)).toBe(true);
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(badge);
    act(() => {
      root.unmount();
    });
    host.remove();
  });
});
