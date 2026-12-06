import { describe, expect, it } from "vitest";

import { APPEARANCE_SETTINGS, systemAppearanceOf } from "./appearance";
import { appearanceChoices, appearanceCommands } from "./appearanceMenu";
import { createTranslator, LANGUAGES } from "./i18n";

describe("appearance commands for a command palette", () => {
  it("offers System first, then every appearance, with stable ids", () => {
    const commands = appearanceCommands(createTranslator("en"), "fog");
    expect(commands.map((command) => command.setting)).toEqual([...APPEARANCE_SETTINGS]);
    expect(commands.map((command) => command.id)).toEqual(
      APPEARANCE_SETTINGS.map((setting) => `appearance:${setting}`),
    );
    expect(commands.filter((command) => command.current).map((c) => c.setting)).toEqual(["fog"]);
  });

  it("names each entry after the setting it stores", () => {
    const en = appearanceCommands(createTranslator("en"), "system");
    expect(en.find((command) => command.setting === "paper")?.label).toBe("Theme: Paper");
    const de = appearanceCommands(createTranslator("de"), "system");
    expect(de.find((command) => command.setting === "contrast")?.label).toBe(
      "Erscheinungsbild: Hoher Kontrast",
    );
  });

  it("has a distinct name for every choice in every language", () => {
    for (const language of LANGUAGES) {
      const labels = appearanceCommands(createTranslator(language), "system").map((c) => c.label);
      expect(new Set(labels).size, language).toBe(labels.length);
    }
  });
});

describe("appearance choices of the quick menus", () => {
  it("marks the stored choice and says what System shows", () => {
    const choices = appearanceChoices(createTranslator("en"), "system", "midnight");
    expect(choices[0]).toEqual({
      setting: "system",
      name: "System",
      current: true,
      detail: "Midnight",
    });
    expect(choices.slice(1).every((choice) => choice.detail === undefined)).toBe(true);
  });

  it("names what System would show while a fixed appearance is stored", () => {
    // Paper on screen, the system dark: System would show the pair's dark side.
    const prefs = { theme: "paper", lightAppearance: "light", darkAppearance: "dark" } as const;
    const choices = appearanceChoices(
      createTranslator("en"),
      prefs.theme,
      systemAppearanceOf(prefs, true),
    );
    expect(choices[0]?.detail).toBe("Dark");
    expect(choices[0]?.current).toBe(false);
    expect(choices.find((choice) => choice.current)?.setting).toBe("paper");
  });
});
