// Light and dark, the two modes every appearance belongs to (appearance.ts), Hangar's terminal
// colors for them, contrast and the system mode. The colors of the rest of the UI live as tokens
// in styles.css (`:root` dark, `:root[data-theme="light"]` light) and in appearance.ts.

import type { ITheme } from "@xterm/xterm";

export type Theme = "light" | "dark";

/**
 * The appearance setting as usage reports name it (telemetry.rs `THEMES`): the values before
 * 0.21.0. A newer appearance is reported by its mode (usageStats.ts).
 */
export const REPORTED_THEMES = ["system", "light", "dark"] as const;

export const TERMINAL_THEMES: Record<Theme, Required<Pick<ITheme, TerminalColor>>> = {
  dark: {
    background: "#0e1116",
    foreground: "#d6dde6",
    cursor: "#5aa9ff",
    cursorAccent: "#0e1116",
    selectionBackground: "#2b4a6f",
    black: "#1b212a",
    red: "#f47067",
    green: "#57ab5a",
    yellow: "#c69026",
    blue: "#539bf5",
    magenta: "#b083f0",
    cyan: "#39c5cf",
    white: "#adbac7",
    brightBlack: "#636e7b",
    brightRed: "#ff938a",
    brightGreen: "#6bc46d",
    brightYellow: "#daaa3f",
    brightBlue: "#6cb6ff",
    brightMagenta: "#dcbdfb",
    brightCyan: "#56d4dd",
    brightWhite: "#f0f6fc",
  },
  // Readable on the light gray window (#e8ebef): every text color reaches 4.5 : 1 there.
  light: {
    background: "#e8ebef",
    foreground: "#1f2328",
    cursor: "#0757ba",
    cursorAccent: "#e8ebef",
    selectionBackground: "#b3cdee",
    black: "#24292f",
    red: "#c0202b",
    green: "#116329",
    yellow: "#7d4e00",
    blue: "#0757ba",
    magenta: "#7148ca",
    cyan: "#176d73",
    white: "#59636e",
    brightBlack: "#57606a",
    brightRed: "#a40e26",
    brightGreen: "#16722f",
    brightYellow: "#633c01",
    brightBlue: "#0550ae",
    brightMagenta: "#6639ba",
    brightCyan: "#136061",
    brightWhite: "#5c646d",
  },
};

type TerminalColor =
  "background" | "foreground" | "cursor" | "cursorAccent" | "selectionBackground" | AnsiColor;

export type AnsiColor =
  | "black"
  | "red"
  | "green"
  | "yellow"
  | "blue"
  | "magenta"
  | "cyan"
  | "white"
  | "brightBlack"
  | "brightRed"
  | "brightGreen"
  | "brightYellow"
  | "brightBlue"
  | "brightMagenta"
  | "brightCyan"
  | "brightWhite";

/** WCAG 2 contrast ratio for two `#rrggbb` colors. */
export function contrastRatio(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
}

function luminance(color: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) return 0;
  const [r, g, b] = match.slice(1).map((hex) => {
    const channel = parseInt(hex, 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Current system mode; without matchMedia (tests, old WebViews) dark applies. */
export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === "function" ? window.matchMedia(DARK_QUERY).matches : true;
}

/** For useSyncExternalStore: reports changes of the system mode at runtime. */
export function subscribeSystemTheme(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}
