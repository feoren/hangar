import { describe, expect, it, vi } from "vitest";

import type { Profile, SessionInfo } from "./api";
import { createTranslator, LANGUAGES } from "./i18n";
import {
  effortLabel,
  LOCAL_SERVERS,
  LocalLlmStore,
  modelBadge,
  modelNote,
  modelSections,
  parseFit,
  parseLocalLlmState,
  parseSessionModel,
  parseSplit,
  profileLocalSources,
  profileModels,
  sameLocalLlmState,
  SERVER_NAMES,
  hintText,
  seenModelName,
  serverText,
  shownModel,
  validModelId,
  withModel,
  type LocalLlmState,
  startFailedText,
} from "./localLlm";

const en = createTranslator("en");
const de = createTranslator("de");

const RUNNING: LocalLlmState = {
  ollama: {
    running: true,
    models: [
      { id: "qwen3:8b", label: "qwen3:8b", loaded: true },
      { id: "llama3.2:latest", label: "llama3.2:latest", loaded: false },
    ],
  },
  lmstudio: { running: false, models: [] },
  llamaapp: { running: false, models: [] },
  strata: { running: false, models: [] },
  unsloth: { running: false, models: [] },
  magnitude: { running: false, models: [] },
};

const CLAUDE: Pick<Profile, "name" | "models" | "localSources"> = {
  name: "Claude Code",
  models: [
    { id: "opus", label: "Opus 5.5" },
    { id: "sonnet", label: "Sonnet 5.5" },
  ],
  localSources: ["ollama", "lmstudio"],
};

describe("validModelId", () => {
  it("takes the ids the backend takes", () => {
    for (const id of ["opus", "qwen3:8b", "qwen/qwen3-8b", "gpt-6.2-sol", "a@b+c[1]", "x_y"]) {
      expect(validModelId(id), id).toBe(true);
    }
    expect(validModelId("x".repeat(160))).toBe(true);
  });

  it("refuses empty, long, flag-like and unsafe ids", () => {
    for (const id of ["", "-m", "a b", "a;b", "a&b", "a\nb", "x".repeat(161), 3, null]) {
      expect(validModelId(id), String(id)).toBe(false);
    }
  });
});

describe("parseSessionModel", () => {
  it("reads a choice and drops anything else", () => {
    expect(parseSessionModel({ source: "provider", id: "opus" })).toEqual({
      source: "provider",
      id: "opus",
    });
    expect(parseSessionModel({ source: "ollama", id: "qwen3:8b" })?.source).toBe("ollama");
    expect(parseSessionModel({ source: "cloud", id: "opus" })).toBeNull();
    expect(parseSessionModel({ source: "lmstudio", id: "--rm" })).toBeNull();
    expect(parseSessionModel({ source: "provider", id: "opus", effort: "high" })).toEqual({
      source: "provider",
      id: "opus",
      effort: "high",
    });
    // A bad effort costs only the effort.
    expect(parseSessionModel({ source: "provider", id: "opus", effort: "a b" })).toEqual({
      source: "provider",
      id: "opus",
    });
    expect(parseSessionModel(null)).toBeNull();
    expect(parseSessionModel(["provider", "opus"])).toBeNull();
  });
});

describe("parseLocalLlmState", () => {
  it("reads every server", () => {
    const value = {
      ollama: { running: true, models: [{ id: "qwen3:8b", label: "qwen3:8b", loaded: true }] },
      lmstudio: {
        running: true,
        models: [{ id: "qwen/qwen3-8b", label: "Qwen3 8B", loaded: false }],
      },
      llamaapp: {
        running: true,
        models: [{ id: "unsloth/Qwen3-8B-GGUF:Q4_K_M", label: "Qwen3 8B", loaded: true }],
      },
      strata: { running: true, models: [{ id: "qwen3.6-35b-a3b", label: "x", loaded: false }] },
      unsloth: { running: false, models: [], hint: "keyMissing", keyStored: true },
      magnitude: {
        running: true,
        models: [
          {
            id: "hf:unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf",
            label: "Qwen3.5 0.8B",
            loaded: false,
          },
        ],
      },
    };
    expect(parseLocalLlmState(value)).toEqual(value);
  });

  it("counts a server the answer lacks as off, so an older answer still reads", () => {
    const state = parseLocalLlmState({
      ollama: { running: true, models: [] },
      lmstudio: { running: false, models: [] },
    });
    expect(state?.ollama.running).toBe(true);
    expect(state?.llamaapp).toEqual({ running: false, models: [] });
    expect(state?.strata).toEqual({ running: false, models: [] });
    expect(parseLocalLlmState({ strata: { running: true, models: [] } })?.strata.running).toBe(
      true,
    );
  });

  it("reads a model's size on disk and leaves out what is no size", () => {
    const state = parseLocalLlmState({
      ollama: {
        running: true,
        models: [
          { id: "a", size: 4_920_000_000 },
          { id: "b", size: 0 },
          { id: "c", size: "4 GB" },
          { id: "d", size: 1.5 },
        ],
      },
    });
    expect(state?.ollama.models.map((model) => model.size)).toEqual([
      4_920_000_000,
      undefined,
      undefined,
      undefined,
    ]);
    // A changed size is a change.
    const other = structuredClone(state);
    if (other === null) throw new Error("no state");
    other.ollama.models[0] = { id: "a", label: "a", loaded: false, size: 5_000_000_000 };
    expect(sameLocalLlmState(state, other)).toBe(false);
  });

  it("keeps whether a server is set to another address, and only a real true", () => {
    const state = parseLocalLlmState({
      ollama: { running: false, models: [], custom: true },
      lmstudio: { running: false, models: [], custom: "yes" },
    });
    expect(state?.ollama).toEqual({ running: false, models: [], custom: true });
    expect(state?.lmstudio).toEqual({ running: false, models: [] });
    // The store tells a change of the address alone.
    const store = new LocalLlmStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.accept(RUNNING);
    store.accept({ ...RUNNING, ollama: { ...RUNNING.ollama, custom: true } });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("reads the traffic light and drops what is unclear to unknown", () => {
    const GIB = 1024 ** 3;
    const good = { level: "yellow", need: 20 * GIB, vram: 12 * GIB, ram: 32 * GIB };
    expect(parseFit(good)).toEqual(good);
    // No graphics card found: 0 is a real figure and keeps its stop.
    expect(parseFit({ ...good, vram: 0, unified: true })).toEqual({
      ...good,
      vram: 0,
      unified: true,
    });
    for (const bad of [
      null,
      "green",
      [],
      { level: "green" },
      { level: "purple", need: 1, vram: 1, ram: 1 },
      { level: "green", need: -1, vram: 1, ram: 1 },
      { level: "green", need: 1, vram: "12", ram: 1 },
      { level: "green", need: 1, vram: 1, ram: 0 },
      { level: "unknown", need: 1, vram: 1, ram: 1 },
    ]) {
      expect(parseFit(bad)).toEqual({ level: "unknown" });
    }
    // Magnitude may say "too big" without its figures; the others need theirs.
    expect(parseFit({ level: "red" })).toEqual({ level: "red" });
    expect(parseFit({ level: "red", vram: 0, ram: 5 })).toEqual({ level: "red", vram: 0, ram: 5 });
    expect(parseFit({ level: "yellow", vram: 0, ram: 5 })).toEqual({ level: "unknown" });
    const state = parseLocalLlmState({
      ollama: {
        running: true,
        models: [
          { id: "a", fit: good },
          { id: "b", fit: "x" },
        ],
      },
    });
    expect(state?.ollama.models[0]?.fit).toEqual(good);
    expect(state?.ollama.models[1]).toEqual({ id: "b", label: "b", loaded: false });
    // A changed light is a change.
    const other = structuredClone(state);
    if (other === null) throw new Error("no state");
    other.ollama.models[0] = { id: "a", label: "a", loaded: false, fit: { ...good, level: "red" } };
    expect(sameLocalLlmState(state, other)).toBe(false);
  });

  it("reads where a model lies, and only complete figures", () => {
    const GIB = 1024 ** 3;
    const fit = { level: "yellow", need: 20 * GIB, vram: 12 * GIB, ram: 32 * GIB };
    const split = { vram: 12 * GIB, ram: 8 * GIB, disk: 0 };
    expect(parseFit({ ...fit, split })).toEqual({ ...fit, split });
    for (const bad of [
      null,
      "12 GB",
      [1, 2, 3],
      { vram: 1, ram: 1 },
      { vram: 1, ram: -1, disk: 0 },
      { vram: "1", ram: 1, disk: 0 },
      { vram: 1.5, ram: 1, disk: 0 },
      { vram: 0, ram: 0, disk: 0 },
    ]) {
      expect(parseSplit(bad)).toBeUndefined();
      // The light stays: only the split says nothing.
      expect(parseFit({ ...fit, split: bad })).toEqual(fit);
    }
    const memory = { ...split, context: 32768 };
    const state = parseLocalLlmState({
      ollama: {
        running: true,
        models: [
          { id: "a", loaded: true, memory },
          { id: "b", loaded: false, memory },
          { id: "c", loaded: true, memory: { vram: 1 } },
          { id: "d", loaded: true, memory: { ...split, context: "many" } },
        ],
      },
    });
    // One that is not loaded lies nowhere, whatever the answer says.
    expect(state?.ollama.models.map((model) => model.memory)).toEqual([
      memory,
      undefined,
      undefined,
      split,
    ]);
  });

  it("sees a changed split or memory as a change", () => {
    const fit = { level: "green", need: 5, vram: 9, ram: 9 };
    const state = (ram: number, held: number) =>
      parseLocalLlmState({
        ollama: {
          running: true,
          models: [
            {
              id: "a",
              loaded: true,
              fit: { ...fit, split: { vram: 5, ram, disk: 0 } },
              memory: { vram: held, ram: 0, disk: 0, context: 4096 },
            },
          ],
        },
      });
    expect(sameLocalLlmState(state(0, 5), state(0, 5))).toBe(true);
    expect(sameLocalLlmState(state(0, 5), state(1, 5))).toBe(false);
    expect(sameLocalLlmState(state(0, 5), state(0, 6))).toBe(false);
  });

  it("drops broken models, not the server", () => {
    const state = parseLocalLlmState({
      ollama: {
        running: true,
        models: [
          { id: "ok:1" },
          { id: "-bad" },
          { id: "ok:1", label: "twice" },
          "text",
          { id: "named", label: "  ", loaded: "yes" },
        ],
      },
      lmstudio: { running: false, models: [{ id: "ghost" }] },
    });
    expect(state?.ollama.models).toEqual([
      { id: "ok:1", label: "ok:1", loaded: false },
      { id: "named", label: "named", loaded: false },
    ]);
    // A server that is off holds no models.
    expect(state?.lmstudio).toEqual({ running: false, models: [] });
  });

  it("counts a malformed server as off and keeps at most 200 models", () => {
    const many = Array.from({ length: 250 }, (_, index) => ({ id: `m${String(index)}` }));
    const state = parseLocalLlmState({ ollama: { running: true, models: many }, lmstudio: 7 });
    expect(state?.ollama.models).toHaveLength(200);
    expect(state?.lmstudio).toEqual({ running: false, models: [] });
  });

  it("is null for anything that is no state", () => {
    expect(parseLocalLlmState(null)).toBeNull();
    expect(parseLocalLlmState([])).toBeNull();
    expect(parseLocalLlmState({})).toBeNull();
    expect(parseLocalLlmState({ ollama: { running: "yes" } })).toBeNull();
  });
});

describe("LocalLlmStore", () => {
  it("is unknown until the first answer and tells only real changes", () => {
    const store = new LocalLlmStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    expect(store.state()).toBeNull();
    store.accept("garbage");
    expect(store.state()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    store.accept(RUNNING);
    expect(store.state()).toEqual(RUNNING);
    store.accept(structuredClone(RUNNING));
    expect(listener).toHaveBeenCalledTimes(1);
    store.accept({ ...RUNNING, lmstudio: { running: true, models: [] } });
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    store.accept(RUNNING);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("compares states by content", () => {
    expect(sameLocalLlmState(null, null)).toBe(true);
    expect(sameLocalLlmState(RUNNING, null)).toBe(false);
    const loaded = structuredClone(RUNNING);
    loaded.ollama.models[1] = { id: "llama3.2:latest", label: "llama3.2:latest", loaded: true };
    expect(sameLocalLlmState(RUNNING, loaded)).toBe(false);
  });
});

describe("server names", () => {
  it("name Llama with its address so it is not read as a model family", () => {
    expect(SERVER_NAMES.llamaapp).toBe("Llama (llama.app)");
    expect(SERVER_NAMES.strata).toBe("Strata");
    expect(SERVER_NAMES.unsloth).toBe("Unsloth");
    expect(SERVER_NAMES.magnitude).toBe("Magnitude");
    expect(LOCAL_SERVERS).toEqual([
      "ollama",
      "lmstudio",
      "llamaapp",
      "strata",
      "unsloth",
      "magnitude",
    ]);
  });
});

describe("serverText", () => {
  it("says in words whether the server runs and how many models it has", () => {
    expect(serverText("ollama", RUNNING.ollama, de)).toBe("Ollama läuft · 2 Modelle");
    expect(serverText("ollama", RUNNING.ollama, en)).toBe("Ollama is running · 2 models");
    expect(serverText("lmstudio", RUNNING.lmstudio, de)).toBe("LM Studio ist aus");
    expect(serverText("lmstudio", RUNNING.lmstudio, en)).toBe("LM Studio is off");
    const one = { running: true, models: RUNNING.ollama.models.slice(0, 1) };
    expect(serverText("ollama", one, de)).toBe("Ollama läuft · 1 Modell");
    expect(serverText("lmstudio", { running: true, models: [] }, en)).toBe(
      "LM Studio is running · no models",
    );
  });
});

describe("hints for a server that is not running", () => {
  const off = { running: false, models: [] };

  it("says what to do where the program runs without its server", () => {
    const lmstudio = { ...off, hint: "appOnly" as const };
    expect(serverText("lmstudio", lmstudio, en)).toBe(
      "LM Studio is running, but its server is off. Turn it on in LM Studio under Developer.",
    );
    // A tooltip has no button: it never says the server can be started there.
    expect(serverText("lmstudio", { ...lmstudio, startable: true }, de)).toBe(
      "LM Studio läuft, aber sein Server ist aus. Schalte ihn in LM Studio unter Developer ein.",
    );
    // Where a button is (the menu, Settings), the sentence names it.
    expect(hintText("lmstudio", { ...lmstudio, startable: true }, de, true)).toBe(
      "LM Studio läuft, aber sein Server ist aus. Schalte ihn in LM Studio unter Developer ein oder starte ihn hier.",
    );
    expect(hintText("lmstudio", lmstudio, en, true)).toBe(
      "LM Studio is running, but its server is off. Turn it on in LM Studio under Developer.",
    );
    expect(serverText("strata", { ...off, hint: "appOnly" }, de)).toBe(
      "Strata läuft, aber es ist noch kein Modell gestartet.",
    );
    expect(hintText("ollama", { ...off, hint: "appOnly" }, en)).toBe(
      "Ollama is running, but its server is off.",
    );
    expect(hintText("unsloth", { ...off, hint: "appOnly" }, en)).toBe(
      "Unsloth is running, but its server is off.",
    );
  });

  it("names a missing or refused key and says nothing without a hint", () => {
    expect(serverText("unsloth", { ...off, hint: "keyMissing" }, de)).toBe(
      "Unsloth gefunden, aber der Schlüssel fehlt. Trag ihn in den Einstellungen unter Anbieter ein.",
    );
    expect(serverText("unsloth", { ...off, hint: "keyRejected" }, en)).toBe(
      "Unsloth refuses the stored key. Check it in Settings under Providers.",
    );
    expect(serverText("unsloth", { ...off, hint: "keyAddress", keyStored: true }, de)).toBe(
      "Unsloth gefunden, aber die Adresse wurde geändert. Gib deinen Unsloth-Schlüssel noch einmal ein.",
    );
    expect(hintText("lmstudio", off, en)).toBeNull();
    expect(serverText("lmstudio", off, en)).toBe("LM Studio is off");
  });

  it("reads hint, start and key only where they make sense", () => {
    const state = parseLocalLlmState({
      ollama: { running: true, models: [], hint: "appOnly", startable: true },
      lmstudio: { running: false, models: [], hint: "appOnly", startable: true },
      llamaapp: { running: false, models: [], hint: "nonsense", startable: true },
      strata: { running: false, models: [], startable: true },
      unsloth: { running: false, models: [], hint: "keyMissing", startable: true, keyStored: true },
    });
    expect(
      parseLocalLlmState({ unsloth: { running: false, models: [], hint: "keyAddress" } })?.unsloth
        .hint,
    ).toBe("keyAddress");
    // A running server has no hint and no start, one that wants a key none either; junk is dropped.
    expect(state?.ollama).toEqual({ running: true, models: [] });
    expect(state?.lmstudio).toEqual({
      running: false,
      models: [],
      hint: "appOnly",
      startable: true,
    });
    expect(state?.llamaapp).toEqual({ running: false, models: [], startable: true });
    expect(state?.strata).toEqual({ running: false, models: [], startable: true });
    expect(state?.unsloth).toEqual({
      running: false,
      models: [],
      hint: "keyMissing",
      keyStored: true,
    });
  });

  it("compares hints, so a new one reaches the window", () => {
    const base = { ...RUNNING, lmstudio: { running: false, models: [] } };
    const hinted = {
      ...RUNNING,
      lmstudio: { running: false, models: [], hint: "appOnly" as const },
    };
    expect(sameLocalLlmState(base, hinted)).toBe(false);
    expect(sameLocalLlmState(hinted, { ...hinted })).toBe(true);
  });

  it("puts the hint into the menu of a program that can use that server", () => {
    const state: LocalLlmState = {
      ...RUNNING,
      lmstudio: { running: false, models: [], hint: "appOnly", startable: true },
    };
    const sections = modelSections(CLAUDE, state);
    expect(sections.map((section) => section.source)).toEqual(["provider", "ollama", "lmstudio"]);
    const hinted = sections[2];
    expect(hinted?.entries).toEqual([]);
    expect(hinted?.hint?.server).toBe("lmstudio");
    // A program that cannot use the server is not told about it.
    expect(
      modelSections({ name: "Aider", localSources: ["ollama"] }, state).map((s) => s.source),
    ).toEqual(["ollama"]);
    // A server without any hint stays out of the menu, as before.
    expect(modelSections(CLAUDE, RUNNING).map((section) => section.source)).toEqual([
      "provider",
      "ollama",
    ]);
  });
});

describe("profile fields", () => {
  it("reads the vendor models and local sources defensively", () => {
    expect(profileModels({})).toEqual([]);
    expect(
      profileModels({
        models: [
          { id: "opus", label: "Opus 5.5" },
          { id: "opus", label: "again" },
          { id: "-x", label: "bad" },
          { id: "haiku", label: "" },
        ],
      }),
    ).toEqual([
      { id: "opus", label: "Opus 5.5" },
      { id: "haiku", label: "haiku" },
    ]);
    expect(
      profileModels({
        models: [
          {
            id: "opus",
            label: "Opus",
            efforts: ["low", "low", "High", "-x", "a b", "max"],
            defaultEffort: "max",
          },
          { id: "sonnet", label: "Sonnet", efforts: ["low"], defaultEffort: "ultra" },
          { id: "haiku", label: "Haiku", efforts: [] },
        ],
      }),
    ).toEqual([
      { id: "opus", label: "Opus", efforts: ["low", "max"], defaultEffort: "max" },
      { id: "sonnet", label: "Sonnet", efforts: ["low"] },
      { id: "haiku", label: "Haiku" },
    ]);
    expect(profileLocalSources({})).toEqual([]);
    expect(profileLocalSources({ localSources: ["lmstudio", "ollama"] })).toEqual([
      "ollama",
      "lmstudio",
    ]);
  });
});

describe("modelSections", () => {
  it("lists the program's models first, then only running servers with models", () => {
    const sections = modelSections(CLAUDE, RUNNING);
    expect(sections.map((section) => [section.source, section.heading])).toEqual([
      ["provider", "Claude Code"],
      ["ollama", "Ollama"],
    ]);
    expect(sections[0]?.entries.map((entry) => entry.model)).toEqual([
      { source: "provider", id: "opus" },
      { source: "provider", id: "sonnet" },
    ]);
    expect(sections[1]?.entries.map((entry) => [entry.model.id, entry.loaded])).toEqual([
      ["qwen3:8b", true],
      ["llama3.2:latest", false],
    ]);
  });

  it("offers local models only to programs that can use that server", () => {
    expect(modelSections({ ...CLAUDE, localSources: ["lmstudio"] }, RUNNING)).toHaveLength(1);
    expect(modelSections({ name: "Aider", localSources: ["ollama"] }, RUNNING)).toHaveLength(1);
  });

  it("leaves out a server set to another address for programs that only reach its default", () => {
    const codex: Pick<Profile, "name" | "localSources" | "localDefaultOnly"> = {
      name: "Codex CLI",
      localSources: ["ollama"],
      localDefaultOnly: ["ollama"],
    };
    // At the default address the program gets the server like every other.
    expect(modelSections(codex, RUNNING).map((section) => section.source)).toEqual(["ollama"]);
    const moved: LocalLlmState = { ...RUNNING, ollama: { ...RUNNING.ollama, custom: true } };
    expect(modelSections(codex, moved)).toEqual([]);
    // A program that takes the address keeps it.
    expect(
      modelSections({ name: "Aider", localSources: ["ollama"] }, moved).map((s) => s.source),
    ).toEqual(["ollama"]);
  });

  it("leaves out a server that answers only with its key for programs that pass none", () => {
    const keyless: Pick<Profile, "name" | "localSources" | "localKeyless"> = {
      name: "Codex CLI",
      localSources: ["ollama", "lmstudio"],
      localKeyless: ["ollama", "lmstudio"],
    };
    const keyed: LocalLlmState = { ...RUNNING, ollama: { ...RUNNING.ollama, keyNeeded: true } };
    // Without the mark nothing changes; with it the program is not offered that server.
    expect(modelSections(keyless, RUNNING).map((section) => section.source)).toEqual(["ollama"]);
    expect(modelSections(keyless, keyed)).toEqual([]);
    // A program that passes the key keeps it, and so does a server that needs none.
    expect(
      modelSections({ name: "Claude Code", localSources: ["ollama"] }, keyed).map((s) => s.source),
    ).toEqual(["ollama"]);
    expect(
      modelSections({ ...keyless, localKeyless: ["lmstudio"] }, keyed).map((s) => s.source),
    ).toEqual(["ollama"]);
  });

  it("reads keyNeeded from the state and ignores anything but true", () => {
    const state = parseLocalLlmState({
      ollama: { running: true, models: [], keyNeeded: true, keyStored: true },
      lmstudio: { running: true, models: [], keyNeeded: "yes" },
    });
    expect(state?.ollama.keyNeeded).toBe(true);
    expect(state?.lmstudio.keyNeeded).toBeUndefined();
    expect(state?.strata.keyNeeded).toBeUndefined();
  });

  it("is empty without any choice, so the row gets no menu", () => {
    expect(modelSections({ name: "PowerShell" }, RUNNING)).toEqual([]);
    expect(modelSections({ name: "Aider", localSources: ["ollama"] }, null)).toEqual([]);
    const empty: LocalLlmState = {
      ollama: { running: true, models: [] },
      lmstudio: { running: false, models: [] },
      llamaapp: { running: true, models: [] },
      strata: { running: false, models: [] },
      unsloth: { running: false, models: [] },
      magnitude: { running: false, models: [] },
    };
    // A running Ollama without models still offers "Add model" (the way to its first one); Llama
    // (llama.app) cannot download, so it offers nothing.
    expect(
      modelSections({ name: "Aider", localSources: ["ollama", "lmstudio", "llamaapp"] }, empty),
    ).toEqual([{ source: "ollama", heading: "Ollama", entries: [], add: "ollama" }]);
  });

  it("offers adding a model only where the server can take one from this computer", () => {
    const running: LocalLlmState = {
      ollama: { running: true, models: [{ id: "qwen3:8b", label: "qwen3:8b", loaded: false }] },
      lmstudio: { running: true, models: [], custom: true },
      llamaapp: { running: true, models: [{ id: "m", label: "m", loaded: false }] },
      strata: { running: false, models: [] },
      unsloth: { running: false, models: [] },
      magnitude: { running: false, models: [] },
    };
    const sections = modelSections(
      { name: "Aider", localSources: ["ollama", "lmstudio", "llamaapp"] },
      running,
    );
    expect(sections.map((section) => [section.source, section.add])).toEqual([
      ["ollama", "ollama"],
      ["llamaapp", undefined],
    ]);
  });

  it("marks the Ollama models that came from Hugging Face as removable, and no others", () => {
    const running: LocalLlmState = {
      ollama: {
        running: true,
        models: [
          { id: "hf.co/unsloth/Qwen3-GGUF:Q4_K_M", label: "Qwen3", loaded: false },
          { id: "qwen3:8b", label: "qwen3:8b", loaded: false },
        ],
      },
      lmstudio: {
        running: true,
        models: [{ id: "hf.co/x/y", label: "y", loaded: false }],
      },
      llamaapp: { running: false, models: [] },
      strata: { running: false, models: [] },
      unsloth: { running: false, models: [] },
      magnitude: { running: false, models: [] },
    };
    const sections = modelSections(
      { name: "Aider", localSources: ["ollama", "lmstudio"] },
      running,
    );
    expect(sections[0]?.entries.map((entry) => entry.removable)).toEqual([true, undefined]);
    expect(sections[1]?.entries.map((entry) => entry.removable)).toEqual([undefined]);
  });

  describe("of Magnitude", () => {
    it("offers adding with its tool installed, and removing its own downloads only", () => {
      const state = parseLocalLlmState({
        ...RUNNING,
        magnitude: {
          running: true,
          installs: true,
          models: [
            { id: "hf:org/a/a.gguf", label: "A", removable: true },
            { id: "hf:org/b/b.gguf", label: "B" },
          ],
        },
      });
      const sections = modelSections({ name: "Aider", localSources: ["magnitude"] }, state);
      expect(sections[0]?.add).toBe("magnitude");
      expect(sections[0]?.entries.map((entry) => entry.removable)).toEqual([true, undefined]);
    });

    const labels = (models: { id: string; label: string }[], magnitude = {}) =>
      modelSections(
        { name: "Aider", localSources: ["magnitude"] },
        {
          ...RUNNING,
          magnitude: {
            running: true,
            models: models.map((model) => ({ ...model, loaded: false })),
            ...magnitude,
          },
        },
      ).map((section) => ({
        heading: section.heading,
        add: section.add,
        entries: section.entries.map((entry) => [entry.label, entry.removable]),
      }));

    it("offers its models, but neither adding nor removing one", () => {
      expect(labels([{ id: "hf:org/Qwen3-GGUF/Qwen3-Q4_K_M.gguf", label: "Qwen3" }])).toEqual([
        { heading: "Magnitude", add: undefined, entries: [["Qwen3", undefined]] },
      ]);
      // Without a model there is nothing to pick, so no section either.
      expect(labels([])).toEqual([]);
    });

    it("tells files of one model apart and shows no bare path", () => {
      const entries = labels([
        { id: "hf:org/Qwen3-GGUF/Qwen3-Q4_K_M.gguf", label: "Qwen3" },
        { id: "hf:org/Qwen3-GGUF/Qwen3-Q8_0.gguf", label: "Qwen3" },
        { id: "hf:org/Gemma-GGUF/Gemma-Q4.gguf", label: "hf:org/Gemma-GGUF/Gemma-Q4.gguf" },
        { id: "hf:a/LFM-GGUF/LFM-Q4.gguf", label: "LFM" },
        { id: "hf:b/LFM-GGUF/LFM-Q4.gguf", label: "LFM" },
      ])[0]?.entries.map(([label]) => label);
      expect(entries).toEqual([
        "Qwen3-Q4_K_M",
        "Qwen3-Q8_0",
        "Gemma-Q4",
        "hf:a/LFM-GGUF/LFM-Q4.gguf",
        "hf:b/LFM-GGUF/LFM-Q4.gguf",
      ]);
    });

    it("counts as off when an older answer lacks it", () => {
      expect(parseLocalLlmState({ ollama: { running: true, models: [] } })?.magnitude).toEqual({
        running: false,
        models: [],
      });
      const alone = { magnitude: { running: true, models: [] } };
      expect(parseLocalLlmState(alone)?.magnitude.running).toBe(true);
    });
  });
});

describe("modelNote", () => {
  it("names a vendor model by its label and a local one with its server", () => {
    expect(modelNote({ source: "provider", id: "opus" }, CLAUDE, de)).toBe("Modell: Opus 5.5");
    expect(modelNote({ source: "provider", id: "gone" }, CLAUDE, en)).toBe("Model: gone");
    expect(modelNote({ source: "ollama", id: "qwen3:8b" }, CLAUDE, en)).toBe(
      "Model: qwen3:8b · Ollama",
    );
    expect(modelNote({ source: "lmstudio", id: "qwen/qwen3-8b" }, undefined, en)).toBe(
      "Model: qwen/qwen3-8b · LM Studio",
    );
    expect(modelNote(null, CLAUDE, en)).toBeNull();
    expect(modelNote(undefined, CLAUDE, en)).toBeNull();
  });

  it("names a chosen effort after the model", () => {
    expect(modelNote({ source: "provider", id: "opus", effort: "high" }, CLAUDE, de)).toBe(
      "Modell: Opus 5.5 · Hoch",
    );
    expect(modelNote({ source: "provider", id: "opus", effort: "xhigh" }, CLAUDE, en)).toBe(
      "Model: Opus 5.5 · Extra high",
    );
  });
});

describe("modelBadge", () => {
  it("shows the model and, when chosen, its effort", () => {
    expect(modelBadge({ source: "provider", id: "opus" }, CLAUDE, de)).toBe("Opus 5.5");
    expect(modelBadge({ source: "provider", id: "opus", effort: "high" }, CLAUDE, de)).toBe(
      "Opus 5.5 · Hoch",
    );
    // A long name is cut, the effort still shows.
    const long = { source: "provider", id: "x".repeat(40), effort: "max" } as const;
    expect(modelBadge(long, undefined, de)).toBe(`${"x".repeat(21)}… · Maximal`);
    expect(modelBadge({ source: "ollama", id: "hf.co/org/Qwen3:Q4" }, CLAUDE, de)).toBe("Qwen3:Q4");
    // Magnitude's ids are file paths: the name shows, without its folders and ".gguf".
    expect(
      modelBadge(
        { source: "magnitude", id: "hf:unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf" },
        CLAUDE,
        de,
      ),
    ).toBe("Qwen3.5-0.8B-Q4_K_M");
    expect(modelBadge(null, CLAUDE, de)).toBeNull();
  });
});

describe("effortLabel", () => {
  it("names the known levels in the language and any other as the program does", () => {
    expect(
      ["low", "medium", "high", "xhigh", "max", "ultra"].map((effort) => effortLabel(effort, de)),
    ).toEqual(["Niedrig", "Mittel", "Hoch", "Extra hoch", "Maximal", "Ultra"]);
    expect(effortLabel("turbo", de)).toBe("turbo");
    expect(effortLabel("constructor", en)).toBe("constructor");
  });
});

describe("withModel", () => {
  const info: SessionInfo = {
    id: 1,
    profileId: "claude",
    title: "Claude Code",
    cwd: "C:\\work",
    status: "running",
    exitCode: null,
    createdAt: 0,
  };

  it("keeps the backend's answer, else the one asked for", () => {
    const opus = { source: "provider", id: "opus" } as const;
    const local = { source: "ollama", id: "qwen3:8b" } as const;
    expect(withModel({ ...info, model: local }, opus).model).toEqual(local);
    expect(withModel(info, opus).model).toEqual(opus);
    expect(withModel(info, null).model).toBeNull();
  });

  it("drops a stored model the backend started without", () => {
    const gone = { source: "provider", id: "opus-4" } as const;
    expect(withModel({ ...info, model: null }, gone).model).toBeNull();
  });
});

describe("seenModelName", () => {
  it("reads a Claude model id as family and version", () => {
    expect(seenModelName("claude-opus-5-5", undefined)).toBe("Opus 5.5");
    expect(seenModelName("claude-sonnet-5", undefined)).toBe("Sonnet 5");
    expect(seenModelName("claude-sonnet-4-5-20250929", undefined)).toBe("Sonnet 4.5");
    expect(seenModelName("claude-opus-5-5[1m]", undefined)).toBe("Opus 5.5");
    expect(seenModelName("claude-fable-5-2", undefined)).toBe("Fable 5.2");
  });

  it("takes the program's own label for an id it lists, else the id without its folders", () => {
    expect(seenModelName("opus", CLAUDE)).toBe("Opus 5.5");
    expect(seenModelName("qwen/qwen3-coder", CLAUDE)).toBe("qwen3-coder");
    expect(seenModelName("gpt-6.2-sol", undefined)).toBe("gpt-6.2-sol");
    expect(seenModelName("hf:unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf", undefined)).toBe(
      "Qwen3.5-0.8B-Q4_K_M",
    );
  });
});

describe("shownModel", () => {
  it("prefers the chosen model and falls back to the one seen", () => {
    const chosen = { source: "provider", id: "sonnet", effort: "high" } as const;
    expect(shownModel(chosen, "claude-opus-5-5", CLAUDE, en)).toEqual({
      text: "Sonnet 5.5 · High",
      title: "Model: Sonnet 5.5 · High",
    });
    expect(shownModel(null, "claude-opus-5-5", CLAUDE, en)).toEqual({
      text: "Opus 5.5",
      title: "Model: Opus 5.5",
    });
    expect(shownModel(undefined, undefined, CLAUDE, en)).toBeNull();
    expect(shownModel(null, "bad model", CLAUDE, en)).toBeNull();
  });
});

describe("startFailedText", () => {
  it("names the switch in the app for LM Studio alone, in every language", () => {
    for (const language of LANGUAGES) {
      const t = createTranslator(language);
      const general = startFailedText("ollama", t);
      const lmstudio = startFailedText("lmstudio", t);
      expect(general).toContain("Ollama");
      expect(lmstudio.startsWith(general.replace("Ollama", "LM Studio")), language).toBe(true);
      expect(lmstudio.length).toBeGreaterThan(general.replace("Ollama", "LM Studio").length);
    }
  });
});
