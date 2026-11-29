// @vitest-environment happy-dom

// The one notice after the first kept history of a closed session (ADR 0034): it says what is
// kept and offers "Keep" and "Turn off and delete".

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClosedScrollbackNotice } from "./ClosedScrollbackNotice";
import { parseSaveOutcome } from "./closedScrollback";
import { createTranslator, I18nContext } from "./i18n";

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

function render(onKeep = vi.fn(), onTurnOff = vi.fn()) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <ClosedScrollbackNotice onKeep={onKeep} onTurnOff={onTurnOff} />
      </I18nContext.Provider>,
    );
  });
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((element) => element.textContent === text);
  return { onKeep, onTurnOff, button };
}

describe("ClosedScrollbackNotice", () => {
  it("says that the text stays unencrypted for 30 days and may hold passwords", () => {
    render();
    const text = host.textContent;
    expect(text).toContain("30 Tage unverschlüsselt");
    expect(text).toContain("andere Passwörter");
  });

  it("keeps, or turns off and deletes", () => {
    const { onKeep, onTurnOff, button } = render();
    act(() => {
      button(t("closedNotice.keep"))?.click();
    });
    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(onTurnOff).not.toHaveBeenCalled();
    act(() => {
      button(t("closedNotice.off"))?.click();
    });
    expect(onTurnOff).toHaveBeenCalledTimes(1);
  });
});

describe("parseSaveOutcome", () => {
  it("reports the notice only for a kept history", () => {
    expect(parseSaveOutcome({ kept: true, notice: true })).toEqual({ kept: true, notice: true });
    expect(parseSaveOutcome({ kept: false, notice: true })).toEqual({
      kept: false,
      notice: false,
    });
    expect(parseSaveOutcome({ kept: true })).toEqual({ kept: true, notice: false });
    expect(parseSaveOutcome(true)).toEqual({ kept: false, notice: false });
  });
});
