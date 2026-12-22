// Which models the search shows, holds back and asks for next, and how it reads a repo's name.

import { describe, expect, it } from "vitest";

import type { FitLevel, LocalModel } from "./localLlm";
import type { HfRepo, HfVariant } from "./modelHub";
import {
  installedModel,
  LOOK_AHEAD,
  modelTags,
  modelTitle,
  runsWell,
  shownModels,
  type VariantLoad,
} from "./modelSearchList";

const repo = (id: string, gated = false): HfRepo => ({ id, downloads: 1, gated });

function variant(level: FitLevel, vram = 12): HfVariant {
  return {
    quant: "Q4_K_M",
    size: 1,
    files: 1,
    recommended: level !== "red",
    fit: level === "unknown" ? { level } : { level, need: 1, vram, ram: 32 },
  };
}

function done(level: FitLevel): VariantLoad {
  return {
    kind: "done",
    data: { repo: "a/M", gated: false, variants: [variant(level)], multiFile: 0 },
  };
}

const ids = (repos: readonly HfRepo[]) => repos.map((item) => item.id);

describe("runsWell", () => {
  it("asks for the graphics card, or main memory where there is none", () => {
    expect(runsWell([variant("red"), variant("green")])).toBe(true);
    expect(runsWell([variant("yellow")])).toBe(false);
    expect(runsWell([variant("yellow", 0)])).toBe(true);
    expect(runsWell([variant("red")])).toBe(false);
    expect(runsWell([])).toBe(false);
  });

  it("holds nothing back that it knows nothing about", () => {
    expect(runsWell([variant("unknown")])).toBe(true);
    expect(runsWell([variant("unknown"), variant("red")])).toBe(false);
  });
});

describe("shownModels", () => {
  const items = ["a", "b", "c", "d", "e"].map((id) => repo(id));

  it("asks for a few at a time and shows none before the ones above it are known", () => {
    const start = shownModels(items, {}, true, 6);
    expect(start.wanted).toEqual(["a", "b", "c"]);
    expect(start.wanted).toHaveLength(LOOK_AHEAD);
    const gap = shownModels(items, { a: { kind: "loading" }, b: done("green") }, true, 6);
    expect(ids(gap.cards)).toEqual([]);
    // "b" is known: the window of requests moves on past it.
    expect(gap.wanted).toEqual(["c", "d"]);
  });

  it("holds back what does not run well, and counts it", () => {
    const loads = { a: done("green"), b: done("red"), c: done("yellow"), d: done("green") };
    const good = shownModels(items.slice(0, 4), loads, true, 6);
    expect(ids(good.cards)).toEqual(["a", "d"]);
    expect(good.hidden).toBe(2);
    expect(good.complete).toBe(true);
    const all = shownModels(items.slice(0, 4), loads, false, 6);
    expect(ids(all.cards)).toEqual(["a", "b", "c", "d"]);
    expect(all.hidden).toBe(0);
  });

  it("asks for nothing more once enough are shown", () => {
    const shown = shownModels(items, { a: done("green"), b: done("green") }, true, 2);
    expect(ids(shown.cards)).toEqual(["a", "b"]);
    expect(shown.wanted).toEqual([]);
    expect(shown.complete).toBe(false);
  });

  it("needs no request for a gated model", () => {
    const gated = [repo("g", true), repo("a")];
    expect(shownModels(gated, {}, true, 6)).toMatchObject({ hidden: 1, wanted: ["a"] });
    expect(ids(shownModels(gated, {}, false, 6).cards)).toEqual(["g"]);
  });

  it("stops asking when every further request would fail too, but not for one broken model", () => {
    const down = shownModels(
      items,
      { a: { kind: "error", error: { code: "rateLimited" } } },
      true,
      6,
    );
    expect(down.stopped).toEqual({ code: "rateLimited" });
    expect(down.wanted).toEqual([]);
    const broken = shownModels(
      items,
      { a: { kind: "error", error: { code: "notFound" } } },
      true,
      6,
    );
    expect(ids(broken.cards)).toEqual(["a"]);
    expect(broken.stopped).toBeUndefined();
    expect(broken.wanted).toEqual(["b", "c", "d"]);
  });
});

describe("names", () => {
  it("reads a repo's name without its file format and dashes", () => {
    expect(modelTitle("Qwen3-Coder-30B-A3B-Instruct-GGUF")).toBe("Qwen3 Coder 30B A3B Instruct");
    expect(modelTitle("gemma-4-it-qat-q4_0-gguf")).toBe("gemma 4 it qat q4 0");
    expect(modelTitle("GGUF")).toBe("GGUF");
  });

  it("says what a model is for only when its name does", () => {
    expect(modelTags("Qwen3-Coder-8B")).toEqual(["hf.chip.coding"]);
    expect(modelTags("LFM2.5-1.2B-Thinking")).toEqual(["hf.chip.thinking"]);
    expect(modelTags("Encoder-Decoder")).toEqual([]);
    expect(modelTags("gemma-4")).toEqual([]);
  });
});

describe("installedModel", () => {
  const model = (id: string): LocalModel => ({ id, label: id, loaded: false });

  it("knows Ollama's and Magnitude's names, whole variants only", () => {
    const ollama = [model("hf.co/acme/Model-GGUF:Q4_K_M")];
    expect(installedModel("ollama", ollama, "acme/model-gguf", "Q4_K_M")).toBe(ollama[0]);
    expect(installedModel("ollama", ollama, "acme/Model-GGUF", "Q4_K")).toBeUndefined();
    const magnitude = [model("hf:acme/Model-GGUF/Model-Q4_K_M.gguf")];
    expect(installedModel("magnitude", magnitude, "acme/Model-GGUF", "Q4_K_M")).toBe(magnitude[0]);
    expect(installedModel("magnitude", magnitude, "acme/Model-GGUF", "Q4_K")).toBeUndefined();
    expect(installedModel("magnitude", magnitude, "acme/Other-GGUF", "Q4_K_M")).toBeUndefined();
  });

  it("tells Magnitude's QAD variant from the plain one", () => {
    const plain = model("hf:acme/Model-GGUF/Model-Q4_0.gguf");
    const qad = model("hf:acme/Model-GGUF/Model-QAD-Q4_0.gguf");
    const find = (models: LocalModel[], quant: string) =>
      installedModel("magnitude", models, "acme/Model-GGUF", quant);
    expect(find([plain, qad], "Q4_0 \u00b7 QAD")).toBe(qad);
    expect(find([qad, plain], "Q4_0")).toBe(plain);
    expect(find([qad], "Q4_0")).toBeUndefined();
    expect(find([plain], "Q4_0 \u00b7 QAD")).toBeUndefined();
  });

  it("claims nothing for LM Studio, whose names do not tell the variant", () => {
    expect(
      installedModel("lmstudio", [model("acme/model")], "acme/model", "Q4_K_M"),
    ).toBeUndefined();
  });
});
