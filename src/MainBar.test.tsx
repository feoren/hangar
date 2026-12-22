// @vitest-environment happy-dom

// The bar above the work area: the active session's name, the one switch for the right panel and
// the website link and the support link, which open Hangar's website and the project's Buy Me a
// Coffee page through the backend.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { barTitle, MainBar, SUPPORT_URL, WEBSITE_URL } from "./MainBar";

const openWebUrl = vi.hoisted(() => vi.fn<(url: string) => Promise<null>>());
const websiteStatus = vi.hoisted(() => vi.fn<() => Promise<unknown>>());

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return { ...actual, api: { ...actual.api, openWebUrl, websiteStatus } };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  openWebUrl.mockResolvedValue(null);
  // No answer yet: the website's state stays unknown unless a test gives one.
  websiteStatus.mockReturnValue(new Promise<unknown>(() => undefined));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.clearAllMocks();
});

function render(title: string | null, sideOpen: boolean, onToggle = vi.fn()) {
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <MainBar title={title} sideOpen={sideOpen} onToggleSide={onToggle} />
      </I18nContext.Provider>,
    );
  });
  return onToggle;
}

const toggle = () => host.querySelector<HTMLButtonElement>(".main-bar-toggle");

describe("MainBar", () => {
  it("shows the active session's name and nothing on the home screen", () => {
    render("build the parser", false);
    expect(host.querySelector(".main-bar-title")?.textContent).toBe("build the parser");
    render(null, false);
    expect(host.querySelector(".main-bar-title")?.textContent).toBe("");
  });

  it("has one switch for the right panel that shows whether it is open", () => {
    render(null, false);
    expect(toggle()?.getAttribute("aria-label")).toBe("Right panel");
    expect(toggle()?.getAttribute("aria-pressed")).toBe("false");
    render(null, true);
    expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
  });

  it("toggles the panel on click", () => {
    const onToggle = render(null, false);
    act(() => {
      toggle()?.click();
    });
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("puts the support link right before the panel switch, which ends the bar", () => {
    render(null, false);
    const coffee = host.querySelector<HTMLButtonElement>(".main-bar-coffee");
    expect(coffee?.textContent).toBe("Buy me a coffee");
    expect(coffee?.nextElementSibling).toBe(toggle());
    expect(toggle()?.nextElementSibling).toBeNull();
    act(() => {
      coffee?.click();
    });
    expect(openWebUrl).toHaveBeenCalledWith(SUPPORT_URL);
  });

  it("points to the project's page over https", () => {
    expect(SUPPORT_URL).toBe("https://buymeacoffee.com/feoren");
  });

  it("puts the website link right before the support link and opens Hangar's website", () => {
    render(null, false);
    const website = host.querySelector<HTMLButtonElement>(".main-bar-website");
    expect(website?.getAttribute("aria-label")).toBe("Hangar website");
    expect(website?.title).toBe("Hangar website");
    expect(website?.querySelector("svg")).not.toBeNull();
    expect(website?.nextElementSibling).toBe(host.querySelector(".main-bar-coffee"));
    act(() => {
      website?.click();
    });
    expect(openWebUrl).toHaveBeenCalledWith(WEBSITE_URL);
    expect(WEBSITE_URL).toBe("https://hangar.feoren.com");
  });
});

describe("MainBar website status", () => {
  const website = () => host.querySelector<HTMLButtonElement>(".main-bar-website");

  async function renderAnswer(answer: string) {
    websiteStatus.mockResolvedValue(answer);
    await act(async () => {
      root.render(
        <I18nContext.Provider value={t}>
          <MainBar title={null} sideOpen={false} onToggleSide={vi.fn()} />
        </I18nContext.Provider>,
      );
      await Promise.resolve();
    });
  }

  it("is a pill with a dot before the globe that names no state before the first answer", () => {
    render(null, false);
    expect(websiteStatus).toHaveBeenCalledOnce();
    expect(website()?.dataset.status).toBe("unknown");
    expect(website()?.firstElementChild?.className).toBe("main-bar-website-dot");
    expect(website()?.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(website()?.lastElementChild?.tagName.toLowerCase()).toBe("svg");
  });

  it("says in words that the website is online", async () => {
    await renderAnswer("up");
    expect(website()?.dataset.status).toBe("up");
    expect(website()?.getAttribute("aria-label")).toBe("Hangar website · online");
    expect(website()?.title).toBe("Hangar website · online");
  });

  it("says in words that the website is not reachable and still opens it", async () => {
    await renderAnswer("down");
    expect(website()?.dataset.status).toBe("down");
    expect(website()?.getAttribute("aria-label")).toBe("Hangar website · not reachable");
    act(() => {
      website()?.click();
    });
    expect(openWebUrl).toHaveBeenCalledWith(WEBSITE_URL);
  });
});

describe("barTitle", () => {
  it("names the session with its emoji, and nothing without one", () => {
    expect(barTitle({ title: "Webhook retries", marker: { emoji: "🚀" } })).toBe(
      "🚀 Webhook retries",
    );
    expect(barTitle({ title: "Webhook retries", marker: null })).toBe("Webhook retries");
    expect(barTitle(undefined)).toBeNull();
  });
});

describe("MainBar support link", () => {
  it("leaves the support link out for a paid plan", () => {
    act(() => {
      root.render(
        <I18nContext.Provider value={t}>
          <MainBar title={null} sideOpen={false} onToggleSide={vi.fn()} support={false} />
        </I18nContext.Provider>,
      );
    });
    expect(host.querySelector(".main-bar-coffee")).toBeNull();
    expect(host.querySelector(".main-bar-website")?.nextElementSibling).toBe(
      host.querySelector(".main-bar-toggle"),
    );
  });
});

describe("MainBar local servers", () => {
  const state = {
    ollama: {
      running: true,
      models: [
        { id: "qwen3:8b", label: "qwen3:8b", loaded: true },
        { id: "llama3.2", label: "llama3.2", loaded: false },
      ],
    },
    lmstudio: { running: false, models: [] },
    llamaapp: {
      running: true,
      models: [{ id: "gemma-3-12b", label: "gemma-3-12b", loaded: true }],
    },
    strata: { running: false, models: [] },
    unsloth: { running: false, models: [] },
    magnitude: { running: false, models: [] },
  };

  function renderWith(localLlm: typeof state | null) {
    act(() => {
      root.render(
        <I18nContext.Provider value={t}>
          <MainBar title={null} sideOpen={false} onToggleSide={vi.fn()} localLlm={localLlm} />
        </I18nContext.Provider>,
      );
    });
  }

  const badges = () => [...host.querySelectorAll<HTMLElement>(".local-llm-badge")];

  it("shows one badge per server before the website link, in words as well as color", () => {
    renderWith(state);
    expect(badges().map((badge) => badge.getAttribute("aria-label"))).toEqual([
      "Ollama is running · 2 models",
      "LM Studio is off",
      "Llama (llama.app) is running · 1 model",
      "Strata is off",
      "Unsloth is off",
      "Magnitude is off",
    ]);
    expect(badges().map((badge) => badge.title)).toEqual([
      "Ollama is running · 2 models",
      "LM Studio is off",
      "Llama (llama.app) is running · 1 model",
      "Strata is off",
      "Unsloth is off",
      "Magnitude is off",
    ]);
    expect(badges().map((badge) => badge.classList.contains("running"))).toEqual([
      true,
      false,
      true,
      false,
      false,
      false,
    ]);
    expect(badges().map((badge) => badge.dataset.server)).toEqual([
      "ollama",
      "lmstudio",
      "llamaapp",
      "strata",
      "unsloth",
      "magnitude",
    ]);
    expect(badges()[0]?.getAttribute("aria-haspopup")).toBe("menu");
    expect(host.querySelector(".local-llm")?.nextElementSibling).toBe(
      host.querySelector(".main-bar-website"),
    );
    // The marks are the bundled paths, drawn in the text color.
    expect(badges()[0]?.querySelector("path")?.getAttribute("d")?.length).toBeGreaterThan(100);
    expect(badges()[0]?.querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
    // Every server has its own mark in the same size and color; Llama's holds two shapes, and
    // each viewBox comes from the bundled file.
    for (const badge of badges()) {
      const svg = badge.querySelector("svg");
      expect(svg?.getAttribute("fill")).toBe("currentColor");
      expect(svg?.getAttribute("width")).toBe("13");
      expect(svg?.querySelectorAll("path").length).toBeGreaterThan(0);
    }
    expect(badges()[2]?.querySelectorAll("path")).toHaveLength(2);
    expect(badges()[2]?.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 600 600");
    expect(badges()[3]?.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 48 48");
    // Dot, mark and the number of models in one pill; a server that is off shows no number.
    expect(badges()[0]?.firstElementChild?.className).toBe("local-llm-dot");
    expect(badges()[0]?.querySelector(".local-llm-count")?.textContent).toBe("2");
    expect(badges()[1]?.querySelector(".local-llm-count")).toBeNull();
  });

  it("shows no badge while the state is unknown", () => {
    renderWith(null);
    expect(badges()).toHaveLength(0);
  });
});
