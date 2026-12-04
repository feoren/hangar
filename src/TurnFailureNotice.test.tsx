// @vitest-environment happy-dom

// The notice of a turn that ended on an API error (ADR 0016): the kind in plain words, the
// server's words below it, the advice for a refusing chat template, and the x that closes it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { TurnFailureNotice } from "./TurnFailureNotice";
import type { TurnFailure } from "./turnFailures";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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

function render(failure: TurnFailure, language: "en" | "de" = "en") {
  const onDismiss = vi.fn<() => void>();
  act(() => {
    root.render(
      <I18nContext.Provider value={createTranslator(language)}>
        <TurnFailureNotice failure={failure} onDismiss={onDismiss} />
      </I18nContext.Provider>,
    );
  });
  return onDismiss;
}

describe("TurnFailureNotice", () => {
  it("says what failed and shows the server's words", () => {
    render({ kind: "rate_limit", detail: "429 Too Many Requests", template: false });
    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toContain(
      "The request ended with an error from the provider or server: rate limit reached.",
    );
    const detail = host.querySelector(".turn-failure-detail");
    expect(detail?.textContent).toBe("Server: 429 Too Many Requests");
    // A narrow pane cuts the line; the full text stays on hover.
    expect(detail?.getAttribute("title")).toBe("Server: 429 Too Many Requests");
  });

  it("explains a refusing chat template and that trying again does not help", () => {
    render(
      {
        kind: "server_error",
        detail: "Error rendering prompt with jinja template",
        template: true,
      },
      "de",
    );
    const text = host.querySelector(".limit-notice-text")?.textContent ?? "";
    expect(text).toContain("Chat-Vorlage des Modells");
    expect(text).toContain("Ein erneuter Versuch hilft nicht");
    expect(text).toContain("LM Studio");
    expect(host.querySelector(".turn-failure-detail")?.textContent).toBe(
      "Server: Error rendering prompt with jinja template",
    );
  });

  it("shows no detail line without the server's words", () => {
    render({ kind: "unknown", detail: null, template: false });
    expect(host.querySelector(".turn-failure-detail")).toBeNull();
    expect(host.textContent).toContain("unknown error");
  });

  it("renders the server's words as text, never as markup", () => {
    render({ kind: "server_error", detail: "<b>bold</b>", template: false });
    expect(host.querySelector("b")).toBeNull();
    expect(host.querySelector(".turn-failure-detail")?.textContent).toBe("Server: <b>bold</b>");
  });

  it("closes on the x", () => {
    const onDismiss = render({ kind: "server_error", detail: null, template: false });
    const close = host.querySelector<HTMLButtonElement>("button[aria-label='Hide notice']");
    expect(close).not.toBeNull();
    act(() => {
      close?.click();
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
