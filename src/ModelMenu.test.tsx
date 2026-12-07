// The model flyout of a program row (ADR 0022): its rows and where it goes. Opening it on hover
// and with the keyboard is tested with the row (ProgramRow.test.tsx).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { SessionModel } from "./api";
import { createTranslator, getCurrentLanguage, setCurrentLanguage } from "./i18n";
import { modelSections, type LocalLlmState } from "./localLlm";
import { flyoutPlace, modelMenuItems } from "./ModelMenu";

const t = createTranslator("en");
const GIB = 1024 ** 3;

const LOCAL: LocalLlmState = {
  ollama: {
    running: true,
    models: [
      {
        id: "qwen3:8b",
        label: "qwen3:8b",
        loaded: true,
        fit: { level: "green", need: 10_350_000_000, vram: 12 * GIB, ram: 32 * GIB },
      },
    ],
  },
  lmstudio: {
    running: true,
    models: [{ id: "qwen/qwen3-8b", label: "Qwen3 8B", loaded: false }],
  },
  llamaapp: { running: false, models: [] },
  strata: { running: false, models: [] },
};

const SECTIONS = modelSections(
  {
    name: "Claude Code",
    models: [{ id: "opus", label: "Opus 5.5" }],
    localSources: ["ollama", "lmstudio"],
  },
  LOCAL,
);

describe("modelMenuItems", () => {
  it("heads each section and marks loaded local models quietly", () => {
    const items = modelMenuItems("Claude Code", SECTIONS, vi.fn(), t);
    expect(
      items.map((item) =>
        item.type === "heading"
          ? `# ${item.label}`
          : item.type === "action"
            ? [item.label, item.detail].filter(Boolean).join(" / ")
            : item.type,
      ),
    ).toEqual([
      "# Claude Code",
      "Opus 5.5",
      "# Ollama",
      "qwen3:8b / loaded · Smooth",
      "# LM Studio",
      "Qwen3 8B / Size unknown",
    ]);
  });

  it("starts with the picked model", () => {
    const onPick = vi.fn<(model: SessionModel) => void>();
    const items = modelMenuItems("Claude Code", SECTIONS, onPick, t);
    const qwen = items.find((item) => item.type === "action" && item.label === "Qwen3 8B");
    if (qwen?.type === "action") qwen.run();
    expect(onPick).toHaveBeenCalledWith({ source: "lmstudio", id: "qwen/qwen3-8b" });
    const opus = items.find((item) => item.type === "action" && item.label === "Opus 5.5");
    expect(opus?.type === "action" ? opus.title : null).toBe("Start Claude Code with Opus 5.5");
  });
});

describe("the traffic light", () => {
  // The numbers follow the app's language, as the window sets it; the words follow `t`.
  const before = getCurrentLanguage();
  beforeAll(() => {
    setCurrentLanguage("en");
  });
  afterAll(() => {
    setCurrentLanguage(before);
  });

  function row(label: string) {
    const items = modelMenuItems("Claude Code", SECTIONS, vi.fn(), t);
    const found = items.find((item) => item.type === "action" && item.label === label);
    if (found?.type !== "action") throw new Error(`no row ${label}`);
    return found;
  }

  it("shows dots, a word and the numbers for a known size", () => {
    const qwen = row("qwen3:8b");
    expect(qwen.title).toBe(
      "Start Claude Code with qwen3:8b\nFits in your graphics card: needs about 9.6 GB of 12 GB. Runs smoothly. This is an estimate: model size plus room for the context, not a measurement.",
    );
    expect(JSON.stringify(qwen.icon)).toContain("fit-green");
    expect(JSON.stringify(qwen.icon)).toContain("●●●");
  });

  it("shows a grey question mark and says why when the size is unknown", () => {
    const qwen = row("Qwen3 8B");
    expect(JSON.stringify(qwen.icon)).toContain("fit-unknown");
    expect(qwen.title).toContain("does not know this model's size");
    // Vendor models carry no light.
    expect(row("Opus 5.5").icon).toBeUndefined();
  });
});

describe("presets", () => {
  it("lists the presets under their own heading before the sections and starts with their model", () => {
    const onPick = vi.fn<(model: SessionModel) => void>();
    const presets = [
      {
        id: "thorough",
        nameKey: "preset.thorough" as const,
        model: { source: "provider" as const, id: "opus", effort: "high" },
        modelLabel: "Opus",
      },
    ];
    const items = modelMenuItems("Claude Code", SECTIONS, onPick, t, undefined, presets);
    expect(items[0]).toMatchObject({ type: "heading", label: "Quick picks" });
    const row = items[1];
    if (row?.type !== "action") throw new Error("no preset row");
    expect([row.label, row.detail, row.title]).toEqual([
      "Thorough",
      "Opus · High",
      "Start Claude Code with “Thorough”: Opus · High",
    ]);
    row.run();
    expect(onPick).toHaveBeenCalledWith({ source: "provider", id: "opus", effort: "high" });
    expect(items[2]).toMatchObject({ type: "heading", label: "Claude Code" });
  });

  it("adds nothing without presets", () => {
    expect(modelMenuItems("Claude Code", SECTIONS, vi.fn(), t)[0]).toMatchObject({
      label: "Claude Code",
    });
  });
});

describe("efforts", () => {
  const sections = modelSections(
    {
      name: "Claude Code",
      models: [
        { id: "opus", label: "Opus", efforts: ["low", "xhigh"] },
        { id: "haiku", label: "Haiku" },
      ],
      localSources: [],
    },
    null,
  );

  it("gives a model with efforts a submenu of its levels and none to the others", () => {
    const de = createTranslator("de");
    const onPick = vi.fn<(model: SessionModel) => void>();
    const items = modelMenuItems("Claude Code", sections, onPick, de);
    const opus = items.find((item) => item.type === "action" && item.label === "Opus");
    const haiku = items.find((item) => item.type === "action" && item.label === "Haiku");
    if (opus?.type !== "action" || haiku?.type !== "action") throw new Error("no models");
    expect(haiku.submenu).toBeUndefined();
    expect(opus.submenu?.label).toBe("Denkaufwand für Opus");
    // No default is known for Claude Code: no level says "Standard".
    expect(
      opus.submenu?.items.map((item) =>
        item.type === "action" ? [item.label, item.detail ?? ""] : item.type,
      ),
    ).toEqual([
      ["Niedrig", ""],
      ["Extra hoch", ""],
    ]);
    const xhigh = opus.submenu?.items[1];
    if (xhigh?.type === "action") xhigh.run();
    expect(onPick).toHaveBeenCalledWith({ source: "provider", id: "opus", effort: "xhigh" });
    opus.run();
    expect(onPick).toHaveBeenLastCalledWith({ source: "provider", id: "opus" });
  });
});

describe("flyoutPlace", () => {
  it("goes right of the row, level with its top, and ends at its bottom when flipped", () => {
    expect(flyoutPlace({ right: 260, top: 400, bottom: 430 })).toEqual({
      x: 264,
      y: 400,
      flipAbove: 430,
    });
  });
});

describe("models from Hugging Face", () => {
  const sections = modelSections(
    { name: "Aider", localSources: ["ollama", "lmstudio"] },
    {
      ollama: {
        running: true,
        models: [
          { id: "hf.co/unsloth/Qwen3-GGUF:Q4_K_M", label: "Qwen3", loaded: false },
          { id: "qwen3:8b", label: "qwen3:8b", loaded: false },
        ],
      },
      lmstudio: { running: true, models: [] },
      llamaapp: { running: false, models: [] },
      strata: { running: false, models: [] },
    },
  );

  it("ends each local section with Add model, also for a server without models", () => {
    const onAddModel = vi.fn();
    const items = modelMenuItems("Aider", sections, vi.fn(), t, { onSearch: vi.fn(), onAddModel });
    const labels = items.map((item) => (item.type === "separator" ? "-" : item.label));
    expect(labels).toEqual([
      "Ollama",
      "Qwen3",
      "qwen3:8b",
      "Add model …",
      "LM Studio",
      "Add model …",
    ]);
    const adds = items.filter((item) => item.type === "action" && item.label === "Add model …");
    for (const add of adds) if (add.type === "action") add.run();
    expect(onAddModel.mock.calls).toEqual([["ollama"], ["lmstudio"]]);
  });

  it("offers no Add model without the handler", () => {
    const items = modelMenuItems("Aider", sections, vi.fn(), t);
    expect(items.some((item) => item.type === "action" && item.label === "Add model …")).toBe(
      false,
    );
  });

  it("gives only the Hugging Face model a Remove entry, which asks before deleting", () => {
    const onRemoveModel = vi.fn();
    const items = modelMenuItems("Aider", sections, vi.fn(), t, {
      onSearch: vi.fn(),
      onRemoveModel,
    });
    const actions = items.flatMap((item) => (item.type === "action" ? [item] : []));
    const hf = actions.find((item) => item.label === "Qwen3");
    const plain = actions.find((item) => item.label === "qwen3:8b");
    expect(plain?.submenu).toBeUndefined();
    const remove = hf?.submenu?.items[0];
    expect(remove?.type === "action" && remove.label).toBe("Remove from Ollama …");
    if (remove?.type === "action") remove.run();
    expect(onRemoveModel).toHaveBeenCalledWith({
      id: "hf.co/unsloth/Qwen3-GGUF:Q4_K_M",
      label: "Qwen3",
    });
  });
});
