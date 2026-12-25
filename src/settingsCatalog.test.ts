/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { APPEARANCES } from "./appearance";
import { APPEARANCE_NAMES } from "./appearanceMenu";
import { createTranslator, LANGUAGES } from "./i18n";
import {
  ESSENTIAL_SETTINGS,
  isEssential,
  isSettingId,
  listedSections,
  plainText,
  searchSettings,
  type SettingId,
  SETTING_IDS,
  settingChain,
  settingEntry,
  SETTINGS_CATALOG,
  settingShown,
  SIMPLE_SECTIONS,
  trimmedInSimpleMode,
  wordMatch,
} from "./settingsCatalog";
import { SETTINGS_SECTIONS } from "./settingsSections";

const de = createTranslator("de");
const en = createTranslator("en");

/** The source of every component, to find the row that names each entry. */
function componentSources(): string {
  const dir = new URL("./", import.meta.url);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".tsx") && !name.endsWith(".test.tsx"))
    .map((name) => readFileSync(new URL(name, dir), "utf8"))
    .join("\n");
}

describe("the catalog", () => {
  it("gives every entry a row in the dialog", () => {
    const sources = componentSources();
    const missing = SETTING_IDS.filter(
      (id) =>
        !sources.includes(`setting="${id}"`) &&
        !sources.includes(`data-setting="${id}"`) &&
        !sources.includes(`setting: "${id}"`),
    );
    expect(missing).toEqual([]);
  });

  it("names each row once", () => {
    const sources = componentSources();
    for (const id of SETTING_IDS) {
      const count = sources.split(`setting="${id}"`).length - 1;
      expect(count, id).toBeLessThanOrEqual(1);
    }
  });

  it("points every parent at an entry of the same section", () => {
    for (const entry of SETTINGS_CATALOG) {
      if (entry.parent === undefined) continue;
      expect(isSettingId(entry.parent), entry.id).toBe(true);
      expect(settingEntry(entry.parent).section, entry.id).toBe(entry.section);
    }
  });

  it("follows a setting up to the one it sits under", () => {
    expect(settingChain("commandGuard")).toEqual(["commandGuard", "gate", "claims"]);
    expect(settingChain("language")).toEqual(["language"]);
  });

  it("has a name in every language for every entry", () => {
    for (const language of LANGUAGES) {
      const t = createTranslator(language);
      for (const entry of SETTINGS_CATALOG) {
        expect(plainText(t(entry.label)), `${language} ${entry.id}`).not.toBe("");
      }
    }
  });
});

describe("the essential settings", () => {
  it("are about a dozen, each once", () => {
    expect(ESSENTIAL_SETTINGS.length).toBeGreaterThanOrEqual(10);
    expect(ESSENTIAL_SETTINGS.length).toBeLessThanOrEqual(16);
    expect(new Set(ESSENTIAL_SETTINGS).size).toBe(ESSENTIAL_SETTINGS.length);
  });

  it("cover the everyday questions", () => {
    for (const id of ["language", "theme", "fontSize", "attentionEnabled", "autoUpdate"] as const) {
      expect(isEssential(id), id).toBe(true);
    }
    expect(isEssential("commandGuard")).toBe(false);
    expect(isEssential("profileFile")).toBe(false);
  });

  it("decide which sections simple mode trims and lists", () => {
    expect(SIMPLE_SECTIONS).toEqual([
      "general",
      "appearance",
      "attention",
      "programs",
      "providers",
      "dictation",
      "updates",
    ]);
    expect(trimmedInSimpleMode("appearance")).toBe(true);
    // The local model servers are essential: Providers shows, trimmed to them.
    expect(trimmedInSimpleMode("providers")).toBe(true);
    expect(trimmedInSimpleMode("security")).toBe(false);
  });
});

describe("listedSections", () => {
  it("lists every section with all settings shown", () => {
    expect(listedSections(true, "general")).toEqual(SETTINGS_SECTIONS);
  });

  it("lists the trimmed sections in simple mode, and the open one wherever it is", () => {
    expect(listedSections(false, "general")).toEqual(SIMPLE_SECTIONS);
    expect(listedSections(false, "security")).toEqual([
      "general",
      "security",
      "appearance",
      "attention",
      "programs",
      "providers",
      "dictation",
      "updates",
    ]);
  });

  it("keeps every section reachable, so no setting is lost", () => {
    const reachable = new Set(SETTINGS_SECTIONS.flatMap((open) => listedSections(false, open)));
    expect([...reachable].sort()).toEqual([...SETTINGS_SECTIONS].sort());
  });
});

describe("settingShown", () => {
  const none = new Set<never>();

  it("shows every row while all settings are shown", () => {
    expect(settingShown(false, none, false, undefined)).toBe(true);
    expect(settingShown(false, none, false, "profileFile")).toBe(true);
  });

  it("shows only essential rows in simple mode", () => {
    expect(settingShown(true, none, false, "theme")).toBe(true);
    expect(settingShown(true, none, false, "cursor")).toBe(false);
    expect(settingShown(true, none, false, undefined)).toBe(false);
  });

  it("shows what sits inside a row that shows", () => {
    expect(settingShown(true, none, true, undefined)).toBe(true);
    expect(settingShown(true, none, true, "chimeVolume")).toBe(true);
  });

  it("shows a row that was jumped to, and the rows it sits under", () => {
    const revealed = new Set(settingChain("chimeVolume"));
    expect(settingShown(true, revealed, false, "chimeVolume")).toBe(true);
    expect(settingShown(true, revealed, false, "chime")).toBe(true);
    expect(settingShown(true, revealed, false, "taskbarFlash")).toBe(false);
  });
});

describe("searchSettings", () => {
  it("never finds a setting this computer does not offer", () => {
    const found = (absent?: ReadonlySet<SettingId>) =>
      searchSettings("CPU limit", en, absent).some(
        (hit) => hit.kind === "setting" && hit.id === "cpuLimit",
      );
    expect(found()).toBe(true);
    expect(found(new Set<SettingId>(["cpuLimit"]))).toBe(false);
  });

  const ids = (query: string, t = de) =>
    searchSettings(query, t).flatMap((hit) => (hit.kind === "setting" ? [hit.id] : []));

  it("finds a setting by its name, best match first", () => {
    expect(ids("Schriftgröße")[0]).toBe("fontSize");
    expect(ids("font size", en)).toContain("fontSize");
    expect(ids("Sprache")).toContain("language");
  });

  it("finds a setting by a word of its help", () => {
    // "Desktop" is in the help of the desktop notification, not only in its name.
    const hits = searchSettings("Benachrichtigung", de);
    expect(hits.some((hit) => hit.kind === "setting" && hit.id === "notifyDesktop")).toBe(true);
  });

  it("finds a section by its name", () => {
    const hits = searchSettings("Diktieren", de);
    expect(hits.some((hit) => hit.kind === "section" && hit.section === "dictation")).toBe(true);
  });

  it("finds a setting by the names of its choices", () => {
    expect(ids("dark", en)).toContain("theme");
  });

  it("ranks a match in the name above one in the help", () => {
    const hits = searchSettings("Updates", de);
    const firstHelpOnly = hits.findIndex(
      (hit) => hit.kind === "setting" && hit.positions.length === 0,
    );
    const named = hits.map((hit) => hit.positions.length > 0);
    const lastNamed = named.lastIndexOf(true);
    if (firstHelpOnly >= 0) expect(lastNamed).toBeLessThan(firstHelpOnly);
  });

  it("highlights only letters of the name", () => {
    for (const hit of searchSettings("chim", en)) {
      expect(hit.positions.every((position) => position < hit.label.length)).toBe(true);
    }
  });

  it("finds the appearance by the name of every one of them", () => {
    for (const appearance of APPEARANCES) {
      expect(settingEntry("theme").keywords, appearance).toContain(APPEARANCE_NAMES[appearance]);
    }
  });

  it("finds settings that simple mode hides", () => {
    expect(ids("Cursor")).toContain("cursor");
    expect(isEssential("cursor")).toBe(false);
  });

  it("never matches scattered letters", () => {
    expect(ids("sound", en)).toContain("chime");
    expect(ids("sound", en)).not.toContain("showResources");
  });

  it("ranks the start of a name above a word inside it", () => {
    const hits = ids("font", en);
    expect(hits[0]).toBe("terminalFont");
  });

  it("shows no help that would read oddly without its placeholder", () => {
    const guard = searchSettings("dangerous", en).find(
      (hit) => hit.kind === "setting" && hit.id === "commandGuard",
    );
    expect(guard?.kind === "setting" ? guard.help : null).toBe("");
  });

  it("finds nothing for an empty query or a word that is nowhere", () => {
    expect(searchSettings("", de)).toEqual([]);
    expect(searchSettings("   ", de)).toEqual([]);
    expect(searchSettings("qqqxqqq", de)).toEqual([]);
  });

  it("shows names without placeholders or a trailing ellipsis", () => {
    for (const hit of searchSettings("update", en)) {
      expect(hit.label).not.toMatch(/[{}]|…$/);
    }
    expect(plainText("Check for updates …")).toBe("Check for updates");
    expect(plainText("Hold {shortcut} to talk")).toBe("Hold to talk");
  });
});

describe("wordMatch", () => {
  it("prefers the start of a word and marks the whole word", () => {
    expect(wordMatch(["size"], "Text size")).toEqual({ score: 2, positions: [5, 6, 7, 8] });
    expect(wordMatch(["text"], "Text size")?.score).toBe(3);
    expect(wordMatch(["ext"], "Text size")?.score).toBe(1);
  });

  it("needs every word", () => {
    expect(wordMatch(["text", "color"], "Text size")).toBeNull();
    expect(wordMatch(["größe"], "Schriftgröße")?.positions).toEqual([7, 8, 9, 10, 11]);
  });
});
