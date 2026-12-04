import { describe, expect, it } from "vitest";

import { createTranslator, LANGUAGES } from "./i18n";
import { FAILURE_KINDS, failureText, parseTurnFailures, type TurnFailure } from "./turnFailures";

const en = createTranslator("en");
const de = createTranslator("de");

const failure = (patch: Partial<TurnFailure> = {}): TurnFailure => ({
  kind: "server_error",
  detail: null,
  template: false,
  ...patch,
});

describe("parseTurnFailures", () => {
  it("reads the backend's list by session id", () => {
    const parsed = parseTurnFailures([
      { id: 4, kind: "server_error", detail: "Error rendering prompt", template: true },
      { id: 7, kind: "rate_limit", detail: null, template: false },
    ]);
    expect([...parsed.keys()]).toEqual([4, 7]);
    expect(parsed.get(4)).toEqual({
      kind: "server_error",
      detail: "Error rendering prompt",
      template: true,
    });
    expect(parsed.get(7)?.detail).toBeNull();
  });

  it("drops malformed entries and keeps the rest", () => {
    const parsed = parseTurnFailures([
      null,
      "4",
      { id: 0, kind: "server_error", detail: null, template: false },
      { id: 1.5, kind: "server_error", detail: null, template: false },
      { id: 2, kind: "no_such_kind", detail: null, template: false },
      { id: 3, kind: "unknown", detail: null, template: "yes" },
      { id: 5, kind: "unknown", detail: 42, template: false },
      { id: 6, kind: "unknown", detail: "x".repeat(603), template: false },
      { id: 8, kind: "unknown", detail: "  ", template: false },
    ]);
    expect([...parsed.keys()]).toEqual([5, 6, 8]);
    // A detail of the wrong type, too long or empty reads as none; the notice still shows.
    for (const id of [5, 6, 8]) expect(parsed.get(id)?.detail).toBeNull();
    expect(parseTurnFailures(undefined).size).toBe(0);
    expect(parseTurnFailures({ id: 4 }).size).toBe(0);
  });
});

describe("failureText", () => {
  it("names the kind of error in plain words", () => {
    expect(failureText(failure(), en)).toBe(
      "The request ended with an error from the provider or server: server error.",
    );
    expect(failureText(failure({ kind: "rate_limit" }), de)).toBe(
      "Die Anfrage endete mit einem Fehler des Anbieters oder Servers: Ratenlimit erreicht.",
    );
  });

  it("has a text for every kind in every language", () => {
    for (const language of LANGUAGES) {
      const t = createTranslator(language);
      for (const kind of FAILURE_KINDS) {
        const text = failureText(failure({ kind }), t);
        expect(text).not.toContain("turnFailure");
        expect(text).not.toContain("{kind}");
      }
    }
  });

  it("explains a refusing chat template instead of the kind", () => {
    const text = failureText(failure({ template: true }), en);
    expect(text).toContain("chat template");
    expect(text).toContain("Prompt Template in LM Studio");
    expect(text).toContain("Trying again won't help");
    expect(failureText(failure({ template: true }), de)).toContain("hilft nicht");
  });
});
