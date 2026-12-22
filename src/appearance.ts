// Appearances (ADR 0043): the app's full color sets beyond light and dark, the accent color, and
// how a setting becomes the colors on screen. Every appearance is marked light or dark (`mode`):
// the parts of the app that only know those two (styles.css `:root[data-theme="light"]`, the
// second brain's ink, the file viewer and the terminal schemes other than Hangar's) follow the
// mark. The surfaces and the accent come from here and are set on the root element, so they win
// over the mode's block in styles.css; "dark" and "light" repeat that block's values exactly
// (appearance.test.ts compares them).

import { contrastRatio, type Theme } from "./theme";

/** Picker order: the light ones from bright to medium, then the dark ones, high contrast last. */
export const APPEARANCES = [
  "light",
  "paper",
  "sage",
  "blossom",
  "fog",
  "twilight",
  "ocean",
  "plum",
  "espresso",
  "dark",
  "midnight",
  "contrast",
] as const;
export type Appearance = (typeof APPEARANCES)[number];

/** What the setting stores: a fixed appearance, or "system" for the pair below. */
export type AppearanceSetting = "system" | Appearance;
export const APPEARANCE_SETTINGS: readonly AppearanceSetting[] = ["system", ...APPEARANCES];

export const ACCENTS = ["blue", "green", "violet", "orange", "pink"] as const;
export type Accent = (typeof ACCENTS)[number];
export const DEFAULT_ACCENT: Accent = "blue";

/** The appearance "System" shows while the operating system is light, and while it is dark. */
export interface SystemPair {
  light: Appearance;
  dark: Appearance;
}

export const DEFAULT_SYSTEM_PAIR: SystemPair = { light: "light", dark: "dark" };

/** The surfaces and inks every appearance defines in full (`--bg` and so on in styles.css). */
export interface Surfaces {
  bg: string;
  panel: string;
  panelRaised: string;
  hover: string;
  border: string;
  text: string;
  muted: string;
}

/** Buttons, focus, selection and links. */
export interface AccentColors {
  accent: string;
  primary: string;
  primaryHover: string;
  onPrimary: string;
}

/**
 * WCAG level the appearance keeps: AA (text 4.5 : 1, controls and focus 3 : 1) or AAA for high
 * contrast (text 7 : 1, and controls held to 4.5 : 1 as well).
 */
export type ContrastLevel = "AA" | "AAA";

interface AppearanceDefinition {
  mode: Theme;
  level: ContrastLevel;
  surfaces: Surfaces;
  accents: Record<Accent, AccentColors>;
  /**
   * Further tokens of styles.css that differ from the mode's block, by their CSS name. Light and
   * dark keep that block as it is.
   */
  tokens: Readonly<Record<string, string>>;
}

/** Light modes: the button is the accent itself, with white text. */
function onAccent(accent: string, primaryHover: string): AccentColors {
  return { accent, primary: accent, primaryHover, onPrimary: "#ffffff" };
}

const LIGHT_ACCENTS: Record<Accent, AccentColors> = {
  blue: onAccent("#0757ba", "#064aa0"),
  green: onAccent("#14692d", "#105925"),
  violet: onAccent("#6a3fc0", "#5c36a8"),
  orange: onAccent("#9a3d00", "#853500"),
  pink: onAccent("#a32b74", "#8d2564"),
};

/** One step deeper, for the light modes with tinted surfaces. */
const DEEP_ACCENTS: Record<Accent, AccentColors> = {
  blue: onAccent("#0757b6", "#064a9c"),
  green: onAccent("#146629", "#105622"),
  violet: onAccent("#673dba", "#5934a2"),
  orange: onAccent("#963b00", "#813300"),
  pink: onAccent("#9e2a70", "#882460"),
};

/** Dark modes: a light accent for text and rings, a deeper button behind white text. */
const DARK_ACCENTS: Record<Accent, AccentColors> = {
  blue: { accent: "#5aa9ff", primary: "#2f6fb3", primaryHover: "#3676b9", onPrimary: "#ffffff" },
  green: { accent: "#4ac26b", primary: "#22783a", primaryHover: "#277f40", onPrimary: "#ffffff" },
  violet: {
    accent: "#b591ff",
    primary: "#7048c8",
    primaryHover: "#7b57cc",
    onPrimary: "#ffffff",
  },
  orange: {
    accent: "#f39a54",
    primary: "#a8541a",
    primaryHover: "#ad5b22",
    onPrimary: "#ffffff",
  },
  pink: { accent: "#f584bf", primary: "#a8336f", primaryHover: "#af437b", onPrimary: "#ffffff" },
};

const DEFINITIONS: Record<Appearance, AppearanceDefinition> = {
  // Light gray instead of white: the window, the sidebar and dialogs a few steps apart, softer
  // lines. The same values as `:root[data-theme="light"]` in styles.css.
  light: {
    mode: "light",
    level: "AA",
    surfaces: {
      bg: "#e8ebef",
      panel: "#dde1e6",
      panelRaised: "#f0f2f4",
      hover: "#d0d5dc",
      border: "#c2c9d1",
      text: "#1f2328",
      muted: "#4f5964",
    },
    accents: LIGHT_ACCENTS,
    tokens: {},
  },
  // Warm off-white, a little sandy, with warm inks.
  paper: {
    mode: "light",
    level: "AA",
    surfaces: {
      bg: "#f2ece1",
      panel: "#e8e0d1",
      panelRaised: "#f7f3eb",
      hover: "#dcd2c0",
      border: "#d0c4ae",
      text: "#2c2721",
      muted: "#5b5143",
    },
    accents: DEEP_ACCENTS,
    tokens: {
      "--ok": "#1f6a2c",
      "--warn": "#7a4b00",
      "--error": "#a8201f",
      "--danger": "#b3261e",
      "--danger-hover": "#9c211a",
      "--subagent-count-bg": "#b3261e",
      "--worktree": "#1f6a3f",
      "--avatar-bg": "#ddd2bf",
      "--avatar-fg": "#3a3127",
      "--md-heading": "#231d16",
      "--md-code": "#7a3fa8",
      "--md-code-bg": "#e9e1d2",
      "--brand-mark": "#9a6c1c",
      "--error-bg": "#f6dfd6",
      "--error-fg": "#7a1410",
      "--diff-add-fg": "#1d5c27",
      "--diff-del-fg": "#9a1b1f",
      "--diff-hunk": "#5b3592",
      "--link-0": "#7444c4",
      "--link-1": "#0c6f67",
      "--link-2": "#a83079",
      "--link-3": "#9c3f00",
      "--link-4": "#47700c",
      "--link-5": "#0a627c",
      "--shadow": "rgb(60 44 20 / 18%)",
      "--overlay": "rgb(44 39 33 / 58%)",
      "--scrim": "rgb(44 39 33 / 26%)",
      "--row-hover-shade": "color-mix(in srgb, #3a2a10 7%, transparent)",
    },
  },
  // Soft gray-green, like dried sage leaves: easy on the eyes over a long day.
  sage: {
    mode: "light",
    level: "AA",
    surfaces: {
      bg: "#e6ece4",
      panel: "#d9e1d7",
      panelRaised: "#f0f4ee",
      hover: "#cbd6c9",
      border: "#b9c6b7",
      text: "#1e2620",
      muted: "#47534a",
    },
    accents: DEEP_ACCENTS,
    tokens: {
      "--ok": "#1a6330",
      "--warn": "#714700",
      "--error": "#a41d22",
      "--danger": "#b3261e",
      "--danger-hover": "#9c211a",
      "--subagent-count-bg": "#b3261e",
      "--worktree": "#1a6240",
      "--avatar-bg": "#c7d3c5",
      "--avatar-fg": "#2c3a2f",
      "--md-heading": "#16211a",
      "--md-code": "#6a38a6",
      "--md-code-bg": "#dbe4d9",
      "--error-bg": "#f6dcd9",
      "--error-fg": "#7a1410",
      "--diff-add-fg": "#185a29",
      "--diff-del-fg": "#961a20",
      "--link-0": "#7040c2",
      "--link-1": "#0b6b63",
      "--link-2": "#a32d76",
      "--link-3": "#983c00",
      "--link-4": "#436b0b",
      "--link-5": "#095e77",
      "--shadow": "rgb(30 44 34 / 18%)",
      "--overlay": "rgb(30 44 34 / 58%)",
      "--scrim": "rgb(30 44 34 / 26%)",
      "--row-hover-shade": "color-mix(in srgb, #14301c 7%, transparent)",
    },
  },
  // Pale dusty rose with warm plum inks.
  blossom: {
    mode: "light",
    level: "AA",
    surfaces: {
      bg: "#f3e8ea",
      panel: "#e9dadd",
      panelRaised: "#f9f2f3",
      hover: "#dfccd0",
      border: "#d0b8be",
      text: "#2b2024",
      muted: "#5b484f",
    },
    accents: DEEP_ACCENTS,
    tokens: {
      "--ok": "#1a6330",
      "--warn": "#714700",
      "--error": "#a41d22",
      "--danger": "#b3261e",
      "--danger-hover": "#9c211a",
      "--subagent-count-bg": "#b3261e",
      "--worktree": "#1a6240",
      "--avatar-bg": "#dcc6cb",
      "--avatar-fg": "#42303a",
      "--md-heading": "#26181e",
      "--md-code": "#6a38a6",
      "--md-code-bg": "#eadde0",
      "--error-bg": "#f6dcd9",
      "--error-fg": "#7a1410",
      "--diff-add-fg": "#185a29",
      "--diff-del-fg": "#961a20",
      "--link-0": "#7040c2",
      "--link-1": "#0b6b63",
      "--link-2": "#a32d76",
      "--link-3": "#983c00",
      "--link-4": "#436b0b",
      "--link-5": "#095e77",
      "--shadow": "rgb(58 30 40 / 18%)",
      "--overlay": "rgb(58 30 40 / 58%)",
      "--scrim": "rgb(58 30 40 / 26%)",
      "--row-hover-shade": "color-mix(in srgb, #3a1020 7%, transparent)",
    },
  },
  // Medium gray, neither light nor dark: deep inks, so text still reads at 4.5 : 1 and more.
  fog: {
    mode: "light",
    level: "AA",
    surfaces: {
      bg: "#bfc3c9",
      panel: "#b3b8bf",
      panelRaised: "#c9ccd1",
      hover: "#a6acb4",
      border: "#959ba4",
      text: "#111418",
      muted: "#2e343b",
    },
    accents: {
      blue: onAccent("#0b3d82", "#093471"),
      green: onAccent("#0d4a1f", "#0a3f1a"),
      violet: onAccent("#4a2a8a", "#3f2476"),
      orange: onAccent("#6b2a00", "#5c2400"),
      pink: onAccent("#721e52", "#621a47"),
    },
    tokens: {
      "--ok": "#0f4d22",
      "--warn": "#5a3a00",
      "--error": "#7f0f17",
      "--danger": "#8f1520",
      "--danger-hover": "#7b121b",
      "--subagent-count-bg": "#8f1520",
      "--worktree": "#0e4a2c",
      "--on-warn": "#ffffff",
      "--avatar-bg": "#9aa1aa",
      "--avatar-fg": "#111418",
      "--md-heading": "#0b0d10",
      "--md-code": "#4a2a8a",
      "--md-code-bg": "#b0b5bc",
      "--brand-mark": "#5e4310",
      "--error-bg": "#d7b4b4",
      "--error-fg": "#4f070d",
      "--chip-failed-fg": "#5c0b11",
      "--diff-add-bg": "rgb(15 77 34 / 16%)",
      "--diff-add-fg": "#0b3f1b",
      "--diff-del-bg": "rgb(127 15 23 / 14%)",
      "--diff-del-fg": "#68101a",
      "--diff-hunk": "#3b1f73",
      "--link-0": "#4f2a99",
      "--link-1": "#064f49",
      "--link-2": "#7a1e57",
      "--link-3": "#6b2c00",
      "--link-4": "#2f4d06",
      "--link-5": "#064557",
      "--group-own": "#6b2c00",
      "--group-openrouter": "#4f2a99",
      "--group-ollama": "#064557",
      "--group-lmstudio": "#7a1e57",
      "--group-llamaapp": "#4a3600",
      "--group-strata": "#26328a",
      "--group-unsloth": "#2f4d06",
      "--group-magnitude": "#064f49",
      "--shadow": "rgb(17 20 24 / 26%)",
      "--overlay": "rgb(17 20 24 / 55%)",
      "--scrim": "rgb(17 20 24 / 24%)",
      "--row-hover-shade": "color-mix(in srgb, #000 8%, transparent)",
    },
  },
  // Muted blue-gray: softer than dark, the surfaces closer together.
  twilight: {
    mode: "dark",
    level: "AA",
    surfaces: {
      bg: "#222a35",
      panel: "#29313d",
      panelRaised: "#313a47",
      hover: "#38424f",
      border: "#434e5c",
      text: "#dfe5ec",
      muted: "#a4afbc",
    },
    accents: {
      blue: {
        accent: "#7cbcff",
        primary: "#2f6fb3",
        primaryHover: "#3676b9",
        onPrimary: "#ffffff",
      },
      green: {
        accent: "#6dd38a",
        primary: "#22783a",
        primaryHover: "#277f40",
        onPrimary: "#ffffff",
      },
      violet: {
        accent: "#c6a9ff",
        primary: "#7048c8",
        primaryHover: "#7b57cc",
        onPrimary: "#ffffff",
      },
      orange: {
        accent: "#f7ae74",
        primary: "#a8541a",
        primaryHover: "#ad5b22",
        onPrimary: "#ffffff",
      },
      pink: {
        accent: "#f8a0cf",
        primary: "#a8336f",
        primaryHover: "#af437b",
        onPrimary: "#ffffff",
      },
    },
    tokens: {
      "--ok": "#6fc172",
      "--warn": "#dba640",
      "--error": "#ff8a80",
      // On this lighter panel a red behind white digits cannot reach 3 : 1 against the panel as
      // well, so the dot is a lighter red with dark digits.
      "--subagent-count-bg": "#f0645b",
      "--subagent-count-fg": "#14181e",
      "--worktree": "#55b384",
      "--avatar-bg": "#404b5a",
      "--avatar-fg": "#dbe3ec",
      "--md-code-bg": "#2c3541",
      "--diff-add-fg": "#9be39a",
      "--diff-del-fg": "#ffb0a8",
      "--diff-hunk": "#b8c3ff",
      "--link-0": "#c09cf5",
      "--link-1": "#45cbbf",
      "--link-2": "#ef8ac6",
      "--link-3": "#ee9a5a",
      "--link-4": "#a2d059",
      "--link-5": "#6ec4ec",
      "--group-own": "#ee9a5a",
      "--group-openrouter": "#c09cf5",
      "--group-ollama": "#6ec4ec",
      "--group-lmstudio": "#ef8ac6",
      "--group-llamaapp": "#e0c050",
      "--group-strata": "#9dacff",
      "--group-unsloth": "#a2d059",
      "--group-magnitude": "#45cbbf",
      "--shadow": "rgb(5 8 12 / 40%)",
      "--overlay": "rgb(10 14 20 / 58%)",
      "--scrim": "rgb(10 14 20 / 34%)",
      "--row-hover-shade": "color-mix(in srgb, #000 12%, transparent)",
    },
  },
  // Deep sea: petrol surfaces and a cool, clear ink.
  ocean: {
    mode: "dark",
    level: "AA",
    surfaces: {
      bg: "#0a1a21",
      panel: "#10242d",
      panelRaised: "#172e38",
      hover: "#1f3843",
      border: "#2a4753",
      text: "#d5e6ea",
      muted: "#93adb5",
    },
    accents: DARK_ACCENTS,
    tokens: {
      "--ok": "#6fc172",
      "--warn": "#dba640",
      "--error": "#ff8a80",
      "--subagent-count-bg": "#f0645b",
      "--subagent-count-fg": "#14181e",
      "--worktree": "#55b384",
      "--avatar-bg": "#26414d",
      "--avatar-fg": "#cfe2e8",
      "--md-heading": "#e4f1f4",
      "--md-code-bg": "#142a33",
      "--diff-add-fg": "#9be39a",
      "--diff-del-fg": "#ffb0a8",
      "--diff-hunk": "#b8c3ff",
      "--link-0": "#c09cf5",
      "--link-1": "#45cbbf",
      "--link-2": "#ef8ac6",
      "--link-3": "#ee9a5a",
      "--link-4": "#a2d059",
      "--link-5": "#6ec4ec",
      "--shadow": "rgb(2 10 14 / 45%)",
      "--overlay": "rgb(2 10 14 / 62%)",
      "--scrim": "rgb(2 10 14 / 38%)",
    },
  },
  // Deep violet, calm and a little warm.
  plum: {
    mode: "dark",
    level: "AA",
    surfaces: {
      bg: "#1a1320",
      panel: "#221a2a",
      panelRaised: "#2b2135",
      hover: "#362a42",
      border: "#453752",
      text: "#e6dcec",
      muted: "#ad9fb8",
    },
    accents: DARK_ACCENTS,
    tokens: {
      "--ok": "#6fc172",
      "--warn": "#dba640",
      "--error": "#ff8a80",
      "--subagent-count-bg": "#f0645b",
      "--subagent-count-fg": "#14181e",
      "--worktree": "#55b384",
      "--avatar-bg": "#3d304a",
      "--avatar-fg": "#e0d4e8",
      "--md-heading": "#f2eaf6",
      "--md-code-bg": "#271e30",
      "--diff-add-fg": "#9be39a",
      "--diff-del-fg": "#ffb0a8",
      "--diff-hunk": "#b8c3ff",
      "--link-0": "#c09cf5",
      "--link-1": "#45cbbf",
      "--link-2": "#ef8ac6",
      "--link-3": "#ee9a5a",
      "--link-4": "#a2d059",
      "--link-5": "#6ec4ec",
      "--shadow": "rgb(9 5 13 / 45%)",
      "--overlay": "rgb(9 5 13 / 62%)",
      "--scrim": "rgb(9 5 13 / 38%)",
    },
  },
  // Warm dark brown with a cream ink.
  espresso: {
    mode: "dark",
    level: "AA",
    surfaces: {
      bg: "#1b1512",
      panel: "#241c18",
      panelRaised: "#2d2420",
      hover: "#392e28",
      border: "#4a3c34",
      text: "#ebe1d7",
      muted: "#b5a496",
    },
    accents: DARK_ACCENTS,
    tokens: {
      "--ok": "#6fc172",
      "--warn": "#dba640",
      "--error": "#ff8a80",
      "--subagent-count-bg": "#f0645b",
      "--subagent-count-fg": "#14181e",
      "--worktree": "#55b384",
      "--avatar-bg": "#40342d",
      "--avatar-fg": "#e6dacd",
      "--md-heading": "#f6ede3",
      "--md-code-bg": "#29211c",
      "--diff-add-fg": "#9be39a",
      "--diff-del-fg": "#ffb0a8",
      "--diff-hunk": "#b8c3ff",
      "--link-0": "#c09cf5",
      "--link-1": "#45cbbf",
      "--link-2": "#ef8ac6",
      "--link-3": "#ee9a5a",
      "--link-4": "#a2d059",
      "--link-5": "#6ec4ec",
      "--shadow": "rgb(12 8 5 / 45%)",
      "--overlay": "rgb(12 8 5 / 62%)",
      "--scrim": "rgb(12 8 5 / 38%)",
    },
  },
  // As before 0.21.0. The same values as `:root` in styles.css.
  dark: {
    mode: "dark",
    level: "AA",
    surfaces: {
      bg: "#0e1116",
      panel: "#151a21",
      panelRaised: "#1c222b",
      hover: "#222a35",
      border: "#262e39",
      text: "#d6dde6",
      muted: "#8592a3",
    },
    accents: DARK_ACCENTS,
    tokens: {},
  },
  // Almost black and very calm: the window is off on OLED screens, the text a little dimmer.
  midnight: {
    mode: "dark",
    level: "AA",
    surfaces: {
      bg: "#030405",
      panel: "#08090b",
      panelRaised: "#0e1013",
      hover: "#15181c",
      border: "#1b1f24",
      text: "#c4ccd5",
      muted: "#7f8995",
    },
    accents: DARK_ACCENTS,
    tokens: {
      "--avatar-bg": "#1c2027",
      "--avatar-fg": "#b8c2cd",
      "--md-heading": "#dbe2ea",
      "--md-code-bg": "#101317",
      "--shadow": "rgb(0 0 0 / 60%)",
      "--overlay": "rgb(0 0 0 / 70%)",
      "--scrim": "rgb(0 0 0 / 45%)",
      "--row-hover-shade": "color-mix(in srgb, #fff 4%, transparent)",
    },
  },
  // Dark on purpose: agent CLIs draw for dark terminals, and most operating systems' contrast
  // themes are dark. Black, white text, light edges and strong colors.
  contrast: {
    mode: "dark",
    level: "AAA",
    surfaces: {
      bg: "#000000",
      panel: "#000000",
      panelRaised: "#0a0a0a",
      hover: "#262626",
      border: "#9a9a9a",
      text: "#ffffff",
      muted: "#d4d4d4",
    },
    accents: {
      blue: {
        accent: "#8cc8ff",
        primary: "#8cc8ff",
        primaryHover: "#a3d3ff",
        onPrimary: "#000000",
      },
      green: {
        accent: "#7ee2a0",
        primary: "#7ee2a0",
        primaryHover: "#98e8b3",
        onPrimary: "#000000",
      },
      violet: {
        accent: "#cdb6ff",
        primary: "#cdb6ff",
        primaryHover: "#d7c5ff",
        onPrimary: "#000000",
      },
      orange: {
        accent: "#ffb878",
        primary: "#ffb878",
        primaryHover: "#ffc693",
        onPrimary: "#000000",
      },
      pink: {
        accent: "#ffa8d6",
        primary: "#ffa8d6",
        primaryHover: "#ffb9de",
        onPrimary: "#000000",
      },
    },
    tokens: {
      "--ok": "#5ee27a",
      "--warn": "#ffd23f",
      "--error": "#ff8a8a",
      "--danger": "#ff8a8a",
      "--danger-hover": "#ffa3a3",
      "--on-warn": "#000000",
      "--subagent-count-bg": "#ff8a8a",
      "--subagent-count-fg": "#000000",
      "--worktree": "#5ee2a6",
      "--avatar-bg": "#333333",
      "--avatar-fg": "#ffffff",
      "--md-heading": "#ffffff",
      "--md-code": "#e6c6ff",
      "--md-code-bg": "#141414",
      "--brand-mark": "#ffe7b8",
      "--error-bg": "#4a0000",
      "--error-fg": "#ffffff",
      "--chip-failed-fg": "#ff8a8a",
      "--diff-add-bg": "rgb(94 226 122 / 18%)",
      "--diff-add-fg": "#8ef5a4",
      "--diff-del-bg": "rgb(255 138 138 / 18%)",
      "--diff-del-fg": "#ffb3b3",
      "--diff-hunk": "#c9d0ff",
      "--link-0": "#cdb6ff",
      "--link-1": "#5fe6d8",
      "--link-2": "#ff9ed6",
      "--link-3": "#ffb36b",
      "--link-4": "#b8ec6a",
      "--link-5": "#7fd8ff",
      "--group-own": "#ffb36b",
      "--group-openrouter": "#cdb6ff",
      "--group-ollama": "#7fd8ff",
      "--group-lmstudio": "#ff9ed6",
      "--group-llamaapp": "#ffd95a",
      "--group-strata": "#b3beff",
      "--group-unsloth": "#b8ec6a",
      "--group-magnitude": "#5fe6d8",
      "--shadow": "rgb(255 255 255 / 0%)",
      "--overlay": "rgb(0 0 0 / 80%)",
      "--scrim": "rgb(0 0 0 / 55%)",
      "--row-hover-shade": "color-mix(in srgb, #fff 14%, transparent)",
    },
  },
};

export function isAppearance(value: unknown): value is Appearance {
  return APPEARANCES.some((appearance) => appearance === value);
}

export function isAccent(value: unknown): value is Accent {
  return ACCENTS.some((accent) => accent === value);
}

/**
 * A stored appearance setting. `light`, `dark` and `system` are the values before 0.21.0 and
 * keep their meaning; anything unknown follows the system.
 */
export function parseAppearanceSetting(value: unknown): AppearanceSetting {
  return value === "system" || isAppearance(value) ? value : "system";
}

/** One side of the system pair: an appearance of that mode, else the default of that side. */
export function parsePairAppearance(value: unknown, mode: Theme): Appearance {
  return isAppearance(value) && appearanceMode(value) === mode ? value : DEFAULT_SYSTEM_PAIR[mode];
}

export function parseAccent(value: unknown): Accent {
  return isAccent(value) ? value : DEFAULT_ACCENT;
}

export function appearanceMode(appearance: Appearance): Theme {
  return DEFINITIONS[appearance].mode;
}

export function contrastLevel(appearance: Appearance): ContrastLevel {
  return DEFINITIONS[appearance].level;
}

/** The appearances of one mode, in picker order (the choices for one side of the pair). */
export function appearancesOfMode(mode: Theme): Appearance[] {
  return APPEARANCES.filter((appearance) => appearanceMode(appearance) === mode);
}

/** "System" shows the pair's side for the system mode; a fixed choice ignores the system. */
export function resolveAppearance(
  setting: AppearanceSetting,
  pair: SystemPair,
  systemDark: boolean,
): Appearance {
  if (setting !== "system") return setting;
  return systemDark ? pair.dark : pair.light;
}

/** The settings an appearance is resolved from, as `Settings` names them. */
export interface AppearancePrefs {
  theme: AppearanceSetting;
  lightAppearance: Appearance;
  darkAppearance: Appearance;
}

export function appearanceOf(prefs: AppearancePrefs, systemDark: boolean): Appearance {
  return resolveAppearance(
    prefs.theme,
    { light: prefs.lightAppearance, dark: prefs.darkAppearance },
    systemDark,
  );
}

/** What "System" shows for these settings right now, whatever is stored as `theme`. */
export function systemAppearanceOf(prefs: AppearancePrefs, systemDark: boolean): Appearance {
  return appearanceOf({ ...prefs, theme: "system" }, systemDark);
}

export function surfaces(appearance: Appearance): Surfaces {
  return DEFINITIONS[appearance].surfaces;
}

export function accentColors(appearance: Appearance, accent: Accent): AccentColors {
  return DEFINITIONS[appearance].accents[accent];
}

/**
 * How strongly xterm raises text colors a program sets itself: in light appearances to 4.5 : 1
 * (agent CLIs pick colors for dark terminals), in high contrast to 7 : 1, else not at all.
 */
export function minimumContrast(appearance: Appearance): number {
  if (contrastLevel(appearance) === "AAA") return 7;
  return appearanceMode(appearance) === "light" ? 4.5 : 1;
}

/** Every token any appearance sets, so a switch can clear what the previous one set. */
const SET_TOKENS: readonly string[] = [
  ...new Set(
    APPEARANCES.flatMap((appearance) => Object.keys(appearanceTokens(appearance, DEFAULT_ACCENT))),
  ),
];

/** The CSS custom properties of an appearance with an accent, as set on the root element. */
export function appearanceTokens(appearance: Appearance, accent: Accent): Record<string, string> {
  const definition = DEFINITIONS[appearance];
  const s = definition.surfaces;
  const a = definition.accents[accent];
  const selection = definition.mode === "light" ? 20 : 28;
  return {
    "--bg": s.bg,
    "--panel": s.panel,
    "--panel-raised": s.panelRaised,
    "--hover": s.hover,
    "--border": s.border,
    "--text": s.text,
    "--muted": s.muted,
    "--accent": a.accent,
    "--primary": a.primary,
    "--primary-hover": a.primaryHover,
    "--on-primary": a.onPrimary,
    "--md-selection": `color-mix(in srgb, ${a.accent} ${String(selection)}%, transparent)`,
    ...definition.tokens,
  };
}

/**
 * Puts an appearance on the document: the mode for styles.css and for `color-scheme`
 * (scrollbars, form controls), the appearance's name for its scoped rules (the notes panel), and
 * the tokens. The accent needs no attribute: it lives in the tokens alone.
 */
export function applyAppearance(appearance: Appearance, accent: Accent): void {
  const root = document.documentElement;
  const mode = appearanceMode(appearance);
  root.dataset.theme = mode;
  root.dataset.appearance = appearance;
  root.style.colorScheme = mode;
  const tokens = appearanceTokens(appearance, accent);
  for (const name of SET_TOKENS) {
    if (!(name in tokens)) root.style.removeProperty(name);
  }
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
}

/** One pair of colors that has to stay apart, and how far. */
export interface ContrastPair {
  /** E.g. `--muted on --hover`. */
  name: string;
  foreground: string;
  background: string;
  minimum: number;
}

/** A pair below its minimum, with the ratio it reaches. */
export interface ContrastProblem extends ContrastPair {
  ratio: number;
}

/** One color per source in the model menu (modelGroups.ts). */
export const MODEL_GROUP_TOKENS = [
  "--group-own",
  "--group-openrouter",
  "--group-ollama",
  "--group-lmstudio",
  "--group-llamaapp",
  "--group-strata",
  "--group-unsloth",
  "--group-magnitude",
] as const;

const TEXT_SURFACES = ["--bg", "--panel", "--panel-raised"] as const;
const ALL_SURFACES = [...TEXT_SURFACES, "--hover"] as const;

/**
 * The pairs an appearance has to keep, for a complete set of tokens (`#rrggbb` values): text,
 * muted text, links and the state colors as text on every surface (AA 4.5 : 1, AAA 7 : 1), on a
 * hovered row at least as controls (3 : 1, AAA 4.5 : 1); button text on both button states, also
 * of danger buttons; inline code on its background;
 * focus rings, link group colors and the sub-agent count as controls. High contrast also needs
 * its edges at control strength.
 */
export function contrastPairs(
  tokens: Readonly<Record<string, string>>,
  level: ContrastLevel,
): ContrastPair[] {
  const text = level === "AAA" ? 7 : 4.5;
  const control = level === "AAA" ? 4.5 : 3;
  const pair = (foreground: string, background: string, minimum: number): ContrastPair => ({
    name: `${foreground} on ${background}`,
    foreground: tokens[foreground] ?? "",
    background: tokens[background] ?? "",
    minimum,
  });
  const pairs: ContrastPair[] = [];
  for (const ink of ["--text", "--muted"]) {
    for (const surface of ALL_SURFACES) pairs.push(pair(ink, surface, text));
  }
  for (const ink of ["--accent", "--ok", "--warn", "--error"]) {
    for (const surface of TEXT_SURFACES) pairs.push(pair(ink, surface, text));
    pairs.push(pair(ink, "--hover", control));
  }
  for (const button of ["--primary", "--primary-hover"]) {
    pairs.push(pair("--on-primary", button, text));
  }
  pairs.push(pair("--subagent-count-fg", "--subagent-count-bg", text));
  pairs.push(pair("--subagent-count-bg", "--panel", control));
  pairs.push(pair("--worktree", "--panel", control));
  for (const link of ["--link-0", "--link-1", "--link-2", "--link-3", "--link-4", "--link-5"]) {
    pairs.push(pair(link, "--panel", control));
  }
  // The group names of the model menu, on the menu.
  for (const group of MODEL_GROUP_TOKENS) pairs.push(pair(group, "--panel-raised", text));
  for (const diff of ["--diff-add-fg", "--diff-del-fg"]) pairs.push(pair(diff, "--bg", text));
  pairs.push(pair("--error-fg", "--error-bg", text));
  // Inline code in Markdown, and the text of a danger button.
  pairs.push(pair("--md-code", "--md-code-bg", text));
  for (const button of ["--danger", "--danger-hover"]) {
    pairs.push(pair("--on-primary", button, text));
  }
  if (level === "AAA") pairs.push(pair("--border", "--panel", control));
  return pairs;
}

/** The pairs below their minimum; a value that is not `#rrggbb` counts as a problem too. */
export function contrastProblems(
  tokens: Readonly<Record<string, string>>,
  level: ContrastLevel,
): ContrastProblem[] {
  const hex = /^#[0-9a-f]{6}$/i;
  return contrastPairs(tokens, level).flatMap((pair) => {
    if (!hex.test(pair.foreground) || !hex.test(pair.background)) return [{ ...pair, ratio: 0 }];
    const ratio = contrastRatio(pair.foreground, pair.background);
    return ratio >= pair.minimum ? [] : [{ ...pair, ratio }];
  });
}
