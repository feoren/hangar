import { describe, expect, it } from "vitest";

import { DICTIONARIES } from "./i18n/allLanguages";
import data from "./modelPresets.json";
import { modelSections, type LocalLlmState } from "./localLlm";
import { modelPresets, parsePresets, PRESET_NAMES } from "./modelPresets";

const OFF: LocalLlmState = {
  ollama: { running: false, models: [] },
  lmstudio: { running: false, models: [] },
  llamaapp: { running: false, models: [] },
  strata: { running: false, models: [] },
  unsloth: { running: false, models: [] },
  magnitude: { running: false, models: [] },
};

const RUNNING: LocalLlmState = {
  ollama: {
    running: true,
    models: [
      { id: "qwen3:8b", label: "qwen3:8b", loaded: false },
      { id: "llama3:8b", label: "llama3:8b", loaded: true },
    ],
  },
  lmstudio: { running: false, models: [] },
  llamaapp: { running: false, models: [] },
  strata: { running: false, models: [] },
  unsloth: { running: false, models: [] },
  magnitude: { running: false, models: [] },
};

const CLAUDE = {
  name: "Claude Code",
  models: [
    { id: "opus", label: "Opus", efforts: ["low", "medium", "high"] },
    { id: "sonnet", label: "Sonnet", efforts: ["low", "high"] },
    { id: "haiku", label: "Haiku" },
  ],
  localSources: ["ollama" as const, "lmstudio" as const],
};

function sections(profile: typeof CLAUDE, local: LocalLlmState) {
  return modelSections(profile, local, null);
}

describe("model presets", () => {
  it("ships only ids the window names, and every one in all languages", () => {
    const shown = parsePresets(data);
    expect(shown.map((preset) => preset.id)).toEqual(["fast", "thorough", "local"]);
    for (const dictionary of Object.values(DICTIONARIES)) {
      for (const key of Object.values(PRESET_NAMES)) {
        expect(dictionary[key]).toBeTruthy();
      }
    }
  });

  it("picks the cheap model and the strong model with their efforts", () => {
    const presets = modelPresets("claude", sections(CLAUDE, OFF));
    expect(presets.map((preset) => preset.id)).toEqual(["fast", "thorough"]);
    expect(presets[0]?.model).toEqual({ source: "provider", id: "haiku" });
    expect(presets[1]?.model).toEqual({ source: "provider", id: "opus", effort: "high" });
  });

  it("uses a model's low effort where it has one", () => {
    const profile = { ...CLAUDE, models: CLAUDE.models.filter((model) => model.id !== "haiku") };
    expect(modelPresets("claude", sections(profile, OFF))[0]?.model).toEqual({
      source: "provider",
      id: "sonnet",
      effort: "low",
    });
  });

  it("offers a preset only when the program has the model it names", () => {
    const profile = { ...CLAUDE, models: CLAUDE.models.filter((model) => model.id === "opus") };
    expect(modelPresets("claude", sections(profile, OFF)).map((p) => p.id)).toEqual([]);
    expect(modelPresets("other", sections(CLAUDE, OFF))).toEqual([]);
  });

  it("offers the local preset only while a server runs with a model, loaded one first", () => {
    expect(modelPresets("custom", sections(CLAUDE, OFF))).toEqual([]);
    const presets = modelPresets("custom", sections(CLAUDE, RUNNING));
    expect(presets.map((preset) => preset.id)).toEqual(["local"]);
    expect(presets[0]?.model).toEqual({ source: "ollama", id: "llama3:8b" });
  });

  it("never offers an embedding model as the local choice", () => {
    const only: LocalLlmState = {
      ...OFF,
      ollama: {
        running: true,
        models: [
          { id: "nomic-embed-text", label: "nomic-embed-text", loaded: true },
          { id: "qwen3:8b", label: "qwen3:8b", loaded: false },
        ],
      },
    };
    expect(modelPresets("custom", sections(CLAUDE, only))[0]?.model.id).toBe("qwen3:8b");
    const embedOnly: LocalLlmState = {
      ...OFF,
      ollama: { running: true, models: [{ id: "bge-embed", label: "bge", loaded: true }] },
    };
    expect(modelPresets("custom", sections(CLAUDE, embedOnly)).map((p) => p.id)).not.toContain(
      "local",
    );
  });

  it("never offers a preset for a menu with a single model", () => {
    const profile = { ...CLAUDE, models: [CLAUDE.models[2] ?? { id: "haiku", label: "Haiku" }] };
    expect(modelPresets("claude", sections(profile, OFF))).toEqual([]);
  });

  it("drops malformed data", () => {
    expect(parsePresets(null)).toEqual([]);
    expect(
      parsePresets({ presets: [{ id: "bogus" }, 3, { id: "fast", programs: { x: 1 } }] }),
    ).toEqual([{ id: "fast", programs: new Map() }]);
  });
});
