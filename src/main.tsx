import "@xterm/xterm/css/xterm.css";
import "./fonts.css";
import "./styles.css";
import "./webkit.css";

import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import { watchDevicePx } from "./devicePixel";
import { applyDocumentEngine } from "./engine";
import { detectLanguage, loadStartLanguage } from "./i18n";
import { loadSettings } from "./settings";
import { setBundledMonoFont } from "./terminalLook";
import { appearanceOf, applyAppearance } from "./appearance";
import { systemPrefersDark } from "./theme";
import { withTexts } from "./windowStart";

// Before the first render, so a light window does not briefly flash dark (and vice versa).
const startSettings = loadSettings(detectLanguage(navigator.language));
applyAppearance(appearanceOf(startSettings, systemPrefersDark()), startSettings.accent);

// WebKit (macOS, Linux) redraws form controls and scrollbars the way WebView2 draws them on
// Windows (webkit.css); set before the first render, so no control changes its look visibly.
const engine = applyDocumentEngine(document.documentElement, navigator.userAgent);
// The terminal and file viewer stacks name the bundled Cascadia on WebKit only (terminalLook.ts).
setBundledMonoFont(engine === "webkit");

// Lines on whole device pixels (tree guides), also after moving to a display with another scale.
watchDevicePx(document.documentElement);

const root = document.getElementById("root");
if (!root) throw new Error("Element #root missing in index.html");

// The backend opens the detached side panel with `?window=panel` (panel_window.rs) and file
// viewers with `?window=file` (file_viewer.rs). Each window loads only its own code: a file
// viewer does not parse the whole app.
const kind = new URLSearchParams(window.location.search).get("window");

// The view comes together with the texts of the chosen language, never before them.
const texts = loadStartLanguage(startSettings.language);

const WindowView =
  kind === "panel"
    ? lazy(() => withTexts(texts, import("./PanelWindow"), (module) => module.PanelWindow))
    : kind === "file"
      ? lazy(() =>
          withTexts(texts, import("./FileViewerWindow"), (module) => module.FileViewerWindow),
        )
      : lazy(() => withTexts(texts, import("./App"), (module) => module.App));

createRoot(root).render(
  <StrictMode>
    {/* The window's background is already themed; nothing to show for the moment it loads. */}
    <Suspense fallback={null}>
      <WindowView />
    </Suspense>
  </StrictMode>,
);
