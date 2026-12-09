// Choosing an appearance by name: the names the pickers show, the quick menu of the sun in the
// sidebar and the app menu, and the entries a command palette offers. One list, so every place
// offers the same choices in the same order (appearance.ts).

import {
  APPEARANCE_SETTINGS,
  type Accent,
  type Appearance,
  type AppearanceSetting,
} from "./appearance";
import type { MessageKey, Translate } from "./i18n";

export const APPEARANCE_NAMES: Record<AppearanceSetting, MessageKey> = {
  system: "settings.themeSystem",
  light: "settings.themeLight",
  paper: "settings.themePaper",
  sage: "settings.themeSage",
  blossom: "settings.themeBlossom",
  fog: "settings.themeFog",
  twilight: "settings.themeTwilight",
  ocean: "settings.themeOcean",
  plum: "settings.themePlum",
  espresso: "settings.themeEspresso",
  dark: "settings.themeDark",
  midnight: "settings.themeMidnight",
  contrast: "settings.themeContrast",
};

export const ACCENT_NAMES: Record<Accent, MessageKey> = {
  blue: "settings.accentBlue",
  green: "settings.accentGreen",
  violet: "settings.accentViolet",
  orange: "settings.accentOrange",
  pink: "settings.accentPink",
};

/** One choice of the quick menus: "System" first, then every appearance in picker order. */
export interface AppearanceChoice {
  setting: AppearanceSetting;
  /** The name alone, e.g. "Paper". */
  name: string;
  /** Whether it is the stored choice. */
  current: boolean;
  /**
   * For "System": the appearance it shows right now, e.g. "Dark", so the menu says what System
   * means at this moment. Absent for the others.
   */
  detail?: string;
}

/**
 * The choices of the sidebar's quick menu and the app menu. `systemAppearance` is what "System"
 * would show right now (its pair resolved for the system mode, `systemAppearanceOf`), named as its
 * detail; with a fixed appearance stored that differs from the one on screen.
 */
export function appearanceChoices(
  t: Translate,
  current: AppearanceSetting,
  systemAppearance: Appearance,
): AppearanceChoice[] {
  return APPEARANCE_SETTINGS.map((setting) => ({
    setting,
    name: t(APPEARANCE_NAMES[setting]),
    current: setting === current,
    ...(setting === "system" ? { detail: t(APPEARANCE_NAMES[systemAppearance]) } : {}),
  }));
}

/** An entry of a command palette: "Theme: Paper" and the setting it stores. */
export interface AppearanceCommand {
  /** Stable across languages, e.g. `appearance:paper`. */
  id: `appearance:${AppearanceSetting}`;
  /** "Appearance: Paper" in the UI language. */
  label: string;
  setting: AppearanceSetting;
  current: boolean;
}

/**
 * For a command palette: one entry per choice, "System" first. Running one stores its `setting`
 * as `theme` (Settings), as the quick menu does; nothing else changes.
 */
export function appearanceCommands(t: Translate, current: AppearanceSetting): AppearanceCommand[] {
  return APPEARANCE_SETTINGS.map((setting) => ({
    id: `appearance:${setting}`,
    label: t("appearance.named", { name: t(APPEARANCE_NAMES[setting]) }),
    setting,
    current: setting === current,
  }));
}
