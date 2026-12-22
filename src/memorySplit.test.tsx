// @vitest-environment happy-dom

// Where a local model lies: the segments of the bar, their rounded figures, which must add up,
// the words and the drawing.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import { createTranslator, I18nContext, setCurrentLanguage } from "./i18n";
import type { ModelFit } from "./localLlm";
import {
  allotSteps,
  memoryNote,
  memorySegments,
  memoryText,
  memoryView,
  modelTooltip,
  type MemoryView,
} from "./memorySplit";
import { MemorySplitBar } from "./MemorySplitBar";

const t = createTranslator("en");
const GIB = 1024 ** 3;

/** The words with plain spaces; the figures carry no-break ones. */
const words = (...args: Parameters<typeof memoryText>) =>
  memoryText(...args).replaceAll("\u00a0", " ");

function view(vram: number, ram: number, disk: number, patch: Partial<MemoryView> = {}) {
  const split = { vram: vram * GIB, ram: ram * GIB, disk: disk * GIB };
  return { segments: memorySegments(split, false), measured: true, round: "up", ...patch } as const;
}

function fit(level: ModelFit["level"], vram: number, ram: number): ModelFit {
  return {
    level,
    need: (vram + ram) * GIB,
    vram: 12 * GIB,
    ram: 32 * GIB,
    split: { vram: vram * GIB, ram: ram * GIB, disk: 0 },
  };
}

describe("memoryText", () => {
  it("names each memory that holds something, fastest first", () => {
    expect(words(view(9.2, 0, 0), t, "en")).toBe("9.2 GB VRAM");
    expect(words(view(11, 9, 0), t, "en")).toBe("11 GB VRAM · 9 GB RAM");
    expect(words(view(11, 8, 4), t, "en")).toBe("11 GB VRAM · 8 GB RAM · 4 GB SSD");
    expect(words(view(0, 6, 0), t, "en")).toBe("6 GB RAM");
  });

  it("breaks a narrow line only between the memories", () => {
    expect(memoryText(view(11, 9, 0), t, "en").split(" ")).toEqual([
      "11\u00a0GB\u00a0VRAM",
      "·",
      "9\u00a0GB\u00a0RAM",
    ]);
  });

  it("writes numbers as the language does and says when it is an estimate", () => {
    const german = createTranslator("de");
    expect(words(view(9.2, 0, 0, { measured: false }), german, "de")).toBe("etwa 9,2 GB VRAM");
  });

  it("does not speak of VRAM where graphics and programs share one memory", () => {
    const shared = memoryView({ fit: { ...fit("green", 9, 0), unified: true } });
    expect(shared?.segments).toEqual([{ kind: "unified", bytes: 9 * GIB }]);
    expect(shared && words(shared, t, "en")).toBe("about 9 GB shared memory");
  });
});

describe("allotSteps", () => {
  it("gives figures that add up to the rounded total", () => {
    const cases: [number, number, number][] = [
      [11.04, 8.04, 4.04],
      [11.05, 8.05, 4.05],
      [0.01, 7.99, 0],
      [0.001, 0.001, 0.001],
      [23.96, 0.02, 0.01],
    ];
    for (const parts of cases) {
      for (const round of ["up", "down"] as const) {
        const shown = view(...parts, { round });
        const steps = allotSteps(shown, 10);
        const exact = parts.reduce((all, part) => all + part, 0) * 10;
        const total = round === "up" ? Math.ceil(exact - 1e-6) : Math.floor(exact + 1e-6);
        expect(steps.reduce((all, step) => all + step, 0)).toBe(
          Math.max(shown.segments.length, total),
        );
        // What holds something never reads "0 GB".
        expect(Math.min(...steps)).toBeGreaterThan(0);
      }
    }
  });
});

describe("memoryView", () => {
  it("prefers what the server reports over the estimate", () => {
    const memory = { vram: 5 * GIB, ram: 2 * GIB, disk: 0 };
    expect(memoryView({ fit: fit("green", 7, 0), memory })).toMatchObject({ measured: true });
    expect(memoryView({ fit: fit("green", 7, 0) })).toMatchObject({ measured: false });
  });

  it("claims nothing without figures", () => {
    expect(memoryView({})).toBeNull();
    expect(memoryView({ fit: { level: "unknown" } })).toBeNull();
    expect(memoryView({ fit: { level: "green", need: 1, vram: 1, ram: 1 } })).toBeNull();
  });
});

describe("memoryNote", () => {
  const note = (...args: [Parameters<typeof memoryNote>[1], string, ModelFit["level"]?]) =>
    memoryNote({ fit: { level: args[2] ?? "unknown" } }, args[0], args[1], false, t);

  it("says in the bar's place why there is none, and claims nothing it does not know", () => {
    expect(note("ollama", "qwen3:8b", "red")).toBe("Too big for your PC");
    expect(note("ollama", "gpt-oss:120b-cloud")).toBe("Runs in the cloud");
    expect(note("ollama", "kimi-k2:cloud")).toBe("Runs in the cloud");
    // Only Ollama names its cloud models that way.
    expect(note("lmstudio", "acme/model-cloud")).toBe("Split unknown");
    expect(note("unsloth", "m")).toBe("Unsloth does not tell the split");
    expect(note("magnitude", "m")).toBe("Split unknown");
  });

  it("calls a model too big only where this computer was judged and nothing disproves it", () => {
    const red = { fit: { level: "red" } } as const;
    expect(memoryNote(red, "ollama", "qwen3:235b", false, t)).toBe("Too big for your PC");
    // Loaded: it runs, so it is not too big.
    const loaded = { ...red, loaded: true };
    expect(memoryNote(loaded, "ollama", "qwen3:235b", false, t)).toBe("Split unknown");
    expect(memoryNote(loaded, "strata", "m", false, t)).toBe("Strata does not tell the split");
    // An address of its own: maybe another computer.
    expect(memoryNote(red, "ollama", "qwen3:235b", true, t)).toBe("Split unknown");
    expect(memoryNote(red, "ollama", "glm-5:cloud", true, t)).toBe("Runs in the cloud");
  });
});

describe("modelTooltip", () => {
  it("rounds beside the bar and in the tooltip alike", () => {
    for (const level of ["green", "yellow"] as const) {
      for (const memory of [undefined, { vram: 11.99 * GIB, ram: 0, disk: 0 }]) {
        const model = { fit: fit(level, 11.99, 0), ...(memory === undefined ? {} : { memory }) };
        const shown = memoryView(model);
        const figure = level === "green" ? "11.9 GB" : "12 GB";
        expect(shown && words(shown, t, "en")).toContain(figure);
        const lines = modelTooltip(model, "ollama", "m", t, "en").split("\n");
        expect(lines).toContain(`VRAM: ${figure}`);
        if (level === "green") expect(lines[0]).toContain(figure);
      }
    }
  });

  it("gives the figures with their shares and the source", () => {
    const memory = { vram: 11 * GIB, ram: 8.25 * GIB, disk: 4 * GIB };
    const text = modelTooltip({ fit: fit("yellow", 12, 8), memory }, "magnitude", "m", t, "en");
    expect(text).toContain("Loaded right now, reported by Magnitude:");
    expect(text).toContain("VRAM: 11 GB (47%)");
    expect(text).toContain("RAM: 8.3 GB (35%)");
    expect(text).toContain("SSD: 4 GB (17%)");
    expect(text).toContain("Together: 23.3 GB");
    expect(text).not.toContain("An estimate.");
    // The light's sentence knows no drive, so only its word is left.
    expect(text.split("\n")[0]).toBe("Slow");
  });

  it("calls an estimate an estimate, and falls back to the light's sentence", () => {
    const text = modelTooltip({ fit: fit("yellow", 12, 8) }, "ollama", "m", t, "en");
    expect(text).toContain("Expected once loaded:");
    expect(text).toContain("An estimate. Long conversations need more.");
    expect(modelTooltip({}, "ollama", "m", t, "en")).toBe(t("fit.tipUnknown"));
    expect(modelTooltip({}, "ollama", "glm-5:cloud", t, "en")).toBe("Runs in the cloud");
  });

  it("keeps a loaded model's split an estimate while its server reports none", () => {
    const loaded = { fit: fit("yellow", 12, 8), loaded: true };
    expect(modelTooltip(loaded, "lmstudio", "m", t, "en")).toContain(
      "Loaded, but LM Studio does not report the split. Estimated:",
    );
    expect(memoryView(loaded)?.measured).toBe(false);
  });

  it("lets Magnitude say itself that a model is too big, without comparing the memories", () => {
    const red = { fit: { level: "red", need: 30 * GIB, vram: 12 * GIB, ram: 32 * GIB } } as const;
    expect(modelTooltip(red, "magnitude", "m", t, "en")).toBe(
      "Magnitude says this model does not fit on this PC. It needs about 30 GB.",
    );
    expect(modelTooltip(red, "ollama", "m", t, "en")).toContain("together");
    // Without a need it is still too big, only without a figure.
    const bare = { fit: { level: "red" } } as const;
    expect(modelTooltip(bare, "magnitude", "m", t, "en")).toBe(
      "Magnitude says this model does not fit on this PC.",
    );
    expect(modelTooltip(bare, "ollama", "m", t, "en")).toBe("Too big for your PC");
  });

  it("names a server that never tells the split, but not where the model is too big", () => {
    const says = "does not say how the model is split";
    const light = (level: "green" | "red") => ({
      fit: { level, need: 5 * GIB, vram: 12 * GIB, ram: 32 * GIB },
    });
    expect(modelTooltip({}, "unsloth", "m", t, "en")).toContain(`Unsloth ${says}`);
    expect(modelTooltip(light("green"), "strata", "m", t, "en")).toContain(`Strata ${says}`);
    expect(modelTooltip(light("red"), "strata", "m", t, "en")).not.toContain(says);
    expect(modelTooltip(light("green"), "ollama", "m", t, "en")).not.toContain(says);
  });
});

describe("MemorySplitBar", () => {
  beforeAll(() => {
    setCurrentLanguage("en");
  });

  function draw(shown: MemoryView): HTMLElement {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <I18nContext.Provider value={t}>
        <MemorySplitBar view={shown} title="exact" />
      </I18nContext.Provider>,
    );
    return host;
  }

  it("draws one segment per memory in proportion, with the words beside it", () => {
    const host = draw(view(11, 8, 4));
    const parts = Array.from(host.querySelectorAll<HTMLElement>(".mem-part"));
    expect(parts.map((part) => part.className)).toEqual([
      "mem-part mem-vram",
      "mem-part mem-ram",
      "mem-part mem-disk",
    ]);
    expect(parts.map((part) => Number(part.style.flexGrow) / GIB)).toEqual([11, 8, 4]);
    // Read out are the words, not the drawing.
    expect(host.querySelector(".mem-bar")?.getAttribute("aria-hidden")).toBe("true");
    expect(host.querySelector(".mem-text")?.textContent.replaceAll("\u00a0", " ")).toBe(
      "11 GB VRAM · 8 GB RAM · 4 GB SSD",
    );
    expect(host.querySelector(".mem-split")?.getAttribute("title")).toBe("exact");
  });

  it("tells a loaded model from an estimate by its look and its words", () => {
    expect(draw(view(9, 0, 0)).querySelector(".mem-split.measured")).not.toBeNull();
    const estimate = draw(view(9, 0, 0, { measured: false }));
    expect(estimate.querySelector(".mem-split.measured")).toBeNull();
    expect(estimate.textContent).toContain("about");
  });
});
