import { describe, expect, it } from "vitest";

import type { FitLevel, ModelEntry, ModelSection } from "./localLlm";
import {
  filterSections,
  matchesModel,
  modelCount,
  shortModelName,
  sortModelEntries,
} from "./modelMenuRows";

function entry(label: string, level?: FitLevel, id = label): ModelEntry {
  return {
    model: { source: "ollama", id },
    label,
    loaded: false,
    ...(level === undefined ? {} : { fit: { level } }),
    efforts: [],
    defaultEffort: null,
  };
}

describe("sortModelEntries", () => {
  it("puts the models that fit first, then sorts by name as people read it", () => {
    const sorted = sortModelEntries(
      [
        entry("zeta", "red"),
        entry("qwen3:14b", "green"),
        entry("mystery", "unknown"),
        entry("Alpha", "yellow"),
        entry("qwen3:8b", "green"),
      ],
      "en",
    );
    expect(sorted.map((model) => model.label)).toEqual([
      "qwen3:8b",
      "qwen3:14b",
      "Alpha",
      "mystery",
      "zeta",
    ]);
  });

  it("keeps the source's order for models without a light", () => {
    const entries = [entry("Opus"), entry("Haiku"), entry("Fable")];
    expect(sortModelEntries(entries, "en").map((model) => model.label)).toEqual([
      "Opus",
      "Haiku",
      "Fable",
    ]);
  });
});

describe("the filter", () => {
  const sections: ModelSection[] = [
    { source: "provider", heading: "Claude Code", entries: [entry("Opus 5.5", undefined, "opus")] },
    {
      source: "ollama",
      heading: "Ollama",
      entries: [entry("qwen3:8b", "green"), entry("Llama 3", "green", "llama3:8b")],
      add: "ollama",
    },
  ];

  it("counts the models of every section", () => {
    expect(modelCount(sections)).toBe(3);
  });

  it("finds every word in the name or the id, ignoring case", () => {
    expect(matchesModel(entry("Llama 3", "green", "llama3:8b"), "LLAMA 8b")).toBe(true);
    expect(matchesModel(entry("Llama 3", "green", "llama3:8b"), "llama qwen")).toBe(false);
  });

  it("keeps only sections with a match, without their own rows", () => {
    expect(filterSections(sections, "qwen")).toEqual([
      { source: "ollama", heading: "Ollama", entries: [entry("qwen3:8b", "green")], total: 2 },
    ]);
    expect(filterSections(sections, "  ")).toEqual(sections);
    expect(filterSections(sections, "gemma")).toEqual([]);
  });

  it("keeps a section's note while filtering", () => {
    const noted = sections.map((section) => ({ ...section, note: "isolated_start" as const }));
    const found = filterSections(noted, "qwen");
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((section) => section.note === "isolated_start")).toBe(true);
  });
});

describe("shortModelName", () => {
  it("leaves a name that fits alone", () => {
    expect(shortModelName("qwen3:8b")).toBeNull();
  });

  it("cuts a long name in its middle, so maker and quantization stay", () => {
    const name = "hf.co/unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M";
    const short = shortModelName(name, 30);
    expect(short).toBe("hf.co/unsloth/…uct-GGUF:Q4_K_M");
    expect(Array.from(short ?? "")).toHaveLength(30);
  });
});
