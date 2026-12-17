import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { PowerIndicator } from "./SystemBar";

function render(reason: "battery" | "software" | null, language: "de" | "en" = "en"): string {
  return renderToStaticMarkup(
    <I18nContext.Provider value={createTranslator(language)}>
      <PowerIndicator reason={reason} />
    </I18nContext.Provider>,
  );
}

describe("PowerIndicator", () => {
  it("shows nothing while not saving", () => {
    expect(render(null)).toBe("");
  });

  it("shows a labelled leaf while saving", () => {
    const html = render("battery");
    expect(html).toContain('class="power-indicator"');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Energy saving on"');
    expect(html).toContain("<svg");
    expect(html).toContain("runs on battery");
  });

  it("names the missing graphics chip as the reason where that is why", () => {
    const html = render("software");
    expect(html).toContain('aria-label="Energy saving on"');
    expect(html).toContain("without a graphics chip");
    expect(html).not.toContain("battery");
  });

  it("names it in German as asked", () => {
    expect(render("battery", "de")).toContain('aria-label="Energiesparen aktiv"');
  });
});
