import { describe, expect, it } from "vitest";

import { createTranslator } from "./i18n";
import { BACKEND_KEYS, defaultSettings, type Settings } from "./settings";
import {
  applySyncChanges,
  canonical,
  changedSince,
  settingsMarks,
  isSyncedKey,
  planRun,
  takeDelivery,
  MAX_SYNCED_VALUE,
  MAX_RETRY_MS,
  parseEnableResult,
  parsePendingResult,
  parseRunResult,
  parseSyncProblem,
  parseSyncView,
  retryDelayMs,
  SYNCED_KEYS,
  settingsToSync,
  syncProblemText,
  type SyncProblemKind,
} from "./settingsSync";

const t = createTranslator("en");
const VIEW = {
  available: true,
  scope: "https://hangar.example/api/v1#7",
  enabled: true,
  hasKey: true,
  needsCode: false,
  lastSyncAt: 5,
  pendingProfiles: [{ name: "Tool", isNew: true, toml: 'command = "tool"', keys: [] }],
  pendingHash: "abc",
  refusedAgents: ["helper"],
  profilesTooLarge: false,
};

function settings(): Settings {
  return defaultSettings("en");
}

describe("the allowlist", () => {
  it("names only settings that exist", () => {
    const known = Object.keys(settings());
    for (const key of SYNCED_KEYS) expect(known).toContain(key);
    expect(new Set(SYNCED_KEYS).size).toBe(SYNCED_KEYS.length);
  });

  it("holds nothing the backend keeps and nothing tied to this computer", () => {
    for (const key of BACKEND_KEYS) expect(isSyncedKey(key)).toBe(false);
    for (const key of [
      "language",
      "powerSaving",
      "keepInTray",
      "scrollbackLines",
      "showVersions",
      "checkProgramUpdates",
      "subAgentExcerpts",
      "drivePlace",
      "notePlace",
      "notesOpenIn",
      "notesPanelHidden",
      "speech",
      "dictation",
      "snippets",
    ]) {
      expect(isSyncedKey(key), key).toBe(false);
    }
  });
});

describe("settingsToSync", () => {
  it("sends nothing for the defaults", () => {
    expect(settingsToSync(settings())).toEqual([]);
  });

  it("sends only what differs, as canonical JSON", () => {
    const changed: Settings = { ...settings(), accent: "green", quietSeconds: 7 };
    const sent = settingsToSync(changed);
    expect(sent.map((entry) => entry.key).sort()).toEqual(["accent", "quietSeconds"]);
    expect(sent.find((entry) => entry.key === "quietSeconds")?.value).toBe("7");
    expect(sent.find((entry) => entry.key === "accent")?.value).toBe(JSON.stringify("green"));
  });

  it("never sends a key outside the list, even when it differs", () => {
    const changed: Settings = { ...settings(), keepInTray: true, scrollbackLines: 9000 };
    expect(settingsToSync(changed)).toEqual([]);
  });

  it("keeps a value that is too large on this computer", () => {
    const base = settings();
    const image = { kind: "image", src: `data:image/png;base64,${"A".repeat(23_000)}` } as const;
    const big: Settings = {
      ...base,
      programs: {
        order: [],
        hidden: [],
        icons: { one: image, two: image, three: image },
      },
    };
    expect(canonical(big.programs).length).toBeGreaterThan(MAX_SYNCED_VALUE);
    expect(settingsToSync(big).some((entry) => entry.key === "programs")).toBe(false);
  });

  it("writes an object the same way whatever its key order", () => {
    expect(canonical({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}',
    );
  });
});

describe("planRun", () => {
  const image = { kind: "image", src: `data:image/png;base64,${"A".repeat(23_000)}` } as const;
  const big: Settings = {
    ...settings(),
    programs: { order: [], hidden: [], icons: { one: image, two: image, three: image } },
  };

  it("sends what differs and names a value that is too large as unreadable", () => {
    expect(planRun(settings(), {})).toEqual({ send: [], misread: [], unreadable: [], held: {} });
    const plain = planRun({ ...settings(), accent: "green" }, {});
    expect(plain.send.map((entry) => entry.key)).toEqual(["accent"]);
    const large = planRun(big, {});
    expect(large.unreadable).toEqual(["programs"]);
    expect(large.send.some((entry) => entry.key === "programs")).toBe(false);
  });

  it("reports a held key as misread while it is exactly what it became, and never sends it", () => {
    const held = { accent: canonical(settings().accent) };
    expect(planRun(settings(), held).misread).toEqual(["accent"]);
    const cut = { ...settings(), quietSeconds: 7 };
    const plan = planRun(cut, { quietSeconds: "7" });
    expect(plan.misread).toEqual(["quietSeconds"]);
    expect(plan.send).toEqual([]);
    expect(plan.held).toEqual({ quietSeconds: "7" });
  });

  it("counts a real change here as the person's own: sent, and no longer held", () => {
    const plan = planRun({ ...settings(), quietSeconds: 9 }, { quietSeconds: "7" });
    expect(plan.misread).toEqual([]);
    expect(plan.send).toEqual([{ key: "quietSeconds", value: "9" }]);
    expect(plan.held).toEqual({});
    // Back to the default is a change as well: it travels as a removal.
    const back = planRun(settings(), { quietSeconds: "7" });
    expect(back.send).toEqual([]);
    expect(back.misread).toEqual([]);
    expect(back.held).toEqual({});
  });
});

describe("every setting is decided", () => {
  // A new setting must be put on one of the three lists: it travels, the backend keeps it, or it
  // belongs to this computer. Adding one without deciding fails here.
  const DEVICE_BOUND = [
    "language",
    "powerSaving",
    "keepInTray",
    "showVersions",
    "checkProgramUpdates",
    "scrollbackLines",
    "subAgentExcerpts",
    "drivePlace",
    "notePlace",
    "notesOpenIn",
    "notesPanelHidden",
    "dictation",
    "speech",
  ];

  it("leaves no setting without a decision", () => {
    const decided = new Set<string>([...SYNCED_KEYS, ...BACKEND_KEYS, ...DEVICE_BOUND]);
    expect(Object.keys(settings()).filter((key) => !decided.has(key))).toEqual([]);
    expect(DEVICE_BOUND.filter((key) => isSyncedKey(key))).toEqual([]);
  });
});

describe("a change made here while a run was under way", () => {
  it("is found by comparing with the settings at the start", () => {
    const before = settingsMarks(settings());
    const now: Settings = { ...settings(), quietSeconds: 7, accent: "green" };
    expect([...changedSince(before, now)].sort()).toEqual(["accent", "quietSeconds"]);
    expect(changedSince(before, settings()).size).toBe(0);
  });

  it("is kept: neither a held key nor an ordinary one is overwritten by an older account value", () => {
    const start: Settings = { ...settings(), quietSeconds: 7, accent: "green" };
    const skip = new Set(["quietSeconds", "accent"]);
    const done = takeDelivery(
      start,
      { quietSeconds: "30" },
      [
        { key: "quietSeconds", value: "30" },
        { key: "accent", value: JSON.stringify("blue") },
        { key: "stallMinutes", value: "9" },
      ],
      skip,
    );
    expect(done.apply.map((change) => change.key)).toEqual(["stallMinutes"]);
    expect(done.held).toEqual({ quietSeconds: "30" });
  });
});

describe("takeDelivery", () => {
  it("forgets only the note for a key the account never had, and keeps the value here", () => {
    const start: Settings = { ...settings(), quietSeconds: 7 };
    const done = takeDelivery(start, { quietSeconds: "7" }, [
      { key: "quietSeconds", value: null, unknown: true },
    ]);
    expect(done.held).toEqual({});
    expect(done.apply).toEqual([]);
    expect(done.settings).toBeNull();
    // A deletion, by contrast, goes back to the default.
    const gone = takeDelivery(start, { quietSeconds: "7" }, [{ key: "quietSeconds", value: null }]);
    expect(gone.settings?.quietSeconds).toBe(settings().quietSeconds);
  });

  it("holds a value that was read differently, applying what it became", () => {
    const start = settings();
    const done = takeDelivery(start, {}, [
      { key: "accent", value: JSON.stringify("no-such") },
      { key: "quietSeconds", value: "9" },
      { key: "keepInTray", value: "true" },
      { key: "waitMinutes", value: "{not json" },
    ]);
    expect(done.held).toEqual({ accent: canonical(start.accent) });
    expect(done.settings?.quietSeconds).toBe(9);
  });

  it("holds the cut text of a partly understood value, and a number outside its limits", () => {
    const start = settings();
    const icon = { kind: "no-such-kind", src: "x" };
    const done = takeDelivery(start, {}, [
      { key: "programs", value: JSON.stringify({ order: ["a"], hidden: [], icons: { a: icon } }) },
      { key: "quietSeconds", value: "99999999" },
    ]);
    const next = done.settings ?? start;
    expect(Object.keys(done.held).sort()).toEqual(["programs", "quietSeconds"]);
    expect(done.held.programs).toBe(canonical(next.programs));
    expect(done.held.quietSeconds).toBe(canonical(next.quietSeconds));
  });

  it("applies nothing again while the value stays the same and stays misread", () => {
    const first = takeDelivery(settings(), {}, [
      { key: "accent", value: JSON.stringify("no-such") },
    ]);
    const again = takeDelivery(first.settings ?? settings(), first.held, [
      { key: "accent", value: JSON.stringify("no-such") },
    ]);
    expect(again.settings).toBeNull();
    expect(again.held).toEqual(first.held);
  });

  it("lets go of a key once the value is understood, deleted or no longer on the account", () => {
    const start: Settings = { ...settings(), quietSeconds: 7 };
    const held = { accent: canonical(settings().accent), quietSeconds: "7" };
    const done = takeDelivery(start, held, [
      { key: "accent", value: JSON.stringify("green") },
      { key: "quietSeconds", value: null },
    ]);
    expect(done.held).toEqual({});
    expect(done.settings?.accent).toBe("green");
    expect(done.settings?.quietSeconds).toBe(settings().quietSeconds);
  });
});

describe("applySyncChanges", () => {
  it("applies a value through the settings' own reader", () => {
    const next = applySyncChanges(settings(), [
      { key: "accent", value: JSON.stringify("green") },
      { key: "quietSeconds", value: "9" },
    ]);
    expect(next.accent).toBe("green");
    expect(next.quietSeconds).toBe(9);
  });

  it("returns a setting to its default when the account removed it", () => {
    const start: Settings = { ...settings(), accent: "green" };
    const next = applySyncChanges(start, [{ key: "accent", value: null }]);
    expect(next.accent).toBe(settings().accent);
  });

  it("ignores keys outside the list and values that are not JSON", () => {
    const start = settings();
    const next = applySyncChanges(start, [
      { key: "keepInTray", value: "true" },
      { key: "gateEnabled", value: "false" },
      { key: "language", value: JSON.stringify("de") },
      { key: "accent", value: "{not json" },
    ]);
    expect(next).toBe(start);
  });

  it("turns a value this version does not understand into the default", () => {
    const start: Settings = { ...settings(), accent: "green" };
    const next = applySyncChanges(start, [{ key: "accent", value: JSON.stringify("no-such") }]);
    expect(next.accent).toBe(settings().accent);
  });

  it("round-trips what settingsToSync wrote", () => {
    const source: Settings = { ...settings(), accent: "green", crewSide: "left", rowLines: 2 };
    const changes = settingsToSync(source);
    const next = applySyncChanges(settings(), changes);
    expect(settingsToSync(next)).toEqual(changes);
  });
});

describe("what the backend answers", () => {
  it("reads a view and refuses a malformed one", () => {
    expect(parseSyncView(VIEW)).toEqual(VIEW);
    expect(parseSyncView({ ...VIEW, lastSyncAt: null })?.lastSyncAt).toBeNull();
    expect(parseSyncView({ ...VIEW, enabled: "yes" })).toBeNull();
    expect(parseSyncView(null)).toBeNull();
    expect(parseSyncView([])).toBeNull();
  });

  it("reads what waits for a yes and drops malformed entries", () => {
    const view = parseSyncView({
      ...VIEW,
      pendingProfiles: [
        {
          name: "A",
          isNew: false,
          toml: null,
          keys: [{ key: "cwd", old: null, new: '"/x"' }, { key: 1 }, { key: "env", old: "{}" }],
        },
        { name: 1 },
        "x",
      ],
      refusedAgents: ["ok", 2],
    });
    expect(view?.pendingProfiles).toEqual([
      {
        name: "A",
        isNew: false,
        toml: null,
        keys: [
          { key: "cwd", old: null, new: '"/x"' },
          { key: "env", old: "{}", new: null },
        ],
      },
    ]);
    expect(view?.refusedAgents).toEqual(["ok"]);
    expect(parseSyncView({ ...VIEW, pendingProfiles: undefined })?.pendingProfiles).toEqual([]);
    expect(parsePendingResult({ view: VIEW, profilesChanged: true })?.profilesChanged).toBe(true);
    expect(parsePendingResult({ profilesChanged: true })).toBeNull();
  });

  it("waits as long as the server said, at most a day, and not for what will not pass", () => {
    const wait = (kind: SyncProblemKind, detail: string | null) => retryDelayMs({ kind, detail });
    expect(wait("rateLimited", "3600")).toBe(3_600_000);
    expect(wait("rateLimited", "999999999")).toBe(MAX_RETRY_MS);
    expect(wait("rateLimited", "0")).toBe(3_600_000);
    expect(wait("rateLimited", null)).toBe(3_600_000);
    expect(wait("network", null)).toBeGreaterThan(0);
    expect(wait("conflict", null)).toBeGreaterThan(0);
    expect(wait("wrongCode", null)).toBeNull();
    expect(wait("resetElsewhere", null)).toBeNull();
    expect(wait("sessionEnded", null)).toBeNull();
  });

  it("reads the enable answer with or without a code", () => {
    expect(parseEnableResult({ view: VIEW, code: "S123" })?.code).toBe("S123");
    expect(parseEnableResult({ view: VIEW, code: null })?.code).toBeNull();
    expect(parseEnableResult({ code: "S123" })).toBeNull();
  });

  it("reads a run answer and drops malformed changes", () => {
    const run = parseRunResult({
      status: "synced",
      settings: [{ key: "accent", value: '"green"' }, { key: "x", value: null }, { value: "1" }, 4],
      profilesChanged: true,
      agentsChanged: 2,
      view: VIEW,
    });
    expect(run?.settings).toEqual([
      { key: "accent", value: '"green"' },
      { key: "x", value: null },
    ]);
    expect(run?.profilesChanged).toBe(true);
    expect(run?.agentsChanged).toBe(2);
    expect(parseRunResult({ status: "other", settings: [], view: VIEW })).toBeNull();
    expect(parseRunResult({ status: "needsChoice", settings: [], view: VIEW })?.status).toBe(
      "needsChoice",
    );
  });

  it("names every problem kind with a text of its own", () => {
    const kinds = [
      "network",
      "wrongCode",
      "codeTypo",
      "cannotOpen",
      "tooLarge",
      "resetElsewhere",
      "conflict",
      "newerVersion",
    ] as const;
    const texts = new Set(kinds.map((kind) => syncProblemText({ kind, detail: null }, t)));
    expect(texts.size).toBe(kinds.length);
    expect(parseSyncProblem({ kind: "wrongCode", detail: null }).kind).toBe("wrongCode");
    expect(parseSyncProblem({ kind: "surprise" }).kind).toBe("unknown");
    expect(parseSyncProblem("boom").kind).toBe("unknown");
    expect(syncProblemText(parseSyncProblem(undefined), t)).toBe(t("sync.error.unknown"));
  });
});
