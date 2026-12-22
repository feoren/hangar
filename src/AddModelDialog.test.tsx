// @vitest-environment happy-dom

// "Add model" from Hugging Face (wiki page `model-install`): the list with what runs well, the
// search and its quick ways in, a card with its one button, its other sizes, the installations
// above the list, the switch between the servers, the errors and the gated notice. The backend is
// answered from fixtures; nothing here touches the network.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AddModelDialog, SEARCH_DELAY_MS, type HubApi } from "./AddModelDialog";
import { createTranslator, I18nContext } from "./i18n";
import type { InstallServer, LocalLlmState, LocalModel } from "./localLlm";
import { acceptInstall, InstallStore } from "./useModelInstalls";

const local = vi.hoisted((): { state: unknown } => ({ state: null }));
vi.mock("./useLocalLlm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useLocalLlm")>()),
  useLocalLlm: () => local.state,
}));

// Every test starts without installations; the store itself is the real one.
let store = new InstallStore();
vi.mock("./useModelInstalls", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await importOriginal<typeof import("./useModelInstalls")>()),
    acceptInstall: (value: unknown) => {
      store.accept(value);
    },
    useModelInstalls: () =>
      useSyncExternalStore(
        (listener) => store.subscribe(listener),
        () => store.state(),
      ),
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
const GIB = 1024 ** 3;
/** What a rejected command carries: the backend's plain `{ code }` object, not an Error. */
function rejectWith(error: object): Promise<never> {
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
  return Promise.reject(error);
}

let root: Root;
let host: HTMLDivElement;

const POPULAR = {
  items: [
    { id: "acme/Model-GGUF", downloads: 1_200_000, gated: false, license: "mit" },
    { id: "meta/Gated-GGUF", downloads: 5000, gated: true },
  ],
  next: "cursor1",
};

const VARIANTS = {
  repo: "acme/Model-GGUF",
  gated: false,
  license: "mit",
  variants: [
    {
      quant: "Q6_K",
      size: 6 * GIB,
      files: 1,
      fit: {
        level: "green",
        need: 7 * GIB,
        vram: 12 * GIB,
        ram: 32 * GIB,
        split: { vram: 7 * GIB, ram: 0, disk: 0 },
      },
      recommended: true,
    },
    {
      quant: "Q4_K_M",
      size: 4 * GIB,
      files: 1,
      fit: { level: "green", need: 5 * GIB, vram: 12 * GIB, ram: 32 * GIB },
      recommended: false,
    },
    {
      quant: "BF16",
      size: 30 * GIB,
      files: 3,
      fit: { level: "red", need: 35 * GIB, vram: 12 * GIB, ram: 32 * GIB },
      recommended: false,
    },
  ],
};

function hub(patch: Partial<HubApi> = {}): HubApi {
  return {
    search: vi.fn(() => Promise.resolve(POPULAR)),
    variants: vi.fn(() => Promise.resolve(VARIANTS)),
    install: vi.fn(() => Promise.resolve(null)),
    cancel: vi.fn(() => Promise.resolve(null)),
    ...patch,
  };
}

beforeEach(() => {
  // Without an observer every card counts as in view at once (the dialog's fallback).
  vi.stubGlobal("IntersectionObserver", undefined);
  localStorage.clear();
  store = new InstallStore();
  local.state = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function open(api: HubApi, server: InstallServer = "ollama") {
  const onClose = vi.fn();
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <AddModelDialog server={server} hub={api} onClose={onClose} />
      </I18nContext.Provider>,
    );
  });
  await flush();
  return { onClose };
}

function text(): string {
  return document.body.textContent;
}

function button(label: string | RegExp): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find((candidate) =>
    typeof label === "string"
      ? candidate.textContent.trim() === label
      : label.test(candidate.textContent),
  );
  if (found === undefined) throw new Error(`no button ${String(label)}`);
  return found;
}

/** The card of a repo, by its id (the card shows the name, the full id is its tooltip). */
function card(repo: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`.hf-card-name[title="${repo}"]`);
  const element = found?.closest<HTMLElement>(".hf-card");
  if (!element) throw new Error(`no card ${repo}`);
  return element;
}

/** Opens a card's other sizes. */
async function openVariants(repo = "acme/Model-GGUF") {
  const toggle = card(repo).querySelector<HTMLButtonElement>(".hf-toggle");
  if (toggle === null) throw new Error(`no variants to open on ${repo}`);
  await click(toggle);
}

async function click(target: HTMLElement) {
  act(() => {
    target.click();
  });
  await flush();
}

function type(value: string) {
  const input = document.querySelector<HTMLInputElement>(".launcher-input");
  if (input === null) throw new Error("no field");
  act(() => {
    // React tracks the value itself; only the prototype's setter makes it see the change.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter !== undefined) Reflect.apply(setter, input, [value]);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** A running server that takes models, with the models it has. */
function serverState(models: LocalModel[] = []) {
  return { running: true, models, installs: true as const };
}

function servers(patch: Partial<LocalLlmState>): LocalLlmState {
  const off = { running: false, models: [] };
  return {
    ollama: off,
    lmstudio: off,
    llamaapp: off,
    strata: off,
    unsloth: off,
    magnitude: off,
    ...patch,
  };
}

/** Lets everything through that does not run well here. */
async function showEverything() {
  const filter = document.querySelector<HTMLInputElement>(".hf-filter input");
  if (filter === null) throw new Error("no filter");
  await click(filter);
}

/** Answers the variants of each repo; without an entry the request stays open. */
function hubWith(ids: string[], answers: Record<string, unknown>) {
  const page = { items: ids.map((id) => ({ id, downloads: 1, gated: false })) };
  return hub({
    search: vi.fn(() => Promise.resolve(page)),
    variants: vi.fn((_server: InstallServer, repo: string) =>
      repo in answers ? Promise.resolve(answers[repo]) : new Promise(() => undefined),
    ),
  });
}

describe("the list", () => {
  it("shows the most downloaded models that run well first, and counts the rest", async () => {
    const api = hub();
    await open(api);
    expect(api.search).toHaveBeenCalledWith("ollama", null, null);
    expect(text()).toContain("Add a model to Ollama");
    expect(text()).toContain("Popular on Hugging Face");
    const acme = card("acme/Model-GGUF");
    expect(acme.querySelector("h3")?.textContent).toBe("Model");
    expect(acme.textContent).toContain("by acme");
    // The gated one cannot be installed: it steps back, counted.
    expect(() => card("meta/Gated-GGUF")).toThrow();
    expect(document.querySelector(".hf-hidden")?.textContent).toBe("Hidden: 1");
    expect(document.querySelector<HTMLInputElement>(".hf-filter input")?.checked).toBe(true);
    await showEverything();
    expect(card("meta/Gated-GGUF")).toBeTruthy();
    expect(document.querySelector(".hf-hidden")).toBeNull();
  });

  it("explains the bar's colors, the drive only for Magnitude", async () => {
    await open(hub());
    const legend = () =>
      Array.from(document.querySelectorAll(".hf-legend-item"), (item) => item.textContent);
    expect(legend()).toEqual(["VRAM graphics card, fast", "RAM main memory, slower"]);
    act(() => {
      root.render(null);
    });
    await open(hub(), "magnitude");
    expect(legend()).toHaveLength(3);
    expect(legend()[2]).toBe("SSD drive, slowest");
  });

  it("grows from the top: a later answer waits for the ones before it", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const api = hub({
      search: vi.fn(() =>
        Promise.resolve({
          items: ["a/One-GGUF", "a/Two-GGUF"].map((id) => ({ id, downloads: 1, gated: false })),
        }),
      ),
      variants: vi.fn((_server: InstallServer, repo: string) =>
        repo === "a/Two-GGUF"
          ? Promise.resolve(VARIANTS)
          : new Promise((resolve) => {
              answer = resolve;
            }),
      ),
    });
    await open(api);
    expect(() => card("a/Two-GGUF")).toThrow();
    expect(document.querySelectorAll(".hf-skeleton").length).toBeGreaterThan(0);
    expect(document.querySelector(".hf-list")?.getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      answer(VARIANTS);
      await Promise.resolve();
    });
    await flush();
    expect(
      Array.from(document.querySelectorAll(".hf-card-name"), (name) => name.textContent),
    ).toEqual(["One", "Two"]);
    expect(document.querySelector(".hf-skeleton")).toBeNull();
  });

  it("asks for a few models at a time, never for the whole page", async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `a/M${String(index)}-GGUF`);
    const api = hubWith(ids, {});
    await open(api);
    expect(api.variants).toHaveBeenCalledTimes(3);
  });

  it("stops at the first screen until the list is scrolled", async () => {
    let seen: (entries: { isIntersecting: boolean }[]) => void = () => undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          seen = callback;
        }
        observe() {
          return undefined;
        }
        disconnect() {
          return undefined;
        }
      },
    );
    const ids = Array.from({ length: 20 }, (_, index) => `a/M${String(index)}-GGUF`);
    const api = hubWith(ids, Object.fromEntries(ids.map((id) => [id, VARIANTS])));
    await open(api);
    for (let round = 0; round < 10; round += 1) await flush();
    const cards = () => document.querySelectorAll(".hf-card:not(.hf-skeleton)").length;
    expect(cards()).toBe(6);
    const before = vi.mocked(api.variants).mock.calls.length;
    expect(before).toBeLessThanOrEqual(8);
    act(() => {
      seen([{ isIntersecting: true }]);
    });
    for (let round = 0; round < 10; round += 1) await flush();
    expect(cards()).toBe(12);
  });

  it("offers everything when nothing runs well", async () => {
    const red = VARIANTS.variants[2];
    await open(hubWith(["a/Big-GGUF"], { "a/Big-GGUF": { ...VARIANTS, variants: [red] } }));
    expect(document.querySelector(".hf-card")).toBeNull();
    await click(button("Show all"));
    expect(card("a/Big-GGUF").textContent).toContain("No size runs well on this PC");
    expect(card("a/Big-GGUF").querySelector(".primary-button")).toBeNull();
  });

  it("does not suggest small models to a search for them", async () => {
    const red = { ...VARIANTS, variants: [VARIANTS.variants[2]] };
    await open(hubWith(["a/Big-GGUF"], { "a/Big-GGUF": red }));
    expect(document.querySelector(".hf-state")?.textContent).toContain("Try “Small and fast”");
    await click(button("Small and fast"));
    expect(document.querySelector(".hf-state")?.textContent).toContain("None of the small models");
    expect(document.querySelector(".hf-state")?.textContent).not.toContain("Small and fast");
  });

  it("searches with a quick way in and marks it", async () => {
    const api = hub();
    await open(api);
    expect(button("Popular").getAttribute("aria-pressed")).toBe("true");
    await click(button("Coding"));
    expect(api.search).toHaveBeenLastCalledWith("ollama", "coder", null);
    expect(document.querySelector<HTMLInputElement>(".launcher-input")?.value).toBe("coder");
    expect(button("Coding").getAttribute("aria-pressed")).toBe("true");
    expect(button("Popular").getAttribute("aria-pressed")).toBe("false");
    await click(button("Popular"));
    expect(api.search).toHaveBeenLastCalledWith("ollama", null, null);
  });

  it("searches after the typing rests, and at once on Enter", async () => {
    const api = hub();
    await open(api);
    type("qwen coder");
    expect(api.search).toHaveBeenCalledTimes(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, SEARCH_DELAY_MS + 80));
    });
    await flush();
    expect(api.search).toHaveBeenLastCalledWith("ollama", "qwen coder", null);
    expect(text()).toContain("Results for qwen coder");
    type("llama");
    act(() => {
      document
        .querySelector(".launcher-input")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    expect(api.search).toHaveBeenLastCalledWith("ollama", "llama", null);
  });

  it("loads the next page with the cursor and adds only new models", async () => {
    const search = vi
      .fn()
      .mockResolvedValueOnce(POPULAR)
      .mockResolvedValueOnce({
        items: [
          { id: "acme/Model-GGUF", downloads: 1, gated: false },
          { id: "zed/Other-GGUF", downloads: 2, gated: false },
        ],
      });
    await open(hub({ search }));
    await click(button("Load more"));
    expect(search).toHaveBeenLastCalledWith("ollama", null, "cursor1");
    expect(document.querySelectorAll('.hf-card-name[title="acme/Model-GGUF"]')).toHaveLength(1);
    expect(card("zed/Other-GGUF")).toBeTruthy();
    expect(() => button("Load more")).toThrow();
  });

  it("says so when nothing is found", async () => {
    await open(hub({ search: vi.fn(() => Promise.resolve({ items: [] })) }));
    expect(text()).toContain("Nothing found");
  });
});

/** Presses a button as the keyboard does: it has the focus and loses it when it goes. */
async function press(label: string) {
  const target = button(label);
  target.focus();
  expect(document.activeElement).toBe(target);
  await click(target);
}

/** The focus is inside the dialog, so Escape still closes it. */
function expectEscapeCloses(onClose: () => void) {
  const active = document.activeElement;
  expect(document.querySelector('[role="dialog"]')?.contains(active)).toBe(true);
  act(() => {
    active?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onClose).toHaveBeenCalledTimes(1);
}

/** An observer the test answers: `scroll` brings the list's end into view. */
function stubObserver() {
  let seen: (entries: { isIntersecting: boolean }[]) => void = () => undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        seen = callback;
      }
      observe() {
        return undefined;
      }
      disconnect() {
        return undefined;
      }
    },
  );
  return {
    scroll: async () => {
      act(() => {
        seen([{ isIntersecting: true }]);
      });
      for (let round = 0; round < 10; round += 1) await flush();
    },
  };
}

const cardCount = () => document.querySelectorAll(".hf-card:not(.hf-skeleton)").length;

describe("the focus after a button that goes away", () => {
  it("goes from Load more to the first new model", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const search = vi
      .fn()
      .mockResolvedValueOnce(POPULAR)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
    const { onClose } = await open(hub({ search }));
    await press("Load more");
    // Meanwhile the list holds it.
    expect(document.activeElement).toBe(document.querySelector(".hf-list"));
    await act(async () => {
      answer({ items: [{ id: "zed/Other-GGUF", downloads: 2, gated: false }] });
      await Promise.resolve();
    });
    await flush();
    expect(document.activeElement).toBe(card("zed/Other-GGUF"));
    expectEscapeCloses(onClose);
  });

  it("comes back to Load more when the next page fails", async () => {
    const search = vi
      .fn()
      .mockResolvedValueOnce(POPULAR)
      .mockImplementationOnce(() => rejectWith({ code: "offline" }));
    const { onClose } = await open(hub({ search }));
    await press("Load more");
    expect(document.activeElement).toBe(button("Load more"));
    expectEscapeCloses(onClose);
  });

  it("goes from Show to the first size that was hidden", async () => {
    const { onClose } = await open(hub());
    await openVariants();
    await press("Show");
    expect(document.activeElement).toBe(document.querySelectorAll(".hf-variant")[1]);
    expectEscapeCloses(onClose);
  });

  it("stays on the card whose sizes are asked for again", async () => {
    const variants = vi
      .fn()
      .mockImplementationOnce(() => rejectWith({ code: "notFound" }))
      .mockResolvedValueOnce(VARIANTS);
    const { onClose } = await open(hub({ variants }));
    await press("Try again");
    expect(document.activeElement).toBe(card("acme/Model-GGUF"));
    expectEscapeCloses(onClose);
  });

  it("goes from a failed search's Try again to the first model", async () => {
    const search = vi
      .fn()
      .mockImplementationOnce(() => rejectWith({ code: "offline" }))
      .mockResolvedValueOnce(POPULAR);
    const { onClose } = await open(hub({ search }));
    await press("Try again");
    expect(document.activeElement).toBe(card("acme/Model-GGUF"));
    expectEscapeCloses(onClose);
  });

  it("goes from the outage's Try again to the first model it brings", async () => {
    const page = {
      items: ["a/One-GGUF", "a/Two-GGUF"].map((id) => ({ id, downloads: 1, gated: false })),
    };
    let down = true;
    const variants = vi.fn((_server: InstallServer, repo: string) =>
      down && repo === "a/Two-GGUF"
        ? rejectWith({ code: "rateLimited" })
        : Promise.resolve(VARIANTS),
    );
    const { onClose } = await open(hub({ search: vi.fn(() => Promise.resolve(page)), variants }));
    expect(cardCount()).toBe(1);
    down = false;
    await press("Try again");
    expect(document.activeElement).toBe(card("a/Two-GGUF"));
    expectEscapeCloses(onClose);
  });

  it("goes from Show all to the first model", async () => {
    const red = VARIANTS.variants[2];
    const { onClose } = await open(
      hubWith(["a/Big-GGUF"], { "a/Big-GGUF": { ...VARIANTS, variants: [red] } }),
    );
    await press("Show all");
    expect(document.activeElement).toBe(card("a/Big-GGUF"));
    expectEscapeCloses(onClose);
  });
});

describe("a new try keeps the list", () => {
  const ids = ["a", "b", "c", "d", "e"].map((name) => `a/${name}-GGUF`);
  const page = { items: ids.map((id) => ({ id, downloads: 1, gated: false })) };

  it("keeps every card and the open sizes while one card asks again", async () => {
    let answer: (value: unknown) => void = () => undefined;
    let failed = false;
    const variants = vi.fn((_server: InstallServer, repo: string) => {
      if (repo !== "a/b-GGUF") return Promise.resolve(VARIANTS);
      if (failed) {
        return new Promise((resolve) => {
          answer = resolve;
        });
      }
      failed = true;
      return rejectWith({ code: "notFound" });
    });
    await open(hub({ search: vi.fn(() => Promise.resolve(page)), variants }));
    await flush();
    await openVariants("a/d-GGUF");
    expect(cardCount()).toBe(5);
    await click(button("Try again"));
    expect(cardCount()).toBe(5);
    expect(card("a/b-GGUF").textContent).toContain("Loading …");
    expect(card("a/d-GGUF").querySelector(".hf-sizes")).not.toBeNull();
    await act(async () => {
      // Even when it turns out too big: what the person asked for does not vanish.
      answer({ ...VARIANTS, variants: [VARIANTS.variants[2]] });
      await Promise.resolve();
    });
    expect(cardCount()).toBe(5);
    expect(card("a/b-GGUF").textContent).toContain("No size runs well on this PC");
  });

  it("asks after an outage only for what it cut off", async () => {
    let down = true;
    const variants = vi.fn((_server: InstallServer, repo: string) => {
      if (repo === "a/a-GGUF") return rejectWith({ code: "notFound" });
      if (down && repo === "a/e-GGUF") return rejectWith({ code: "offline" });
      return Promise.resolve(VARIANTS);
    });
    await open(hub({ search: vi.fn(() => Promise.resolve(page)), variants }));
    await flush();
    expect(cardCount()).toBe(4);
    down = false;
    variants.mockClear();
    const retry = document.querySelector<HTMLButtonElement>(".hf-more button");
    if (retry === null) throw new Error("no retry");
    await click(retry);
    expect(variants.mock.calls).toEqual([["ollama", "a/e-GGUF"]]);
    expect(cardCount()).toBe(5);
  });
});

describe("for a screen reader", () => {
  const ids = Array.from({ length: 20 }, (_, index) => `a/M${String(index)}-GGUF`);
  const big = { ...VARIANTS, variants: [VARIANTS.variants[2]] };
  const status = () => document.querySelector(".hf-toolbar + [role='status']")?.textContent;
  const busy = () => document.querySelector(".hf-list")?.getAttribute("aria-busy");

  it("is done after the first models although more wait below, and says how many there are", async () => {
    const observer = stubObserver();
    const answers = Object.fromEntries(ids.map((id, index) => [id, index === 1 ? big : VARIANTS]));
    await open(hubWith(ids, answers));
    for (let round = 0; round < 10; round += 1) await flush();
    expect(cardCount()).toBe(6);
    expect(busy()).toBe("false");
    expect(status()).toBe("Models shown: 6, hidden: 1");
    await observer.scroll();
    expect(busy()).toBe("false");
    expect(status()).toBe("Models shown: 12, hidden: 1");
  });

  it("is busy while the models are asked for", async () => {
    stubObserver();
    await open(hubWith(ids, {}));
    expect(busy()).toBe("true");
    expect(status()).toBe("");
  });

  it("brings more models when the focus reaches the last one", async () => {
    stubObserver();
    await open(hubWith(ids, Object.fromEntries(ids.map((id) => [id, VARIANTS]))));
    for (let round = 0; round < 10; round += 1) await flush();
    act(() => {
      card("a/M5-GGUF").querySelector<HTMLButtonElement>(".hf-install")?.focus();
    });
    for (let round = 0; round < 10; round += 1) await flush();
    expect(cardCount()).toBe(12);
  });
});

describe("errors", () => {
  it("names a missing connection kindly and retries", async () => {
    const search = vi
      .fn()
      .mockImplementationOnce(() => rejectWith({ code: "offline" }))
      .mockResolvedValueOnce(POPULAR);
    await open(hub({ search }));
    expect(text()).toContain("No connection to Hugging Face");
    await click(button("Try again"));
    expect(card("acme/Model-GGUF")).toBeTruthy();
  });

  it("names the rate limit", async () => {
    await open(hub({ search: vi.fn(() => rejectWith({ code: "rateLimited" })) }));
    expect(text()).toContain("limiting requests from this computer");
  });

  it("treats an answer it cannot read as an unexpected answer, not a crash", async () => {
    await open(hub({ search: vi.fn(() => Promise.resolve("nonsense")) }));
    expect(text()).toContain("answered unexpectedly");
  });
});

describe("a card", () => {
  it("offers the recommended size with one button, its size, its quality and its memory", async () => {
    const api = hub();
    await open(api);
    // Only the open repo is asked; the gated one has nothing to ask.
    expect(api.variants).toHaveBeenCalledTimes(1);
    expect(api.variants).toHaveBeenCalledWith("ollama", "acme/Model-GGUF");
    const acme = card("acme/Model-GGUF");
    const cell = (name: string) => acme.querySelector(`.hf-row > .${name}`);
    // Dots, color class and the word: the light never relies on color alone.
    expect(cell("hf-speed")?.querySelector(".fit-green")?.textContent).toBe("●●●");
    expect(cell("hf-speed")?.querySelector(".hf-fit-word")?.textContent).toBe("Smooth");
    expect(
      cell("hf-memory")?.querySelector(".mem-text")?.textContent.replaceAll("\u00a0", " "),
    ).toBe("about 7 GB VRAM");
    expect(cell("hf-size")?.textContent).toBe("6 GBvery good quality");
    expect(acme.querySelectorAll(".hf-install")).toHaveLength(1);
    expect(acme.querySelector(".hf-install")?.textContent).toBe("Install");
    expect(acme.querySelector(".hf-install")?.className).toContain("primary-button");
    // The technical side waits behind the other sizes.
    expect(acme.textContent).not.toContain("Q6_K");
    expect(acme.textContent).not.toContain("License");
    expect(document.querySelector(".hf-sizes")).toBeNull();
  });

  it("shows the light alone when the split is not known", async () => {
    const [first] = VARIANTS.variants;
    const fit = { level: "green", need: 7 * GIB, vram: 12 * GIB, ram: 32 * GIB };
    await open(
      hubWith(["a/M-GGUF"], { "a/M-GGUF": { ...VARIANTS, variants: [{ ...first, fit }] } }),
    );
    expect(card("a/M-GGUF").querySelector(".mem-split")).toBeNull();
    expect(card("a/M-GGUF").querySelector(".hf-fit-word")?.textContent).toBe("Smooth");
    // One size only: nothing else to choose, but the details stay in reach.
    expect(card("a/M-GGUF").querySelector(".hf-toggle")?.textContent).toBe("Details");
  });

  it("marks a model Ollama already has, with where it lies while it is loaded", async () => {
    local.state = servers({
      ollama: serverState([
        {
          id: "hf.co/acme/Model-GGUF:Q6_K",
          label: "Model",
          loaded: true,
          memory: { vram: 5 * GIB, ram: 2 * GIB, disk: 0 },
        },
      ]),
    });
    await open(hub());
    const acme = card("acme/Model-GGUF");
    expect(acme.querySelector(".hf-done")?.textContent).toBe("Installed");
    expect(acme.querySelector(".hf-install")).toBeNull();
    expect(acme.querySelector(".mem-split.measured")?.textContent.replaceAll("\u00a0", " ")).toBe(
      "5 GB VRAM · 2 GB RAM",
    );
  });

  it("shows the line alone when only variants Ollama cannot load are left", async () => {
    await open(
      hub({ variants: vi.fn(() => Promise.resolve({ ...VARIANTS, variants: [], multiFile: 3 })) }),
    );
    await showEverything();
    expect(text()).toContain("3 sizes are made of several files, which Ollama cannot load.");
    expect(text()).not.toContain("no size that can be installed");
    expect(document.querySelector(".hf-toggle")).toBeNull();
  });

  it("marks a gated model at once, says why and offers no install", async () => {
    const api = hub();
    await open(api);
    await showEverything();
    const gated = card("meta/Gated-GGUF");
    expect(gated.querySelector(".hf-badge")?.textContent).toBe("Gated");
    expect(gated.textContent).toContain("sign in there and accept its terms");
    expect(gated.querySelector("button")).toBeNull();
    expect(api.variants).not.toHaveBeenCalledWith("ollama", "meta/Gated-GGUF");
  });

  it("names a repo that turns out gated only when the backend says so", async () => {
    await open(
      hub({
        variants: vi.fn(() => Promise.resolve({ ...VARIANTS, gated: true, variants: [] })),
      }),
    );
    await showEverything();
    const acme = card("acme/Model-GGUF");
    expect(acme.textContent).toContain("sign in there and accept its terms");
    expect(acme.querySelector(".hf-badge")?.textContent).toBe("Gated");
    expect(acme.querySelector("button")).toBeNull();
  });

  it("reports a failed variant list with a retry", async () => {
    const variants = vi
      .fn()
      .mockImplementationOnce(() => rejectWith({ code: "notFound" }))
      .mockResolvedValueOnce(VARIANTS);
    await open(hub({ variants }));
    expect(text()).toContain("The model was not found");
    await click(button("Try again"));
    expect(card("acme/Model-GGUF").querySelector(".hf-install")).not.toBeNull();
  });
});

describe("the size of the dialog", () => {
  const frame = () => document.querySelector<HTMLElement>(".dialog-frame");

  it("opens at its new standard size once, then keeps the one chosen", async () => {
    // Chosen for the narrower dialog of before.
    localStorage.setItem("hangar.dialogSize.hf-dialog", '{"width":640,"height":500}');
    await open(hub());
    expect(frame()?.style.width).toBe("");
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    localStorage.setItem("hangar.dialogSize.hf-dialog@2", '{"width":900,"height":600}');
    await open(hub());
    expect(frame()?.style.width).toBe("900px");
    localStorage.clear();
  });
});

describe("the columns", () => {
  const COLUMNS = ["hf-what", "hf-speed", "hf-memory", "hf-size", "hf-action"];
  const columnsOf = (row: Element | null | undefined) =>
    Array.from(row?.children ?? [], (cell) => cell.classList[0]);

  it("gives every row the same cells: the headings, a model, its other sizes, a placeholder", async () => {
    await open(hub());
    await openVariants();
    await click(button("Show"));
    expect(document.querySelector(".hf-table")?.getAttribute("role")).toBe("table");
    const rows = Array.from(document.querySelectorAll(".hf-list .hf-row"));
    // The headings, the model and its two other sizes.
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.getAttribute("role")).toBe("row");
      expect(columnsOf(row)).toEqual(COLUMNS);
    }
    const headings = Array.from(document.querySelectorAll('[role="columnheader"]'));
    expect(headings.map((heading) => heading.textContent)).toEqual([
      "Model",
      "Speed",
      "Memory",
      "Download",
      "Install",
    ]);
  });

  it("has its headings and their widths before the first model is there", async () => {
    await open(hub({ search: vi.fn(() => new Promise(() => undefined)) }));
    expect(columnsOf(document.querySelector(".hf-skeleton .hf-row"))).toEqual(COLUMNS);
    const widest = (column: string) =>
      Array.from(document.querySelectorAll(`.hf-list .${column} .hf-widest > span`), (span) =>
        span.getAttribute("data-text"),
      );
    // The button's column fits each of its states.
    expect(widest("hf-action")).toEqual(["Install", "Running …", "Installed", "Cancel", "Close"]);
    expect(widest("hf-speed")).toEqual(["Smooth", "Slow", "Too big", "Size unknown"]);
    expect(document.querySelector(".hf-widest")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("puts a download at the foot of the dialog, not above the list", async () => {
    await open(hub());
    const list = document.querySelector(".hf-list");
    const before = list?.previousElementSibling;
    act(() => {
      acceptInstall(PROGRESS);
    });
    const downloads = document.querySelector(".hf-downloads");
    const blocks = Array.from(document.querySelectorAll(".hf-list, .hf-activity, .hf-footer"));
    expect(blocks.map((block) => block.className)).toEqual(["hf-list", "hf-activity", "hf-footer"]);
    expect(blocks[1]?.contains(downloads)).toBe(true);
    // In the list's columns, as is the last line with its note and "Close".
    expect(downloads?.querySelector(".hf-widths")).not.toBeNull();
    const foot = document.querySelector(".hf-footer");
    expect(foot?.querySelector(".hf-widths")).not.toBeNull();
    expect(foot?.querySelector(".hf-foot")?.textContent).toBe(
      "You can close this window, the download carries on.Close",
    );
    expect(document.querySelector(".hf-list")).toBe(list);
    expect(list?.previousElementSibling).toBe(before);
  });
});

describe("the other sizes", () => {
  it("lists size, quality, light and action, and holds back the one too big", async () => {
    await open(hub());
    const toggle = card("acme/Model-GGUF").querySelector(".hf-toggle");
    expect(toggle?.textContent).toBe("Other sizes (2)");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    await openVariants();
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    const sizes = document.getElementById(toggle?.getAttribute("aria-controls") ?? "");
    expect(sizes?.className).toBe("hf-sizes");
    // The recommended size stays where it was: one strong button per card.
    expect(card("acme/Model-GGUF").querySelectorAll(".primary-button")).toHaveLength(1);
    const rows = Array.from(document.querySelectorAll(".hf-variant"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.querySelector("strong")?.textContent).toBe("4 GB");
    expect(rows[0]?.querySelector(".hf-quality")?.textContent).toBe("good quality");
    expect(rows[0]?.querySelector(".hf-quant")?.textContent).toBe("Version: Q4_K_M");
    expect(rows[0]?.querySelector(".hf-fit-word")?.textContent).toBe("Smooth");
    expect(rows[0]?.querySelector("button")?.className).toContain("secondary-button");
    expect(rows[0]?.querySelector("button")?.getAttribute("aria-label")).toBe(
      "Install in Ollama: Model, Q4_K_M",
    );
    expect(document.querySelector(".hf-details")?.textContent).toBe(
      "Version: Q6_K1.2M downloadsLicense: mit",
    );
    expect(text()).toContain("One more size is too big for this PC and hidden.");
    await click(button("Show"));
    const all = Array.from(document.querySelectorAll(".hf-variant"));
    expect(all).toHaveLength(2);
    expect(all[1]?.textContent).toContain("Too big for your PC");
    expect(all[1]?.querySelector(".hf-quality")?.textContent).toBe("best quality");
    expect(all[1]?.querySelector(".hf-quant")?.textContent).toBe("Version: BF16");
  });

  it("counts several variants held back in the plural", async () => {
    const red = VARIANTS.variants[2];
    const api = hub({
      variants: vi.fn(() =>
        Promise.resolve({
          ...VARIANTS,
          variants: [...VARIANTS.variants, { ...red, quant: "F32", size: 60 * GIB }],
        }),
      ),
    });
    await open(api);
    await openVariants();
    expect(text()).toContain("2 more sizes are too big for this PC and hidden.");
  });

  it("tells Ollama's user about variants it cannot load, in the singular", async () => {
    const api = hub({
      variants: vi.fn(() => Promise.resolve({ ...VARIANTS, multiFile: 1 })),
    });
    await open(api, "ollama");
    await openVariants();
    expect(document.querySelector(".hf-sizes")?.textContent).toContain(
      "One size is made of several files, which Ollama cannot load.",
    );
  });

  it("shows no such line for LM Studio, which loads every variant", async () => {
    const api = hub();
    await open(api, "lmstudio");
    await openVariants();
    expect(api.variants).toHaveBeenCalledWith("lmstudio", "acme/Model-GGUF");
    expect(text()).not.toContain("several files");
    expect(text()).not.toContain("Several files");
  });
});

const PROGRESS = {
  job: 101,
  server: "ollama",
  repo: "acme/Model-GGUF",
  quant: "Q6_K",
  phase: "downloading",
  done: 3 * GIB,
  total: 6 * GIB,
};

describe("installing", () => {
  const strong = () => {
    const found = document.querySelector<HTMLButtonElement>(".hf-install.primary-button");
    if (found === null) throw new Error("no strong button");
    return found;
  };

  it("asks the backend with the repo and the variant and keeps the focus on the button", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const install = vi.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await open(hub({ install }));
    expect(strong().getAttribute("aria-label")).toBe("Install in Ollama: Model, Q6_K");
    strong().focus();
    await click(strong());
    expect(install).toHaveBeenCalledWith("ollama", "acme/Model-GGUF", "Q6_K");
    expect(strong().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(strong());
    // A second click starts nothing.
    await click(strong());
    expect(install).toHaveBeenCalledTimes(1);
    await act(async () => {
      answer({ ...PROGRESS, job: 100, phase: "starting", done: 0, total: 0 });
      await Promise.resolve();
    });
    expect(document.querySelector(".hf-download-name")?.textContent).toBe("Model");
    expect(strong().textContent).toBe("Running …");
  });

  it("names LM Studio when it is LM Studio's dialog", async () => {
    const api = hub();
    await open(api, "lmstudio");
    expect(text()).toContain("Add a model to LM Studio");
    expect(strong().getAttribute("aria-label")).toBe("Install in LM Studio: Model, Q6_K");
    await click(strong());
    expect(api.install).toHaveBeenCalledWith("lmstudio", "acme/Model-GGUF", "Q6_K");
  });

  it("shows percent, size and remaining time, and in Ollama a way to cancel", async () => {
    const api = hub();
    await open(api);
    await openVariants();
    act(() => {
      acceptInstall({ ...PROGRESS, etaSeconds: 125, bytesPerSecond: 1000 });
    });
    const bar = document.querySelector('.hf-downloads [role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("50");
    expect(text()).toContain("50 % of 6 GB · 3 min left");
    expect(text()).toContain("You can close this window, the download carries on.");
    // The running variant cannot be started a second time; the other one still can.
    expect(strong().getAttribute("aria-disabled")).toBe("true");
    expect(strong().textContent).toBe("Running …");
    expect(document.querySelector(".hf-variant button")?.getAttribute("aria-disabled")).toBe(
      "false",
    );
    await click(button("Cancel"));
    expect(api.cancel).toHaveBeenCalledWith(101);
  });

  it("keeps a download in sight while another search is shown", async () => {
    await open(hub());
    act(() => {
      acceptInstall(PROGRESS);
    });
    await click(button("Coding"));
    expect(document.querySelector(".hf-downloads")?.textContent).toContain("Model");
  });

  it("says honestly that LM Studio keeps downloading when the dialog closes, with no cancel", async () => {
    const api = hub();
    await open(api, "lmstudio");
    act(() => {
      acceptInstall({
        job: 102,
        server: "lmstudio",
        repo: "acme/Model-GGUF",
        quant: "Q6_K",
        phase: "downloading",
        done: 1,
        total: 100,
      });
    });
    expect(text()).toContain("You can close this window, the download carries on.");
    expect(() => button("Cancel")).toThrow();
  });

  it("says what comes next once it is done, until it is dismissed", async () => {
    await open(hub());
    act(() => {
      acceptInstall({ ...PROGRESS, job: 103 });
    });
    act(() => {
      acceptInstall({ ...PROGRESS, job: 103, phase: "done", done: 1, total: 1 });
    });
    expect(document.querySelector('.hf-downloads [role="status"]')?.textContent).toBe(
      "Installed. Start a session now and pick the model in the agent's model menu.",
    );
    expect(document.querySelector(".hf-done")?.textContent).toBe("Installed");
    const dismiss = document.querySelector<HTMLButtonElement>(".hf-dismiss");
    expect(dismiss?.getAttribute("aria-label")).toBe("Dismiss");
    if (dismiss !== null) await click(dismiss);
    expect(document.querySelector(".hf-downloads")).toBeNull();
  });

  /** The dialog again, with the state the server has now. */
  async function serverHas(api: HubApi, server: "ollama" | "magnitude", models: LocalModel[]) {
    local.state = servers({ [server]: serverState(models) });
    await open(api, server);
  }
  const NAMES = {
    ollama: "hf.co/acme/Model-GGUF:Q6_K",
    magnitude: "hf:acme/Model-GGUF/Model-Q6_K.gguf",
  };

  it.each(["ollama", "magnitude"] as const)(
    "lets the list of %s say what is installed, without a jump back in between",
    async (server) => {
      const api = hub();
      await serverHas(api, server, []);
      act(() => {
        acceptInstall({ ...PROGRESS, job: 120, server });
      });
      act(() => {
        acceptInstall({ ...PROGRESS, job: 120, server, phase: "done" });
      });
      // The list does not know it yet: the installation itself counts, dismissed or not.
      expect(document.querySelector(".hf-done")).not.toBeNull();
      const dismiss = document.querySelector<HTMLButtonElement>(".hf-dismiss");
      if (dismiss !== null) await click(dismiss);
      expect(document.querySelector(".hf-done")).not.toBeNull();
      await serverHas(api, server, [{ id: NAMES[server], label: "Model", loaded: false }]);
      expect(document.querySelector(".hf-done")).not.toBeNull();
      // Removed again: it can be installed again.
      await serverHas(api, server, []);
      expect(document.querySelector(".hf-done")).toBeNull();
      expect(strong().textContent).toBe("Install");
    },
  );

  it("offers a model again that was removed while the dialog was closed", async () => {
    store.accept({ ...PROGRESS, phase: "done" });
    await serverHas(hub(), "ollama", []);
    expect(strong().textContent).toBe("Install");
  });

  it("believes the installation in LM Studio, whose list does not tell the variant", async () => {
    store.accept({ ...PROGRESS, server: "lmstudio", phase: "done" });
    local.state = servers({ lmstudio: serverState() });
    await open(hub(), "lmstudio");
    expect(document.querySelector(".hf-done")).not.toBeNull();
  });

  it("says a refused new try once, in the row that offers it", async () => {
    await open(hub({ install: vi.fn(() => rejectWith({ code: "serverGone" })) }));
    act(() => {
      acceptInstall({ ...PROGRESS, job: 121 });
    });
    act(() => {
      acceptInstall({ ...PROGRESS, job: 121, phase: "failed", error: { code: "diskFull" } });
    });
    await press("Try again");
    const alerts = Array.from(document.querySelectorAll('[role="alert"]'));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain("Ollama is not answering any more");
    expect(alerts[0]?.closest(".hf-downloads")).not.toBeNull();
    expect(document.activeElement).toBe(button("Try again"));
  });

  it("does not bring up what ended before the dialog opened", async () => {
    store.accept({ ...PROGRESS, phase: "failed", error: { code: "diskFull" } });
    await open(hub());
    expect(document.querySelector(".hf-downloads")).toBeNull();
  });

  it("explains a failed installation and offers to try again", async () => {
    const api = hub();
    await open(api);
    act(() => {
      acceptInstall({ ...PROGRESS, job: 104 });
    });
    act(() => {
      acceptInstall({
        job: 104,
        server: "ollama",
        repo: "acme/Model-GGUF",
        quant: "Q6_K",
        phase: "failed",
        done: 0,
        total: 0,
        error: { code: "diskFull" },
      });
    });
    expect(text()).toContain("There is not enough space on the disk");
    await click(button("Try again"));
    expect(api.install).toHaveBeenCalledWith("ollama", "acme/Model-GGUF", "Q6_K");
  });

  it("shows a refusal of the start and keeps the button", async () => {
    const api = hub({ install: vi.fn(() => rejectWith({ code: "serverGone" })) });
    await open(api);
    await openVariants();
    // The button says only "Install"; its accessible name names the program and the variant.
    const quiet = () => {
      const found = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Install in Ollama: Model, Q4_K_M"]',
      );
      if (found === null) throw new Error("no install button for Q4_K_M");
      return found;
    };
    expect(quiet().textContent).toBe("Install");
    await click(quiet());
    expect(api.install).toHaveBeenCalledWith("ollama", "acme/Model-GGUF", "Q4_K_M");
    expect(text()).toContain("Ollama is not answering any more");
    expect(quiet().getAttribute("aria-disabled")).toBe("false");
  });

  it("treats a cancelled installation as no error and offers it again", async () => {
    await open(hub());
    act(() => {
      acceptInstall({ ...PROGRESS, job: 105 });
    });
    act(() => {
      acceptInstall({
        job: 105,
        server: "ollama",
        repo: "acme/Model-GGUF",
        quant: "Q6_K",
        phase: "failed",
        done: 0,
        total: 0,
        error: { code: "cancelled" },
      });
    });
    expect(text()).toContain("Cancelled. What was already downloaded is kept");
    expect(document.querySelector(".hf-note.error-text")).toBeNull();
    expect(strong().textContent).toBe("Install");
  });
});

describe("Magnitude", () => {
  const view = (phase: string, done = 0) => ({
    job: 301,
    server: "magnitude",
    repo: "acme/Model-GGUF",
    quant: "Q6_K",
    phase,
    done,
    total: 100,
  });

  it("asks Magnitude's search and says that it checks the models", async () => {
    const api = hub({ search: vi.fn(() => new Promise(() => undefined)) });
    await open(api, "magnitude");
    expect(api.search).toHaveBeenCalledWith("magnitude", null, null);
    expect(document.querySelector(".hf-checking")?.textContent).toContain("Magnitude");
  });

  it("cancels a download once, and says that it is discarded", async () => {
    const api = hub();
    await open(api, "magnitude");
    act(() => {
      acceptInstall(view("downloading", 40));
    });
    act(() => {
      button("Cancel").click();
    });
    expect(api.cancel).toHaveBeenCalledWith(301);
    expect(button("Cancel").getAttribute("aria-disabled")).toBe("true");
    act(() => {
      acceptInstall({ ...view("failed"), error: { code: "cancelled" } });
    });
    expect(text()).toContain("discarded");
    expect(text()).not.toContain("continues next time");
  });

  it("frees the button and says so when Magnitude did not cancel", async () => {
    await open(hub(), "magnitude");
    act(() => {
      acceptInstall({ ...view("downloading", 40), job: 303 });
    });
    act(() => {
      button("Cancel").click();
    });
    expect(button("Cancel").getAttribute("aria-disabled")).toBe("true");
    act(() => {
      acceptInstall({ ...view("downloading", 41), job: 303, cancelRefused: 1 });
    });
    expect(button("Cancel").getAttribute("aria-disabled")).toBe("false");
    expect(text()).toContain("could not be cancelled");
    act(() => {
      button("Cancel").click();
    });
    expect(button("Cancel").getAttribute("aria-disabled")).toBe("true");
    expect(text()).not.toContain("could not be cancelled");
  });

  it("frees the button when the request itself fails", async () => {
    await open(hub({ cancel: vi.fn(() => rejectWith({ code: "invalid" })) }), "magnitude");
    act(() => {
      acceptInstall({ ...view("downloading", 40), job: 304 });
    });
    act(() => {
      button("Cancel").click();
    });
    await flush();
    expect(button("Cancel").getAttribute("aria-disabled")).toBe("false");
    expect(text()).toContain("could not be cancelled");
  });

  it("says what happens after the download, with nothing left to cancel", async () => {
    await open(hub(), "magnitude");
    act(() => {
      acceptInstall({ ...view("finishing"), job: 305 });
    });
    expect(text()).toContain("preparing the model for this computer");
    expect(() => button("Cancel")).toThrow();
  });
});

describe("the switch between the servers", () => {
  const options = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>('.hf-head input[type="radio"]'));

  it("offers only running servers that take models, and searches anew for the chosen one", async () => {
    local.state = servers({
      ollama: serverState(),
      magnitude: serverState(),
      unsloth: { running: true, models: [] },
    });
    const api = hub();
    await open(api);
    expect(options().map((option) => option.closest("label")?.textContent)).toEqual([
      "Ollama",
      "Magnitude",
    ]);
    type("qwen");
    act(() => {
      document
        .querySelector(".launcher-input")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    const other = options()[1];
    if (other === undefined) throw new Error("no Magnitude");
    await click(other);
    expect(text()).toContain("Add a model to Magnitude");
    // The search text stays.
    expect(api.search).toHaveBeenLastCalledWith("magnitude", "qwen", null);
    expect(api.variants).toHaveBeenLastCalledWith("magnitude", "acme/Model-GGUF");
  });

  it("shows no switch with one server", async () => {
    local.state = servers({ ollama: serverState() });
    await open(hub());
    expect(options()).toHaveLength(0);
  });
});

describe("closing", () => {
  it("closes with the button", async () => {
    const { onClose } = await open(hub());
    await click(button("Close"));
    expect(onClose).toHaveBeenCalled();
  });
});
