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
  parseTopChanged,
  parseTopModels,
  startProblem,
  topFirst,
  TopModelsStore,
  topRanks,
  topSourceText,
  withRecent,
  type CloudModel,
  type TopModels,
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
    expect(
      startProblem("Hermes Agent has no OpenRouter key of its own; store one in Hermes Agent", t),
    ).toBe(
      "[Hermes Agent has no OpenRouter key of its own yet. Store one in a terminal with hermes auth add openrouter, then restart the session.]",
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

describe("the top models", () => {
  const AS_OF = Date.UTC(2026, 10, 29, 12);

  it("reads the backend's list and refuses other shapes", () => {
    expect(
      parseTopModels({
        source: "ranking",
        asOf: AS_OF,
        fetchedAt: AS_OF,
        models: [SONNET, { id: "bad id", label: "x" }, QWEN, SONNET],
      }),
    ).toEqual({ source: "ranking", asOf: AS_OF, models: [SONNET, QWEN] });
    const many = Array.from({ length: 30 }, (_, i) => model(`m/${String(i)}`));
    expect(parseTopModels({ source: "popular", asOf: 0, models: many })?.models).toHaveLength(20);
    for (const value of [
      null,
      "x",
      [],
      { source: "rumor", asOf: AS_OF, models: [SONNET] },
      { source: "ranking", asOf: "today", models: [SONNET] },
      { source: "ranking", asOf: -1, models: [SONNET] },
      { source: "ranking", asOf: Number.NaN, models: [SONNET] },
      { source: "ranking", asOf: 9e18, models: [SONNET] },
      { source: "ranking", asOf: 8.64e15 + 1, models: [SONNET] },
      { source: "ranking", asOf: AS_OF, models: [] },
      { source: "ranking", asOf: AS_OF, models: "x" },
    ]) {
      expect(parseTopModels(value)).toBeNull();
    }
    expect(
      parseTopChanged({
        provider: "openrouter",
        top: { source: "popular", asOf: 1, models: [QWEN] },
      }),
    ).toEqual({ provider: "openrouter", top: { source: "popular", asOf: 1, models: [QWEN] } });
    expect(
      parseTopChanged({
        provider: "elsewhere",
        top: { source: "popular", asOf: 1, models: [QWEN] },
      }),
    ).toBeNull();
    expect(parseTopChanged({ provider: "openrouter", top: null })).toBeNull();
  });

  it("names its source and day in the UI language", () => {
    expect(topSourceText("openrouter", { source: "ranking", asOf: AS_OF }, "en", t)).toBe(
      "Source: OpenRouter (openrouter.ai/rankings), as of Nov 29, 2026 · CC BY 4.0",
    );
    expect(
      topSourceText("openrouter", { source: "ranking", asOf: AS_OF }, "de", createTranslator("de")),
    ).toBe("Quelle: OpenRouter (openrouter.ai/rankings), Stand 29.11.2026 · CC BY 4.0");
    expect(
      topSourceText("openrouter", { source: "popular", asOf: AS_OF }, "de", createTranslator("de")),
    ).toBe("Meistgenutzt bei OpenRouter letzte Woche, Stand 29.11.2026");
  });

  it("never throws for a time no date holds", () => {
    for (const asOf of [9e18, Number.NaN, 8.64e15 + 1]) {
      expect(topSourceText("openrouter", { source: "ranking", asOf }, "en", t)).toBe("");
    }
    // A language Intl does not take still names the day.
    expect(topSourceText("openrouter", { source: "popular", asOf: AS_OF }, "xx-!!", t)).toMatch(
      /2026-11-29/,
    );
  });

  it("puts the top models first in the search, in rank order", () => {
    const all = [model("a/1"), model("b/2"), QWEN, model("c/3"), SONNET];
    const ranks = topRanks([SONNET, QWEN]);
    expect(ranks.get(SONNET.id)).toBe(1);
    expect(topFirst(all, ranks).map((m) => m.id)).toEqual([
      SONNET.id,
      QWEN.id,
      "a/1",
      "b/2",
      "c/3",
    ]);
    expect(topFirst(all, topRanks(undefined))).toEqual(all);
  });

  it("keeps a list until a new one comes and tells only real changes", () => {
    const store = new TopModelsStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.state()).toEqual({ openrouter: null });
    const top = { source: "ranking", asOf: AS_OF, models: [SONNET] };
    store.accept("openrouter", top);
    store.accept("openrouter", { ...top });
    expect(listener).toHaveBeenCalledTimes(1);
    // No list in an answer never removes one.
    store.accept("openrouter", null);
    store.accept("openrouter", "junk");
    expect(store.state().openrouter?.models).toEqual([SONNET]);
    store.accept("openrouter", { ...top, source: "popular" });
    expect(store.state().openrouter?.source).toBe("popular");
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

  it("offers the top models in a submenu with rank, efforts and their source", () => {
    const top: TopModels = {
      source: "ranking",
      asOf: Date.UTC(2026, 10, 29, 12),
      models: [SONNET, QWEN],
    };
    const sections = modelSections(CLAUDE, null, {
      keys: { openrouter: true },
      recent: { openrouter: [QWEN] },
      top: { openrouter: top },
    });
    const onSearch = vi.fn();
    const onOpenRanking = vi.fn();
    const onPick = vi.fn<(model: SessionModel) => void>();
    const items = modelMenuItems("Claude Code", sections, onPick, t, {
      onSearch,
      onOpenRanking,
      language: "en",
    });
    // After the models picked last, before the search.
    expect(rows(items)).toEqual([
      "# Claude Code",
      "Opus",
      "# OpenRouter",
      QWEN.label,
      "Top 2 / ›",
      "Search model…",
    ]);
    const row = items.find((item) => item.key === "openrouter:top");
    if (row?.type !== "action") throw new Error("no top row");
    expect(row.opensSubmenu).toBe(true);
    expect(row.title).toBe("The 2 models used most with tools on OpenRouter");
    expect(row.submenu?.label).toBe("Top 2 on OpenRouter");
    const sub = row.submenu?.items ?? [];
    expect(rows([...sub])).toEqual([
      // The reasoning model keeps its levels; the one picked lately shows no old effort here.
      `${SONNET.label} / ›`,
      QWEN.label,
      "",
      "Source: OpenRouter (openrouter.ai/rankings), as of Nov 29, 2026 · CC BY 4.0",
    ]);
    const first = sub[0];
    if (first?.type !== "action") throw new Error("no model");
    expect(first.icon).toBeDefined();
    first.run();
    expect(onPick).toHaveBeenCalledWith({ source: "openrouter", id: SONNET.id });
    const high = first.submenu?.items[2];
    if (high?.type === "action") high.run();
    expect(onPick).toHaveBeenLastCalledWith({
      source: "openrouter",
      id: SONNET.id,
      effort: "high",
    });
    const source = sub[3];
    if (source?.type !== "action") throw new Error("no source");
    expect(source.quiet).toBe(true);
    expect(source.title).toBe("Open https://openrouter.ai/rankings in the browser");
    source.run();
    expect(onOpenRanking).toHaveBeenCalledWith("openrouter");
  });

  it("shows no top row before there is a list", () => {
    for (const top of [undefined, { openrouter: null }]) {
      const sections = modelSections(CLAUDE, null, {
        keys: { openrouter: true },
        recent: NO_RECENT,
        ...(top === undefined ? {} : { top }),
      });
      const items = modelMenuItems("Claude Code", sections, vi.fn(), t, { onSearch: vi.fn() });
      expect(items.some((item) => item.key === "openrouter:top")).toBe(false);
    }
  });

  it("shows a stored cloud choice on the session", () => {
    const chosen = parseSessionModel({ source: "openrouter", id: SONNET.id });
    expect(chosen).toEqual({ source: "openrouter", id: SONNET.id });
    expect(modelNote(chosen, undefined, t)).toBe(`Model: ${SONNET.id} · OpenRouter`);
    expect(modelBadge(chosen, undefined, t)).toBe("claude-sonnet-4.5");
    expect(parseSessionModel({ source: "elsewhere", id: "x" })).toBeNull();
  });
});
