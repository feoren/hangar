// @vitest-environment happy-dom

// The model flyout of a program row (ADR 0022): its rows and where it goes. Opening it on hover
// and with the keyboard is tested with the row (ProgramRow.test.tsx).

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { SessionModel } from "./api";
import { createTranslator, getCurrentLanguage, setCurrentLanguage } from "./i18n";
import {
  modelSections,
  parseLocalLlmState,
  type CloudMenuState,
  type LocalLlmState,
} from "./localLlm";
import { flyoutPlace, modelMenuItems } from "./ModelMenu";
import { openedLights } from "./modelMenuRows";
import { PopupMenu, type PopupItem } from "./PopupMenu";

/** What a row says beside its name: the tag, size, light and memory (the dots are hidden). */
function metaText(item: PopupItem | undefined): string {
  if (item?.type !== "action" || item.meta === undefined) return "";
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <>
      {item.tag}
      {item.meta}
    </>,
  );
  return Array.from(host.querySelectorAll("span:not([aria-hidden])"))
    .filter((span) => span.children.length === 0)
    .map((span) => span.textContent)
    .filter((text) => text !== "")
    .join(" | ")
    .replaceAll("\u00a0", " ");
}

function metaMarkup(item: PopupItem | undefined): string {
  return item?.type === "action" && item.meta !== undefined
    ? renderToStaticMarkup(<>{item.meta}</>)
    : "";
}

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
        size: 5_200_000_000,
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
  unsloth: { running: false, models: [] },
  magnitude: { running: false, models: [] },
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
  const before = getCurrentLanguage();
  beforeAll(() => {
    setCurrentLanguage("en");
  });
  afterAll(() => {
    setCurrentLanguage(before);
  });

  it("heads each section with its mark and ends a local row with its tags", () => {
    const items = modelMenuItems("Claude Code", SECTIONS, vi.fn(), t);
    expect(
      items.map((item) =>
        item.type === "heading"
          ? `# ${item.label}`
          : item.type === "action"
            ? [item.label, item.detail, metaText(item)].filter(Boolean).join(" / ")
            : item.type,
      ),
    ).toEqual([
      "# Claude Code",
      "Opus 5.5",
      "# Ollama",
      // "loaded" is a tag of its own, then the size, then the light's word.
      "qwen3:8b / loaded | 4.9 GB | Smooth | Split unknown",
      "# LM Studio",
      "Qwen3 8B / Size unknown | Split unknown",
    ]);
    // Every source has its mark beside its name.
    const marks = items.flatMap((item) => (item.type === "heading" ? [item.icon] : []));
    expect(marks).toHaveLength(3);
    expect(marks).not.toContain(undefined);
  });

  it("lists the models that fit first, then by name", () => {
    const sections = modelSections(
      { name: "Aider", localSources: ["ollama"] },
      {
        ollama: {
          running: true,
          models: [
            {
              id: "zz:70b",
              label: "zz:70b",
              loaded: false,
              fit: { level: "red", need: 1, vram: 1, ram: 1 },
            },
            { id: "b:8b", label: "b:8b", loaded: false },
            {
              id: "c:8b",
              label: "c:8b",
              loaded: false,
              fit: { level: "green", need: 1, vram: 1, ram: 1 },
            },
            {
              id: "a:8b",
              label: "a:8b",
              loaded: false,
              fit: { level: "yellow", need: 1, vram: 1, ram: 1 },
            },
          ],
        },
        lmstudio: { running: false, models: [] },
        llamaapp: { running: false, models: [] },
        strata: { running: false, models: [] },
        unsloth: { running: false, models: [] },
        magnitude: { running: false, models: [] },
      },
    );
    const labels = modelMenuItems("Aider", sections, vi.fn(), t).flatMap((item) =>
      item.type === "action" ? [item.label] : [],
    );
    expect(labels).toEqual(["c:8b", "a:8b", "b:8b", "zz:70b"]);
  });

  it("cuts a long name in its middle and keeps it whole for screen readers and the tooltip", async () => {
    const long = "hf.co/unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M";
    const sections = modelSections(
      { name: "Aider", localSources: ["ollama"] },
      {
        ollama: { running: true, models: [{ id: long, label: long, loaded: false }] },
        lmstudio: { running: false, models: [] },
        llamaapp: { running: false, models: [] },
        strata: { running: false, models: [] },
        unsloth: { running: false, models: [] },
        magnitude: { running: false, models: [] },
      },
    );
    const row = modelMenuItems("Aider", sections, vi.fn(), t).find(
      (item) => item.type === "action",
    );
    if (row?.type !== "action") throw new Error("no row");
    expect(row.label).toBe(long);
    expect(row.title).toContain(long);
    // Drawn, the start shrinks and the end stays: together they are the whole name.
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <PopupMenu items={[row]} label="Models" position={{ x: 0, y: 0 }} onClose={vi.fn()} />,
      );
      await Promise.resolve();
    });
    const label = host.querySelector(".menu-item.halves .menu-label");
    const start = label?.querySelector(".cut-start");
    const end = label?.querySelector(".cut-end");
    expect(end?.textContent).toBe("ct-GGUF:Q4_K_M");
    expect(`${start?.textContent ?? ""}${end?.textContent ?? ""}`).toBe(long);
    expect([start, end].every((part) => part?.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(label?.querySelector(".sr-only")?.textContent).toBe(long);
    act(() => {
      root.unmount();
    });
    host.remove();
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

describe("what a group's heading says on the right", () => {
  const model = (id: string) => ({ id, label: id, loaded: false });
  const heads = (ollama: LocalLlmState["ollama"]) =>
    modelMenuItems(
      "Aider",
      modelSections(
        { name: "Aider", models: [{ id: "opus", label: "Opus" }], localSources: ["ollama"] },
        { ...LOCAL, ollama },
      ),
      vi.fn(),
      t,
    ).flatMap((item) => (item.type === "heading" ? [[item.label, item.detail, item.tone]] : []));

  it("tells the cloud from this computer, with the number of models", () => {
    expect(heads({ running: true, models: [model("a")] })).toEqual([
      ["Aider", "Cloud", "provider"],
      ["Ollama", "Local · 1 model", "ollama"],
    ]);
    expect(heads({ running: true, models: [model("a"), model("b")] })[1]?.[1]).toBe(
      "Local · 2 models",
    );
  });

  it("does not claim that a server with an address of its own is on this computer", () => {
    expect(heads({ running: true, custom: true, models: [model("a")] })[1]?.[1]).toBe(
      "Own address · 1 model",
    );
  });

  it("counts nothing for a server that does not run", () => {
    expect(heads({ running: false, hint: "keyMissing", models: [] })[1]?.[1]).toBe("Local");
  });

  it("says neither for the quick picks", () => {
    const [head] = modelMenuItems("Aider", [], vi.fn(), t, undefined, [
      {
        id: "fast",
        nameKey: "preset.fast",
        model: { source: "provider", id: "haiku" },
        modelLabel: "Haiku",
      },
    ]);
    expect(head).toMatchObject({ type: "heading", label: "Quick picks", tone: "presets" });
    expect(head).not.toHaveProperty("detail");
    expect(head?.type === "heading" && head.icon).toBeTruthy();
  });
});

describe("a program whose local starts have a limit", () => {
  const plain = { name: "Claude Code", localSources: ["ollama" as const] };
  const limited = { ...plain, name: "Hermes Agent", localNote: "isolated_start" as const };
  const off = { running: false, models: [] };
  const running: LocalLlmState = {
    ollama: { running: true, models: [{ id: "m", label: "m", loaded: false }] },
    lmstudio: off,
    llamaapp: off,
    strata: off,
    unsloth: off,
    magnitude: off,
  };
  const notes = (profile: typeof plain & { localNote?: "isolated_start" }) =>
    modelMenuItems(profile.name, modelSections(profile, running), vi.fn(), t).filter(
      (item) => item.type === "note",
    );

  it("says it once, above the local models", () => {
    expect(notes(limited)).toEqual([
      {
        type: "note",
        key: "local:note",
        label: t("model.isolatedStart", { program: "Hermes Agent" }),
      },
    ]);
  });

  it("says nothing for any other program", () => {
    expect(notes(plain)).toEqual([]);
  });
});

describe("a program that answers with its own key", () => {
  const cloud: CloudMenuState = { keys: { openrouter: true }, recent: { openrouter: [] } };
  const items = (remoteNote: "own_key" | null) => {
    const profile = { name: "Hermes Agent", remoteSources: ["openrouter" as const], remoteNote };
    return modelMenuItems(profile.name, modelSections(profile, null, cloud), vi.fn(), t, {
      onSearch: vi.fn(),
    });
  };

  it("offers the cloud models and says whose key pays, also before the first pick", () => {
    const [heading, note, search] = items("own_key");
    expect(heading).toMatchObject({ type: "heading", label: "OpenRouter" });
    expect(note).toEqual({
      type: "note",
      key: "openrouter:note",
      label: t("model.ownKey", { program: "Hermes Agent", provider: "OpenRouter" }),
    });
    expect(search).toBeDefined();
  });

  it("says nothing where Hangar's key is used", () => {
    expect(items(null).filter((item) => item.type === "note")).toEqual([]);
  });
});

describe("a server that does not run but has a hint", () => {
  const off = { running: false, models: [] };
  const state = (lmstudio: object): LocalLlmState => ({
    ollama: off,
    lmstudio: { ...off, ...lmstudio },
    llamaapp: off,
    strata: off,
    unsloth: off,
    magnitude: off,
  });
  const claude = { name: "Claude Code", localSources: ["lmstudio" as const] };

  it("says what to do under the server's heading and offers the start where it is safe", () => {
    const sections = modelSections(claude, state({ hint: "appOnly", startable: true }));
    const onStart = vi.fn();
    const items = modelMenuItems("Claude Code", sections, vi.fn(), t, {
      onSearch: vi.fn(),
      onStartServer: onStart,
    });
    expect(items.map((item) => item.type)).toEqual(["heading", "note", "action"]);
    const note = items[1];
    expect(note?.type === "note" ? note.label : "").toBe(
      "LM Studio is running, but its server is off. Turn it on in LM Studio under Developer or start it here.",
    );
    const start = items[2];
    if (start?.type !== "action") throw new Error("no start row");
    expect(start.label).toBe("Start server");
    start.run();
    expect(onStart).toHaveBeenCalledWith("lmstudio");
  });

  it("shows a start under way as a row that cannot be used twice, and a failed one in words", () => {
    const sections = modelSections(claude, state({ hint: "appOnly", startable: true }));
    const items = (status: "starting" | "failed") =>
      modelMenuItems("Claude Code", sections, vi.fn(), t, {
        onSearch: vi.fn(),
        onStartServer: vi.fn(),
        startStatus: () => status,
      });
    const waiting = items("starting").at(-1);
    if (waiting?.type !== "action") throw new Error("no start row");
    expect(waiting.label).toBe("Starting the server …");
    expect(waiting.disabled).toBe(true);
    const failed = items("failed");
    expect(failed.map((item) => item.type)).toEqual(["heading", "note", "note", "action"]);
    const notice = failed[2];
    expect(notice?.type === "note" ? notice.label : "").toBe(
      "LM Studio could not be started. Turn the server on in the app.",
    );
    const retry = failed[3];
    expect(retry?.type === "action" ? retry.disabled : null).not.toBe(true);
  });

  it("offers no start where Hangar cannot do it, and nothing without a hint", () => {
    const hinted = modelSections(claude, state({ hint: "appOnly" }));
    const items = modelMenuItems("Claude Code", hinted, vi.fn(), t, {
      onSearch: vi.fn(),
      onStartServer: vi.fn(),
    });
    expect(items.map((item) => item.type)).toEqual(["heading", "note"]);
    expect(modelMenuItems("Claude Code", modelSections(claude, state({})), vi.fn(), t)).toEqual([]);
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

  it("shows dots in the light's color, a word and the numbers for a known size", () => {
    const qwen = row("qwen3:8b");
    expect(qwen.title).toBe(
      "Start Claude Code with qwen3:8b\nFits in your graphics card: needs about 9.6 GB of 12 GB. Runs smoothly. This is an estimate: model size plus room for the context, not a measurement.",
    );
    expect(metaMarkup(qwen)).toContain("fit-green");
    expect(metaMarkup(qwen)).toContain("●●●");
    expect(metaText(qwen)).toContain("Smooth");
  });

  it("shows a grey question mark and says why when the size is unknown", () => {
    const qwen = row("Qwen3 8B");
    expect(metaMarkup(qwen)).toContain("fit-unknown");
    expect(qwen.title).toContain("does not know this model's size");
    // Vendor models carry no light.
    expect(row("Opus 5.5").meta).toBeUndefined();
  });

  it("promises nothing for a cloud model of Ollama: no light, no figures, no bar", () => {
    const state = parseLocalLlmState({
      ollama: {
        running: true,
        models: [{ id: "glm-5:cloud", label: "glm-5:cloud", loaded: false }],
      },
    });
    if (state === null) throw new Error("no state");
    const sections = modelSections({ name: "Aider", localSources: ["ollama"] }, state);
    const cloud = modelMenuItems("Aider", sections, vi.fn(), t).find(
      (item) => item.type === "action" && item.label === "glm-5:cloud",
    );
    const markup = metaMarkup(cloud);
    // Neither "size unknown" nor a light: where it runs is all there is to say.
    expect(metaText(cloud)).toBe("Runs in the cloud");
    expect(markup).not.toContain("model-fit-dots");
    expect(markup).not.toContain("mem-split");
    expect(markup).not.toContain("GB");
    expect(cloud?.type === "action" ? cloud.title : "").toContain("Runs in the cloud");
  });

  it("keeps a row's place and height when Magnitude's figures come later", () => {
    const sections = (late: boolean) =>
      modelSections(
        { name: "Aider", localSources: ["magnitude"] },
        {
          ...LOCAL,
          magnitude: {
            running: true,
            models: ["a", "b"].map((id) => ({
              id,
              label: id,
              loaded: false,
              fit:
                late && id === "b"
                  ? {
                      level: "green",
                      need: GIB,
                      vram: 12 * GIB,
                      ram: 32 * GIB,
                      split: { vram: GIB, ram: 0, disk: 0 },
                    }
                  : { level: "unknown" },
            })),
          },
        },
      );
    const opened = openedLights(sections(false));
    const labels = (items: PopupItem[]) =>
      items.flatMap((item) => (item.type === "action" ? [item.label] : []));
    const before = modelMenuItems("Aider", sections(false), vi.fn(), t);
    const after = modelMenuItems("Aider", sections(true), vi.fn(), t, undefined, [], opened);
    expect(labels(before)).toEqual(["a", "b"]);
    expect(labels(after)).toEqual(["a", "b"]);
    // Opened anew, what runs well comes first.
    expect(labels(modelMenuItems("Aider", sections(true), vi.fn(), t))).toEqual(["b", "a"]);
    // Two lines in both cases: the bar takes the place of the words that stood there.
    for (const item of [...before, ...after]) {
      if (item.type === "action") expect(item.halves).toBe(true);
    }
    expect(metaMarkup(before[2])).toContain("model-memory-note");
    expect(metaMarkup(after[2])).toContain("mem-split");
  });

  it("shows where a model lies: reported while it is loaded, else the estimate", () => {
    const fit = {
      level: "yellow",
      need: 20 * GIB,
      vram: 12 * GIB,
      ram: 32 * GIB,
      split: { vram: 12 * GIB, ram: 8 * GIB, disk: 0 },
    } as const;
    const memory = { vram: 11 * GIB, ram: 8 * GIB, disk: 4 * GIB };
    const sections = modelSections(
      { name: "Aider", localSources: ["ollama"] },
      {
        ...LOCAL,
        ollama: {
          running: true,
          models: [
            { id: "cold", label: "cold", loaded: false, fit },
            { id: "hot", label: "hot", loaded: true, fit, memory },
          ],
        },
      },
    );
    const items = modelMenuItems("Aider", sections, vi.fn(), t);
    const find = (label: string) =>
      items.find((item) => item.type === "action" && item.label === label);
    expect(metaText(find("cold"))).toBe("Slow | about 12 GB VRAM · 8 GB RAM");
    expect(metaText(find("hot"))).toBe("loaded | Slow | 11 GB VRAM · 8 GB RAM · 4 GB SSD");
    expect(metaMarkup(find("hot"))).toContain("mem-split measured");
    const hot = find("hot");
    expect(hot?.type === "action" ? hot.title : "").toContain("reported by Ollama");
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
      unsloth: { running: false, models: [] },
      magnitude: { running: false, models: [] },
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
    // It stands out from the models: an accent and a plus.
    for (const add of adds) {
      expect(add.type === "action" && add.accent).toBe(true);
      expect(add.type === "action" && add.icon).toBeTruthy();
    }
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
      server: "ollama",
    });
  });
});
