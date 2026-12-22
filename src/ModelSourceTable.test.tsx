// @vitest-environment happy-dom

// Settings, "Providers": the table of which agent can use which model source. It shows what the
// backend says per program: "Yes", "No" with the catalog's reason, "Not checked"; programs found
// on this machine first, the rest behind a disclosure; unknown programs not at all.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ModelSupport, Profile } from "./api";
import { createTranslator, I18nContext } from "./i18n";
import { ModelSourceTable } from "./ModelSourceTable";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const SUPPORT: ModelSupport = {
  openrouter: { state: "yes" },
  ollama: { state: "no", reason: "config_file_only" },
  lmstudio: { state: "unchecked" },
  llamaapp: { state: "yes" },
  strata: { state: "no", reason: "login_required" },
  unsloth: { state: "unchecked" },
  magnitude: { state: "unchecked" },
};

function profile(id: string, installed: boolean, modelSupport: ModelSupport | null): Profile {
  return {
    id,
    name: `Agent ${id}`,
    command: id,
    args: [],
    cwd: null,
    icon: null,
    source: "catalog",
    installed,
    homepage: null,
    installHint: null,
    modelSupport,
  };
}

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

function render(profiles: Profile[], language: "en" | "de" = "en") {
  act(() => {
    root.render(
      <I18nContext.Provider value={createTranslator(language)}>
        <ModelSourceTable profiles={profiles} />
      </I18nContext.Provider>,
    );
  });
}

describe("ModelSourceTable", () => {
  it("shows yes, no with its reason and not checked per source", () => {
    render([profile("one", true, SUPPORT)]);
    const headers = [...host.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headers).toEqual([
      "Agent",
      "OpenRouter",
      "Ollama",
      "LM Studio",
      "Llama (llama.app)",
      "Strata",
      "Unsloth",
      "Magnitude",
    ]);
    const cells = [...host.querySelectorAll("tbody td")].map((td) => td.textContent);
    expect(cells).toEqual([
      "Yes",
      "NoOnly in its own config file",
      "Not checked",
      "Yes",
      "NoOnly with a vendor account",
      "Not checked",
      "Not checked",
    ]);
    expect(host.querySelector('td[data-state="yes"]')).not.toBeNull();
    expect(host.querySelector("tbody th")?.textContent).toBe("Agent one");
  });

  it("lists programs that are not installed apart and leaves out unknown ones", () => {
    render([
      profile("here", true, SUPPORT),
      profile("away", false, SUPPORT),
      profile("mine", true, null),
    ]);
    const tables = host.querySelectorAll("table");
    expect(tables).toHaveLength(2);
    expect(tables[0]?.textContent).toContain("Agent here");
    expect(host.querySelector("details summary")?.textContent).toBe("Not installed (1)");
    expect(host.querySelector("details table")?.textContent).toContain("Agent away");
    expect(host.textContent).not.toContain("Agent mine");
  });

  it("opens the disclosure when nothing is installed", () => {
    render([profile("away", false, SUPPORT)]);
    expect(host.querySelector("details")?.hasAttribute("open")).toBe(true);
  });

  it("renders nothing without a program the catalog knows", () => {
    render([profile("mine", true, null)]);
    expect(host.textContent).toBe("");
  });

  it("speaks the language of the window and says when each source shows up", () => {
    render([profile("one", true, SUPPORT)], "de");
    expect(host.textContent).toContain("Nicht geprüft");
    expect(host.textContent).toContain("Nur in seiner eigenen Konfiguration");
    expect(host.textContent).toContain(
      "Ollama, LM Studio, Llama, Strata, Unsloth und Magnitude erscheinen, solange ihr Server läuft",
    );
  });
});
