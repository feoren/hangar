// @vitest-environment happy-dom

// "Available" in Settings: a missing program offers one click to install only when Hangar can run
// the command itself; the copy button stays either way.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Profile } from "./api";
import { createTranslator, I18nContext } from "./i18n";
import { AvailableList } from "./ProgramsSettings";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let host: HTMLDivElement;
let root: Root;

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

function missing(id: string, extra: Partial<Profile> = {}): Profile {
  return {
    id,
    name: id.toUpperCase(),
    command: id,
    args: [],
    cwd: null,
    icon: null,
    source: "catalog",
    installed: false,
    homepage: null,
    installHint: `install ${id}`,
    ...extra,
  };
}

function render(profiles: Profile[], installing: string[], onInstall: (id: string) => void) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <AvailableList profiles={profiles} installing={new Set(installing)} onInstall={onInstall} />
      </I18nContext.Provider>,
    );
  });
}

describe("AvailableList", () => {
  it("installs on a click and keeps the copy button", () => {
    const onInstall = vi.fn();
    render([missing("one", { installable: true }), missing("two")], [], onInstall);
    const installs = host.querySelectorAll<HTMLButtonElement>("button.install-button");
    expect(installs).toHaveLength(1);
    expect(installs[0]?.className).toContain("secondary-button");
    expect(installs[0]?.getAttribute("aria-label")).toBe("Install ONE");
    act(() => {
      installs[0]?.click();
    });
    expect(onInstall).toHaveBeenCalledWith("one");
    expect(host.querySelectorAll("button.copy-button")).toHaveLength(2);
  });

  it("disables the button while that program installs", () => {
    render([missing("one", { installable: true })], ["one"], () => undefined);
    const install = host.querySelector<HTMLButtonElement>("button.install-button");
    expect(install?.disabled).toBe(true);
    expect(install?.textContent).toBe("Installing");
  });

  it("explains the click only where it exists", () => {
    render([missing("two")], [], () => undefined);
    expect(host.textContent).not.toContain("only runs after your click");
    render([missing("one", { installable: true })], [], () => undefined);
    expect(host.textContent).toContain("only runs after your click");
  });
});
