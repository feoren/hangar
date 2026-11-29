// "Hand over to": the program the limit rescue suggests is listed first and focused (ADR 0029);
// without a suggestion the list keeps its order.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { Profile } from "./api";
import { HandoverDialog } from "./HandoverDialog";
import { createTranslator, I18nContext } from "./i18n";
import type { BadgeLook } from "./programPrefs";

function profile(id: string): Profile {
  return {
    id,
    name: id,
    command: id,
    args: [],
    cwd: null,
    icon: null,
    source: "catalog",
    installed: true,
    homepage: null,
    installHint: null,
  };
}

const badge: BadgeLook = { kind: "letters", text: "X", color: "#336699" };

function render(preferred?: string | null): string {
  return renderToStaticMarkup(
    <I18nContext.Provider value={createTranslator("en")}>
      <HandoverDialog
        title="Work"
        targets={[profile("gemini"), profile("codex")]}
        {...(preferred === undefined ? {} : { preferred })}
        badgeFor={() => badge}
        canSummarize={false}
        onSummarize={vi.fn()}
        onPick={vi.fn()}
        onClose={vi.fn()}
      />
    </I18nContext.Provider>,
  );
}

/** The program names in list order, the focused one marked with `*`. */
function order(html: string): string[] {
  return [
    ...html.matchAll(
      /<button type="button" class="handover-target"( data-autofocus="true")?>.*?<span>([^<]+)<\/span>/g,
    ),
  ].map((match) => `${match[1] === undefined ? "" : "*"}${match[2] ?? ""}`);
}

describe("HandoverDialog", () => {
  it("keeps the order without a suggestion", () => {
    expect(order(render())).toEqual(["*gemini", "codex"]);
    expect(order(render(null))).toEqual(["*gemini", "codex"]);
  });

  it("lists the suggested program first and focuses it", () => {
    expect(order(render("codex"))).toEqual(["*codex", "gemini"]);
    expect(order(render("unknown"))).toEqual(["*gemini", "codex"]);
  });
});
