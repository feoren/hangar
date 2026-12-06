// @vitest-environment happy-dom

// The guided first start: three steps, skippable everywhere, and only what works is offered.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Profile } from "./api";
import { createTranslator, I18nContext } from "./i18n";
import { WelcomeDialog, type WelcomeChoice } from "./WelcomeDialog";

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

function profile(id: string, extra: Partial<Profile> = {}): Profile {
  return {
    id,
    name: `Name ${id}`,
    command: id,
    args: [],
    cwd: null,
    icon: null,
    source: "catalog",
    installed: false,
    homepage: null,
    installHint: null,
    ...extra,
  };
}

interface Open {
  profiles: Profile[];
  picked?: string | null;
  onInstall?: (id: string) => void;
  onFinish?: (choice: WelcomeChoice | null) => void;
}

function render({ profiles, picked = null, onInstall, onFinish }: Open) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <WelcomeDialog
          profiles={profiles}
          onPickFolder={() => Promise.resolve(picked)}
          onInstall={onInstall ?? (() => undefined)}
          onFinish={onFinish ?? (() => undefined)}
        />
      </I18nContext.Provider>,
    );
  });
}

function button(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  if (found === undefined) throw new Error(`no button ${name}`);
  return found;
}

function click(name: string) {
  act(() => {
    button(name).click();
  });
}

describe("WelcomeDialog", () => {
  it("walks folder, agent and start, and hands the choice over", async () => {
    const finished = vi.fn();
    render({
      profiles: [profile("claude", { installed: true }), profile("codex", { installed: true })],
      picked: "C:\\work\\shop",
      onFinish: finished,
    });
    expect(host.textContent).toContain("Step 1 of 3");
    await act(async () => {
      button("Choose folder").click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("shop");
    click("Next");
    expect(host.textContent).toContain("Step 2 of 3");
    const radios = host.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios).toHaveLength(2);
    expect(radios[0]?.checked).toBe(true);
    act(() => {
      radios[1]?.click();
    });
    click("Next");
    expect(host.textContent).toContain("Name codex");
    expect(host.textContent).toContain("shop");
    click("Start session");
    expect(finished).toHaveBeenCalledTimes(1);
    expect(finished.mock.calls[0]?.[0]).toMatchObject({
      profile: { id: "codex" },
      folder: "C:\\work\\shop",
    });
  });

  it("starts in the default folder when none was chosen", () => {
    const finished = vi.fn();
    render({ profiles: [profile("claude", { installed: true })], onFinish: finished });
    click("Next");
    click("Next");
    expect(host.textContent).toContain("your user folder");
    click("Start session");
    expect(finished.mock.calls[0]?.[0]).toMatchObject({ folder: null });
  });

  it.each([0, 1, 2])("can be skipped at step %i", (step) => {
    const finished = vi.fn();
    render({ profiles: [profile("claude", { installed: true })], onFinish: finished });
    for (let i = 0; i < step; i += 1) click("Next");
    expect(host.textContent).toContain(`Step ${String(step + 1)} of 3`);
    click("Skip");
    expect(finished).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledWith(null);
  });

  it("greets on the first step only", () => {
    render({ profiles: [profile("claude", { installed: true })] });
    expect(host.textContent).toContain("Welcome to Hangar");
    click("Next");
    expect(host.textContent).not.toContain("Welcome to Hangar");
  });

  it("goes back without losing the choices", async () => {
    render({ profiles: [profile("claude", { installed: true })], picked: "C:\\work\\shop" });
    await act(async () => {
      button("Choose folder").click();
      await Promise.resolve();
    });
    click("Next");
    click("Back");
    expect(host.textContent).toContain("Step 1 of 3");
    expect(host.textContent).toContain("shop");
  });

  it("offers an install only for what Hangar can install, and says nothing is left otherwise", () => {
    const installed = vi.fn();
    render({
      profiles: [
        profile("claude", { installable: true }),
        profile("aider", { installable: false }),
      ],
      onInstall: installed,
    });
    click("Next");
    expect(host.textContent).toContain("Name claude");
    expect(host.textContent).not.toContain("Name aider");
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Install Name claude"]')?.click();
    });
    expect(installed).toHaveBeenCalledWith("claude");
  });

  it("ends without a session when there is no agent", () => {
    const finished = vi.fn();
    render({ profiles: [profile("aider")], onFinish: finished });
    click("Next");
    expect(host.textContent).toContain("knows no way to install");
    click("Next");
    expect(host.textContent).toContain("You have no agent yet");
    click("Done");
    expect(finished).toHaveBeenCalledWith(null);
  });
});
