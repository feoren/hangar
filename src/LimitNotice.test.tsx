// @vitest-environment happy-dom

// The limit rescue's bar (ADR 0029): what it says and offers for a high or reached limit, the
// handover to the suggested program, the start at the reset, a message set for it with Cancel,
// and a closed notice that comes back once the state changes.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Profile } from "./api";
import { createTranslator, I18nContext } from "./i18n";
import { LimitNotice } from "./LimitNotice";
import { START_BUFFER_MS, type SessionLimits } from "./limitRescue";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const HOUR = 3_600_000;
const codex: Profile = {
  id: "codex",
  name: "Codex CLI",
  command: "codex",
  args: [],
  cwd: null,
  icon: null,
  source: "catalog",
  installed: true,
  homepage: null,
  installHint: null,
};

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

interface Options {
  limits?: SessionLimits | undefined;
  target?: Profile | null;
  startAt?: number | null;
  dismissed?: string | null;
}

function render(options: Options) {
  const calls = {
    onHandOver: vi.fn<(profile: Profile) => void>(),
    onStartAtReset: vi.fn<(at: number, label: string) => void>(),
    onCancelStart: vi.fn<() => void>(),
    onDismiss: vi.fn<(key: string) => void>(),
  };
  act(() => {
    root.render(
      <I18nContext.Provider value={createTranslator("en")}>
        <LimitNotice
          limits={options.limits}
          target={options.target === undefined ? codex : options.target}
          startAt={options.startAt ?? null}
          dismissed={options.dismissed ?? null}
          language="en"
          {...calls}
        />
      </I18nContext.Provider>,
    );
  });
  return calls;
}

function buttons(): string[] {
  return [...host.querySelectorAll("button")].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent,
  );
}

function click(label: string) {
  const button = [...host.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
  );
  if (button === undefined) throw new Error(`no button ${label}`);
  act(() => {
    button.click();
  });
}

function windowOf(used: number, resetsAt: number | null = Date.now() + HOUR): SessionLimits {
  return { fiveHour: { used, resetsAt }, sevenDay: null };
}

describe("LimitNotice", () => {
  it("says nothing below the threshold", () => {
    render({ limits: windowOf(89) });
    expect(host.textContent).toBe("");
  });

  it("offers the handover from 90 % on and opens it for the suggested program", () => {
    const calls = render({ limits: windowOf(92.7) });
    expect(host.textContent).toContain("5-hour limit 92% used, resets at");
    expect(buttons()).toEqual(["Hand over to Codex CLI", "Hide notice"]);
    click("Hand over to Codex CLI");
    expect(calls.onHandOver).toHaveBeenCalledWith(codex);
  });

  it("shows nothing for a high limit without another program", () => {
    render({ limits: windowOf(95), target: null });
    expect(host.querySelector(".limit-notice")).toBeNull();
  });

  it("offers the start at the reset once reached, the buffer after it", () => {
    const resetsAt = Date.now() + HOUR;
    const calls = render({ limits: windowOf(100, resetsAt), target: null });
    expect(host.querySelector(".limit-notice.reached")).not.toBeNull();
    expect(host.textContent).toContain("5-hour limit reached, resets at");
    expect(buttons()).toEqual(["Start at reset …", "Hide notice"]);
    click("Start at reset …");
    expect(calls.onStartAtReset).toHaveBeenCalledWith(
      resetsAt + START_BUFFER_MS,
      expect.stringMatching(/\d\d:\d\d/),
    );
  });

  it("stays closed for the same state and comes back for another", () => {
    const resetsAt = Date.now() + HOUR;
    const calls = render({ limits: windowOf(95, resetsAt) });
    click("Hide notice");
    const key = calls.onDismiss.mock.calls[0]?.[0] ?? null;
    render({ limits: windowOf(96, resetsAt), dismissed: key });
    expect(host.textContent).toBe("");
    render({ limits: windowOf(100, resetsAt), dismissed: key });
    expect(host.textContent).toContain("reached");
  });

  it("says when a timed message starts and cancels it", () => {
    const calls = render({ limits: windowOf(100), startAt: Date.now() + HOUR });
    expect(host.textContent).toContain("Queued message starts at");
    expect(buttons()).toEqual(["Cancel start"]);
    click("Cancel start");
    expect(calls.onCancelStart).toHaveBeenCalledOnce();
  });
});
