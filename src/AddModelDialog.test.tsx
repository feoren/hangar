// @vitest-environment happy-dom

// "Add model" from Hugging Face (wiki page `model-install`): the popular list as cards, the
// search, the summary a closed card shows, the variant table with its light and quality word,
// installing with a click, the progress on the card, the errors and the gated notice. The backend
// is answered from fixtures; nothing here touches the network.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AddModelDialog, SEARCH_DELAY_MS, type HubApi } from "./AddModelDialog";
import { createTranslator, I18nContext } from "./i18n";
import type { InstallServer } from "./localLlm";
import { acceptInstall } from "./useModelInstalls";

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
      fit: { level: "green", need: 7 * GIB, vram: 12 * GIB, ram: 32 * GIB },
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

/** Opens a card's variant table. */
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

describe("the list", () => {
  it("shows the most downloaded models first, with downloads and license", async () => {
    const api = hub();
    await open(api);
    expect(api.search).toHaveBeenCalledWith("ollama", null, null);
    expect(text()).toContain("Popular on Hugging Face");
    expect(card("acme/Model-GGUF").querySelector("h3")?.textContent).toBe("Model-GGUF");
    expect(text()).toContain("by acme · 1.2M downloads · License: mit");
    expect(text()).toContain("License unknown");
    expect(text()).toContain("Add a model to Ollama");
    // The legend says once what the lights mean.
    expect(document.querySelector(".hf-legend")?.textContent).toContain(
      "Smooth fits in the graphics card",
    );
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

describe("the closed card", () => {
  it("counts the variants per light and offers the recommended one with its size", async () => {
    const api = hub();
    await open(api);
    // Only the open repo is asked; the gated one has nothing to ask.
    expect(api.variants).toHaveBeenCalledTimes(1);
    expect(api.variants).toHaveBeenCalledWith("ollama", "acme/Model-GGUF");
    const acme = card("acme/Model-GGUF");
    const counts = Array.from(acme.querySelectorAll(".hf-count")).map((chip) => [
      chip.className,
      chip.querySelector(".hf-count-text")?.textContent,
    ]);
    // Dots, color class and the word: the light never relies on color alone.
    expect(counts).toEqual([
      ["hf-count fit-green", "Smooth: 2"],
      ["hf-count fit-red", "Too big: 1"],
    ]);
    const pick = acme.querySelector(".hf-pick");
    expect(pick?.textContent).toContain("Recommended");
    expect(pick?.textContent).toContain("Q6_K");
    expect(pick?.textContent).toContain("very good · 6 GB");
    expect(pick?.querySelector("button")?.className).toBe("primary-button");
    // Closed, no table yet.
    expect(document.querySelector(".hf-table")).toBeNull();
  });

  it("asks for a card's variants only once it comes into view", async () => {
    const seen: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          seen.push(callback);
        }
        observe() {
          return undefined;
        }
        disconnect() {
          return undefined;
        }
      },
    );
    const api = hub();
    await open(api);
    expect(api.variants).not.toHaveBeenCalled();
    expect(card("acme/Model-GGUF").textContent).toContain("Loading variants");
    act(() => {
      for (const callback of seen) callback([{ isIntersecting: true }]);
    });
    await flush();
    expect(api.variants).toHaveBeenCalledWith("ollama", "acme/Model-GGUF");
  });

  it("says so when no variant runs well, without a strong button", async () => {
    const red = VARIANTS.variants[2];
    await open(hub({ variants: vi.fn(() => Promise.resolve({ ...VARIANTS, variants: [red] })) }));
    expect(card("acme/Model-GGUF").textContent).toContain("No variant runs well on this PC");
    expect(card("acme/Model-GGUF").querySelector(".primary-button")).toBeNull();
  });

  it("names variants Ollama cannot load right in the summary, with the reason", async () => {
    await open(hub({ variants: vi.fn(() => Promise.resolve({ ...VARIANTS, multiFile: 2 })) }));
    const chip = card("acme/Model-GGUF").querySelector(".hf-count-multi");
    expect(chip?.textContent).toContain("Cannot load (several files): 2");
    expect(chip?.getAttribute("title")).toBe(
      "2 variants are made of several files, which Ollama cannot load.",
    );
  });

  it("shows the line alone when only such variants are left", async () => {
    await open(
      hub({ variants: vi.fn(() => Promise.resolve({ ...VARIANTS, variants: [], multiFile: 3 })) }),
    );
    expect(text()).toContain("3 variants are made of several files, which Ollama cannot load.");
    expect(text()).not.toContain("no variant that can be installed");
    expect(document.querySelector(".hf-toggle")).toBeNull();
  });

  it("marks a gated model at once, says why and offers no install", async () => {
    const api = hub();
    await open(api);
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
    expect(card("acme/Model-GGUF").querySelector(".hf-pick")).not.toBeNull();
  });
});

describe("the variant table", () => {
  it("lists light, quantization with its quality, size and action, and holds back the one too big", async () => {
    await open(hub());
    await openVariants();
    const toggle = card("acme/Model-GGUF").querySelector(".hf-toggle");
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    // Opened, the table carries the recommended variant: one strong button per card.
    expect(card("acme/Model-GGUF").querySelector(".hf-pick")).toBeNull();
    expect(card("acme/Model-GGUF").querySelectorAll(".primary-button")).toHaveLength(1);
    expect(
      Array.from(document.querySelectorAll(".hf-table th")).map((cell) => cell.textContent),
    ).toEqual(["Fit", "Variant", "Size", "Action"]);
    const rows = Array.from(document.querySelectorAll(".hf-variant"));
    expect(rows.map((row) => row.querySelector(".hf-quant")?.textContent)).toEqual([
      "Q6_K",
      "Q4_K_M",
    ]);
    expect(rows.map((row) => row.querySelector(".hf-quality")?.textContent)).toEqual([
      "very good",
      "good",
    ]);
    expect(rows[0]?.textContent).toContain("Recommended");
    expect(rows[0]?.textContent).toContain("6 GB");
    expect(rows[0]?.querySelector(".hf-fit")?.className).toContain("fit-green");
    expect(rows[0]?.textContent).toContain("Smooth");
    expect(rows[1]?.textContent).not.toContain("Recommended");
    // Only the recommended variant gets the strong button.
    expect(rows[0]?.querySelector("button")?.className).toBe("primary-button");
    expect(rows[1]?.querySelector("button")?.className).toBe("secondary-button");
    expect(rows[1]?.querySelector("button")?.getAttribute("aria-label")).toBe(
      "Install in Ollama: Q4_K_M",
    );
    expect(text()).toContain("One larger variant is too big for this PC and hidden.");
    await click(button("Show"));
    const all = Array.from(document.querySelectorAll(".hf-variant"));
    expect(all).toHaveLength(3);
    expect(all[2]?.textContent).toContain("Too big for your PC");
    expect(all[2]?.querySelector(".hf-quality")?.textContent).toBe("best quality");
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
    expect(text()).toContain("2 larger variants are too big for this PC and hidden.");
  });

  it("tells Ollama's user about variants it cannot load, in the singular", async () => {
    const api = hub({
      variants: vi.fn(() => Promise.resolve({ ...VARIANTS, multiFile: 1 })),
    });
    await open(api, "ollama");
    await openVariants();
    expect(document.querySelector(".hf-variants")?.textContent).toContain(
      "One variant is made of several files, which Ollama cannot load.",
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

describe("installing", () => {
  async function opened(api: HubApi, server: InstallServer = "ollama") {
    await open(api, server);
    await openVariants();
  }

  it("asks the backend with the repo and the variant and names the program on the button", async () => {
    const api = hub();
    await opened(api);
    await click(button("Install in Ollama"));
    expect(api.install).toHaveBeenCalledWith("ollama", "acme/Model-GGUF", "Q6_K");
  });

  it("names LM Studio on the button when it is LM Studio's dialog", async () => {
    const api = hub();
    await opened(api, "lmstudio");
    expect(text()).toContain("Add a model to LM Studio");
    await click(button("Install in LM Studio"));
    expect(api.install).toHaveBeenCalledWith("lmstudio", "acme/Model-GGUF", "Q6_K");
  });

  it("shows percent, size and remaining time, and in Ollama a way to cancel", async () => {
    const api = hub();
    await opened(api);
    act(() => {
      acceptInstall({
        job: 101,
        server: "ollama",
        repo: "acme/Model-GGUF",
        quant: "Q6_K",
        phase: "downloading",
        done: 3 * GIB,
        total: 6 * GIB,
        etaSeconds: 125,
        bytesPerSecond: 1000,
      });
    });
    const bar = document.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("50");
    expect(text()).toContain("50 % of 6 GB · 3 min left");
    expect(text()).toContain("The download carries on in Ollama until you cancel it.");
    // The running variant cannot be started a second time; the other one still can.
    const rows = Array.from(document.querySelectorAll(".hf-variant"));
    expect(rows[0]?.querySelector("button")?.disabled).toBe(true);
    expect(rows[0]?.querySelector("button")?.textContent).toBe("Running …");
    expect(rows[1]?.querySelector("button")?.disabled).toBe(false);
    // The progress belongs to the card: it stays when the table closes.
    await openVariants();
    expect(document.querySelector(".hf-table")).toBeNull();
    expect(card("acme/Model-GGUF").querySelector('[role="progressbar"]')).not.toBeNull();
    await click(button("Cancel"));
    expect(api.cancel).toHaveBeenCalledWith(101);
  });

  it("says honestly that LM Studio keeps downloading when the dialog closes, with no cancel", async () => {
    const api = hub();
    await opened(api, "lmstudio");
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
    expect(text()).toContain("The download carries on in LM Studio.");
    expect(() => button("Cancel")).toThrow();
  });

  it("congratulates when it is done and points to the model menu", async () => {
    await opened(hub());
    act(() => {
      acceptInstall({
        job: 103,
        server: "ollama",
        repo: "acme/Model-GGUF",
        quant: "Q6_K",
        phase: "done",
        done: 1,
        total: 1,
      });
    });
    expect(text()).toContain("the model is installed in Ollama and now appears in the model menu");
    expect(text()).toContain("Installed");
  });

  it("explains a failed installation and offers to try again", async () => {
    const api = hub();
    await opened(api);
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
    await opened(api);
    // A quiet row says only "Install"; its accessible name names the program and the variant.
    const quiet = () => {
      const found = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Install in Ollama: Q4_K_M"]',
      );
      if (found === null) throw new Error("no install button for Q4_K_M");
      return found;
    };
    expect(quiet().textContent).toBe("Install");
    await click(quiet());
    expect(api.install).toHaveBeenCalledWith("ollama", "acme/Model-GGUF", "Q4_K_M");
    expect(text()).toContain("Ollama is not answering any more");
    expect(quiet().disabled).toBe(false);
  });

  it("treats a cancelled installation as no error and offers it again", async () => {
    await opened(hub());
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
    expect(text()).toContain("Install in Ollama again");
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

  it("asks Magnitude's search and lists no light it never gives", async () => {
    const api = hub();
    await open(api, "magnitude");
    expect(api.search).toHaveBeenCalledWith("magnitude", null, null);
    expect(document.querySelectorAll(".hf-legend-item")).toHaveLength(2);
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
    expect(button("Cancel").disabled).toBe(true);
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
    expect(button("Cancel").disabled).toBe(true);
    act(() => {
      acceptInstall({ ...view("downloading", 41), job: 303, cancelRefused: 1 });
    });
    expect(button("Cancel").disabled).toBe(false);
    expect(text()).toContain("could not be cancelled");
    act(() => {
      button("Cancel").click();
    });
    expect(button("Cancel").disabled).toBe(true);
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
    expect(button("Cancel").disabled).toBe(false);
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

describe("closing", () => {
  it("closes with the button", async () => {
    const { onClose } = await open(hub());
    await click(button("Close"));
    expect(onClose).toHaveBeenCalled();
  });
});
