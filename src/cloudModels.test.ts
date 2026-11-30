// Cloud providers as a model source (ADR 0038): the window's view of stored keys, the model list,
// the models picked last, the search and how a cloud model shows in the menu and on a session.

import { describe, expect, it, vi } from "vitest";

import type { SessionModel } from "./api";
import {
  filterModels,
  keyProblem,
  MAX_RECENT,
  missingKeyProvider,
  NO_RECENT,
  parseCloudModels,
  parseProviderKeys,
  parseRecent,
  profileRemoteEfforts,
  profileRemoteSources,
  ProviderKeysStore,
  startProblem,
  withRecent,
  type CloudModel,
} from "./cloudModels";
import { createTranslator } from "./i18n";
import { modelBadge, modelNote, modelSections, parseSessionModel } from "./localLlm";
import { modelMenuItems } from "./ModelMenu";

const t = createTranslator("en");

const SONNET: CloudModel = {
  id: "anthropic/claude-sonnet-4.5",
  label: "Claude Sonnet 4.5",
  reasoning: true,
};
const QWEN: CloudModel = {
  id: "qwen/qwen3-coder:free",
  label: "Qwen3 Coder (free)",
  reasoning: false,
};

function model(id: string, label = id): CloudModel {
  return { id, label, reasoning: false };
}

describe("parseProviderKeys", () => {
  it("reads whether a key is stored and nothing else", () => {
    expect(parseProviderKeys({ openrouter: true })).toEqual({ openrouter: true });
    expect(parseProviderKeys({ openrouter: false, other: "x" })).toEqual({ openrouter: false });
    for (const bad of [null, [], "x", {}, { openrouter: "yes" }, { openrouter: 1 }]) {
      expect(parseProviderKeys(bad)).toBeNull();
    }
  });
});

describe("parseCloudModels", () => {
  it("keeps valid ids once with a label and the reasoning flag, drops the rest", () => {
    expect(
      parseCloudModels([
        { id: SONNET.id, label: SONNET.label, reasoning: true },
        { id: QWEN.id, label: "  ", reasoning: "yes" },
        { id: SONNET.id, label: "Duplicate" },
        { id: "~anthropic/claude-opus-latest", label: "Alias" },
        { id: "-x", label: "Flag" },
        { id: "a b", label: "Space" },
        { id: 7 },
        null,
        "x",
      ]),
    ).toEqual([SONNET, model(QWEN.id)]);
    expect(parseCloudModels({ data: [] })).toBeNull();
    expect(parseCloudModels(null)).toBeNull();
    const many = Array.from({ length: 1200 }, (_, i) => ({ id: `m/${String(i)}`, label: "M" }));
    expect(parseCloudModels(many)).toHaveLength(1000);
  });
});

describe("profile fields", () => {
  it("read the providers and the efforts defensively", () => {
    expect(profileRemoteSources({ remoteSources: ["openrouter"] })).toEqual(["openrouter"]);
    expect(profileRemoteSources({})).toEqual([]);
    expect(profileRemoteEfforts({ remoteEfforts: ["low", "low", "High", "-x", "high"] })).toEqual([
      "low",
      "high",
    ]);
    expect(profileRemoteEfforts({})).toEqual([]);
  });
});

describe("the models picked last", () => {
  it("keep the newest first, each once, at most five", () => {
    let recent = NO_RECENT;
    for (let i = 0; i < 7; i++) {
      recent = withRecent(recent, "openrouter", model(`m/${String(i)}`));
    }
    expect(recent.openrouter.map((entry) => entry.id)).toEqual(["m/6", "m/5", "m/4", "m/3", "m/2"]);
    recent = withRecent(recent, "openrouter", { ...model("m/3"), effort: "high" });
    expect(recent.openrouter.map((entry) => entry.id)).toEqual(["m/3", "m/6", "m/5", "m/4", "m/2"]);
    expect(recent.openrouter[0]?.effort).toBe("high");
    expect(recent.openrouter).toHaveLength(MAX_RECENT);
  });

  it("read back from storage defensively, with their effort", () => {
    const stored: unknown = JSON.parse(
      JSON.stringify({ openrouter: [{ ...SONNET, effort: "medium" }] }),
    );
    expect(parseRecent(stored)).toEqual({ openrouter: [{ ...SONNET, effort: "medium" }] });
    expect(parseRecent({ openrouter: [{ id: "a b" }, { ...QWEN, effort: "&x" }] })).toEqual({
      openrouter: [QWEN],
    });
    for (const bad of [null, "x", [], { openrouter: "x" }]) {
      expect(parseRecent(bad)).toEqual(NO_RECENT);
    }
  });
});

describe("filterModels", () => {
  it("needs every word in the id or the label, ignoring case", () => {
    const models = [SONNET, QWEN, model("openai/gpt-5", "GPT-5")];
    expect(filterModels(models, "")).toEqual(models);
    expect(filterModels(models, "  ")).toEqual(models);
    expect(filterModels(models, "SONNET")).toEqual([SONNET]);
    expect(filterModels(models, "qwen free")).toEqual([QWEN]);
    expect(filterModels(models, "anthropic gpt")).toEqual([]);
  });
});

describe("keyProblem", () => {
  it("mirrors the backend's rule", () => {
    expect(keyProblem("  sk-or-v1-abc\n")).toBeNull();
    expect(keyProblem("")).toBe("empty");
    expect(keyProblem("   ")).toBe("empty");
    expect(keyProblem("sk or")).toBe("spaces");
    expect(keyProblem("sk\tor")).toBe("spaces");
    expect(keyProblem("sk\u0007or")).toBe("spaces");
    expect(keyProblem("x".repeat(1280))).toBeNull();
    expect(keyProblem("x".repeat(1281))).toBe("long");
  });
});

describe("a start without the key", () => {
  it("is recognized in the backend's error and said in the language", () => {
    const error = "No OpenRouter key is stored; enter it in Settings under Providers";
    expect(missingKeyProvider(error)).toBe("openrouter");
    expect(missingKeyProvider("The program was not found")).toBeNull();
    expect(missingKeyProvider("No Elsewhere key is stored; x")).toBeNull();
    expect(startProblem(error, t)).toBe(
      "[The OpenRouter key is missing. Enter it in Settings under Providers, then restart the session.]",
    );
    expect(startProblem("boom", t)).toBe(t("terminal.startFailed", { error: "boom" }));
  });
});

describe("ProviderKeysStore", () => {
  it("is unknown until the first answer and tells only real changes", () => {
    const store = new ProviderKeysStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.state()).toBeNull();
    store.accept("junk");
    expect(listener).not.toHaveBeenCalled();
    store.accept({ openrouter: false });
    store.accept({ openrouter: false });
    expect(listener).toHaveBeenCalledTimes(1);
    store.accept({ openrouter: true });
    expect(store.state()).toEqual({ openrouter: true });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

const CLAUDE = {
  name: "Claude Code",
  models: [{ id: "opus", label: "Opus" }],
  remoteSources: ["openrouter" as const],
  remoteEfforts: ["low", "medium", "high"],
};

function rows(items: ReturnType<typeof modelMenuItems>): string[] {
  return items.map((item) =>
    item.type === "heading"
      ? `# ${item.label}`
      : item.type === "action"
        ? [item.label, item.detail, item.submenu === undefined ? "" : "›"]
            .filter(Boolean)
            .join(" / ")
        : "",
  );
}

describe("the cloud section of a program's menu", () => {
  it("offers the models picked last with their efforts and the search while a key is stored", () => {
    const sections = modelSections(CLAUDE, null, {
      keys: { openrouter: true },
      recent: { openrouter: [{ ...SONNET, effort: "high" }, QWEN] },
    });
    expect(sections.map((section) => section.source)).toEqual(["provider", "openrouter"]);
    const onSearch = vi.fn();
    const onPick = vi.fn<(model: SessionModel) => void>();
    const items = modelMenuItems("Claude Code", sections, onPick, t, { onSearch });
    expect(rows(items)).toEqual([
      "# Claude Code",
      "Opus",
      "# OpenRouter",
      // A reasoning model: its last effort and the levels; Qwen takes none.
      `${SONNET.label} / High / ›`,
      QWEN.label,
      "Search model…",
    ]);
    const sonnet = items.find((item) => item.type === "action" && item.label === SONNET.label);
    if (sonnet?.type !== "action") throw new Error("no row");
    sonnet.run();
    expect(onPick).toHaveBeenCalledWith({ source: "openrouter", id: SONNET.id, effort: "high" });
    expect(sonnet.submenu?.items.map((item) => (item.type === "action" ? item.label : ""))).toEqual(
      ["Low", "Medium", "High"],
    );
    const low = sonnet.submenu?.items[0];
    if (low?.type === "action") low.run();
    expect(onPick).toHaveBeenLastCalledWith({ source: "openrouter", id: SONNET.id, effort: "low" });
    const search = items.find((item) => item.key === "openrouter:search");
    if (search?.type === "action") search.run();
    expect(onSearch).toHaveBeenCalledWith("openrouter");
  });

  it("offers no efforts where the program takes none", () => {
    const sections = modelSections({ ...CLAUDE, remoteEfforts: [] }, null, {
      keys: { openrouter: true },
      recent: { openrouter: [{ ...SONNET, effort: "high" }] },
    });
    const entry = sections[1]?.entries[0];
    expect(entry?.efforts).toEqual([]);
    expect(entry?.model).toEqual({ source: "openrouter", id: SONNET.id });
  });

  it("shows nothing of the provider without a key or while the keys are unknown", () => {
    for (const keys of [{ openrouter: false }, null]) {
      const sections = modelSections(CLAUDE, null, {
        keys,
        recent: { openrouter: [SONNET] },
      });
      expect(sections.map((section) => section.source)).toEqual(["provider"]);
    }
    // A program with only the provider gets no "›" at all without a key.
    const aider = modelSections({ name: "Aider", remoteSources: ["openrouter"] }, null, {
      keys: { openrouter: false },
      recent: { openrouter: [SONNET] },
    });
    expect(aider).toEqual([]);
    const plain = modelSections({ name: "Gemini CLI" }, null, {
      keys: { openrouter: true },
      recent: NO_RECENT,
    });
    expect(plain).toEqual([]);
  });

  it("shows a stored cloud choice on the session", () => {
    const chosen = parseSessionModel({ source: "openrouter", id: SONNET.id });
    expect(chosen).toEqual({ source: "openrouter", id: SONNET.id });
    expect(modelNote(chosen, undefined, t)).toBe(`Model: ${SONNET.id} · OpenRouter`);
    expect(modelBadge(chosen, undefined, t)).toBe("claude-sonnet-4.5");
    expect(parseSessionModel({ source: "elsewhere", id: "x" })).toBeNull();
  });
});
