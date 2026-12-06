import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { WaitingJump } from "./Sidebar";

function render(count: number, language: "en" | "de") {
  return renderToStaticMarkup(
    <I18nContext.Provider value={createTranslator(language)}>
      <WaitingJump
        count={count}
        onJump={() => {
          /* not clicked in a static render */
        }}
      />
    </I18nContext.Provider>,
  );
}

describe("WaitingJump (ADR 0042)", () => {
  it("shows the number of waiting sessions and the shortcut", () => {
    const html = render(3, "en");
    expect(html).toContain("Waiting: 3");
    expect(html).toContain("Ctrl+Shift+A");
    expect(html).toContain('type="button"');
  });

  it("speaks the user's language and names the oldest-first order in its tooltip", () => {
    const html = render(1, "de");
    expect(html).toContain("Wartend: 1");
    expect(html).toContain("Strg+Umschalt+A");
    expect(html).toContain("am längsten wartenden");
  });
});
