// Renders the README screenshots into docs/images from the real frontend with a mocked backend
// (mock.ts) in a headless Chromium based browser: one image per scene and color scheme, e.g.
// hangar-dark.png (the overview) and hangar-themes-light.png.
//
// Usage: pnpm readme:shots [--scene <name>]...   (default: every scene)
//
// Starts its own Vite server on a free port, never touches a running Hangar, and keeps all
// temporary files (browser profile, Vite cache) under tests/.tmp/readme-shots, which it removes at
// the end. A scene that gets stuck leaves the page as it stood in
// tests/.tmp/readme-shots-failed-<scene>.png.
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { createServer } from "vite";

import { findBrowser, launchBrowser, sleep, waitFor } from "./browser.mjs";
import { optimizePng, pngSize } from "./png.mjs";

const HERE = import.meta.dirname;
const REPO = path.resolve(HERE, "../..");
const WORK = path.join(REPO, "tests/.tmp/readme-shots");
const OUT_DIR = path.join(REPO, "docs/images");

const WIDTH = 1296;
const HEIGHT = 839;
// Wide enough for the version and its beta badge in the sidebar header, for a session row's title
// beside its model pill, output rate and state, and for its second line with its branch and
// context meter.
const SIDEBAR_WIDTH = 460;
const KB = 1024;
const SCHEMES = ["dark", "light"];
const TITLE = "README-SHOTS-HARNESS";

/** Clicks the first element matching `selector` whose text contains `text` (if given). */
const click = (selector, text = null) => `(() => {
  const all = [...document.querySelectorAll(${JSON.stringify(selector)})];
  const target = all.find((el) => ${JSON.stringify(text)} === null || el.textContent.includes(${JSON.stringify(text)}));
  if (!target) throw new Error("Nothing to click: " + ${JSON.stringify(`${selector} ${text ?? ""}`)});
  target.click();
  return true;
})()`;

/** Clicks the element matching `selector` at `index` (from 0). */
const clickNth = (selector, index) => `(() => {
  const target = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
  if (!target) throw new Error("Nothing to click: " + ${JSON.stringify(`${selector} #${index}`)});
  target.click();
  return true;
})()`;

/** True once an element matching `selector` exists whose text contains `text` (if given). */
const shows = (selector, text = null) => `(() => {
  const all = [...document.querySelectorAll(${JSON.stringify(selector)})];
  return all.some((el) => ${JSON.stringify(text)} === null || el.textContent.includes(${JSON.stringify(text)}));
})()`;

/** True once at least `count` sidebar rows say their session is working. */
const working = (count) => `(() => {
  const rows = [...document.querySelectorAll(".session")];
  return rows.filter((row) => row.textContent.includes("working")).length >= ${count};
})()`;

/**
 * Every scene waits for the same sidebar first: Claude Code and Codex CLI working, and Gemini CLI
 * done (it went quiet after its answer). The security session asks, PowerShell rests. A scene can
 * wait for something else instead (`settled`).
 */
const SETTLED = `(${working(2)} && ${shows(".session", "done")})`;

/** True while no session title in the sidebar is cut off with an ellipsis. */
const TITLES_WHOLE = `[...document.querySelectorAll(".session .session-title")].every(
  (el) => el.scrollWidth <= el.clientWidth,
)`;

/** True while the last session row ends inside the sidebar's scrolling list, nothing hidden. */
const LAST_ROW_IN_VIEW = `(() => {
  const rows = document.querySelectorAll(".session");
  const list = document.querySelector(".session-list");
  const last = rows[rows.length - 1];
  if (!last || !list) return false;
  return last.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom;
})()`;

/** The tree flow in its default style, without the rates at the rows' ends. */
const FLOW = { treeFlow: { enabled: true, style: "stream", showRate: false } };

/** Takes the focus away from where a click left it, so no focus ring shows. */
const BLUR = `(() => {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  return true;
})()`;

/**
 * Types `text` into the field matching `selector` as one input, the way React hears it: through
 * the value setter of the element's own prototype, then an input event.
 */
const typeInto = (selector, text) => `(() => {
  const field = document.querySelector(${JSON.stringify(selector)});
  if (!(field instanceof HTMLInputElement)) throw new Error("No field " + ${JSON.stringify(selector)});
  field.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(text)});
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

/** Chooses `value` in the select matching `selector`, the way React hears it. */
const chooseOption = (selector, value) => `(() => {
  const field = document.querySelector(${JSON.stringify(selector)});
  if (!(field instanceof HTMLSelectElement)) throw new Error("No select " + ${JSON.stringify(selector)});
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;

/** The steps that open Settings on `section` through the menu, File > Settings. */
const openSettings = (section) => [
  { run: click(".menu-button"), ready: shows('[role="menuitem"]', "File") },
  { run: click('[role="menuitem"]', "File"), ready: shows('[role="menuitem"]', "Settings") },
  { run: click('[role="menuitem"]', "Settings"), ready: shows(".settings-tab") },
  {
    run: click(`#settings-tab-${section}`),
    ready: `document.querySelector("#settings-tab-${section}")?.getAttribute("aria-selected") === "true"`,
  },
];

/**
 * Opens the models of the "New session" row of `program` beside it with Right arrow, as the
 * keyboard does: the flyout takes the focus, so its submenus follow the keyboard too.
 */
const modelFlyout = (program) => `(() => {
  const button = document.querySelector('.profile-row[data-program=${JSON.stringify(program)}] .profile');
  if (!button) throw new Error("No program row " + ${JSON.stringify(program)});
  button.focus();
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  return true;
})()`;

/** Opens the menu of the sidebar row of the session titled `title`, as a right click. */
const rowMenu = (title) => `(() => {
  const row = [...document.querySelectorAll(".session")].find((el) =>
    el.querySelector(".session-title")?.textContent?.includes(${JSON.stringify(title)}),
  );
  const target = row?.querySelector(".session-main");
  if (!target) throw new Error("No session row " + ${JSON.stringify(title)});
  const box = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: Math.round(box.left + 220),
      clientY: Math.round(box.top + 16),
    }),
  );
  return true;
})()`;

/**
 * What the app shows once it is up, unless a scene says otherwise: `count` sessions, an agent
 * working and the version in the sidebar header.
 */
const BOOT = (version, count = 5) => `(() => {
  const sessions = document.querySelectorAll(".session");
  const text = document.body.innerText;
  const version = document.querySelector(".brand-version");
  return (
    sessions.length === ${count} &&
    text.includes("working") &&
    version !== null &&
    version.textContent.includes(${JSON.stringify(version)})
  );
})()`;

/**
 * The sidebar layout most scenes use: one terminal, "Recently opened" and "New session" folded, so
 * every session row stands whole.
 */
const FOLDED = ["recentlyOpened", "newSession"];
/** The lead's session key in the mock's workspace (mock.ts `uuid(1)`). */
const LEAD_KEY = "aaaaaaaa-0000-4000-8000-000000000001";
const SINGLE = { snapLayout: "single", closedGroups: FOLDED };

/**
 * The scenes, in README order. `file`: the image name without scheme; `maxBytes`: the size limit
 * of one image; `layout` and `settings`: changes to the stored layout and settings; `settled`:
 * what the sidebar must show before the steps start (default: SETTLED); `boot`: what must show for the
 * app to count as started, given the version shown (default: BOOT); `steps`: what to run once the
 * app is up, each followed by what must show before the next; `hover`: the element the pointer
 * rests on for the screenshot (default: none, the pointer leaves the window); `storage`: more
 * localStorage entries the window starts with; `freshInstall`: no stored settings, as on a new
 * installation (the guided first start shows). The mock reads the scene's name too (mock.ts
 * `SCENE`).
 */
const SCENES = [
  {
    // The hero: the lead in acme-shop with its crew of three of Hangar's own sub-agents and its
    // status line under the prompt, beside it Gemini CLI done with the refund docs under the slim
    // Hangar bar (model and folder). In the sidebar every row wears its model as a pill, the lead
    // writes 84 tok/s, its last test run lit the green test light, and the pill on its badge
    // counts its three running sub-agents in the red dot right after its title, which stands
    // whole like every other (TITLES_WHOLE). Hangar Note's logo sits after each session's
    // folder, the link group's boxes and light flow to the working sessions, and the asking
    // session has waited for 12 minutes with its question open. Codex CLI runs on OpenRouter's
    // GLM 5.3 Flash, so its pill names a cloud model. The top bar shows Ollama and LM Studio
    // running, and the globe beside "Buy me a coffee" wears a green dot: Hangar's website answers.
    name: "overview",
    file: "hangar",
    maxBytes: 300 * KB,
    layout: {
      snapLayout: "pair",
      paneRatios: { pair: [0.56] },
      // "Recently opened" folded too: the link group's box, the pin, the markers and the lead's
      // crew take their height, and every session row must stand whole above the fold.
      closedGroups: ["newSession", "recentlyOpened"],
    },
    settings: FLOW,
    boot: (version) => BOOT(version, 4),
    settled: `(${working(2)} && ${shows(".session", "done")} && ${shows(".session", "waiting 12")})`,
    steps: [
      {
        ready: `(document.querySelectorAll(".crew-item").length === 3 &&
          ${LAST_ROW_IN_VIEW} &&
          document.querySelectorAll(".local-llm-badge.running").length === 2 &&
          document.querySelector(".session .subagent-count") !== null &&
          ${TITLES_WHOLE} &&
          document.querySelector(".session-tests.passed") !== null &&
          document.querySelectorAll(".session .note-mark").length === 4 &&
          document.querySelector('.main-bar-website[data-status="up"]') !== null &&
          ${shows(".session-model", "glm-5.3-flash")} &&
          ${shows(".hangar-bar", "Pro")} &&
          ${shows(".session", "tok/s")})`,
      },
    ],
  },
  {
    // Settings > Skills: the skills on this computer in two groups of the person's own, each with
    // its programs, a switch per program, how often it ran and when, and the notes that matter
    // (scripts, allowed tools, a copy that differs). Agents create or update skills from here.
    name: "settings",
    file: "hangar-settings",
    maxBytes: 300 * KB,
    layout: SINGLE,
    steps: [
      ...openSettings("skills"),
      { ready: shows(".settings-panel", "code-review") },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // "New session", Claude Code's models "›": the three presets on top pick a model and effort
    // with one click, "Fast and cheap" (Haiku), "Thorough" (Opus at high effort) and "Local and
    // private" (Ollama's loaded model); below them every model of every source. Only the lead
    // and Codex CLI run (mock.ts `mainSessions`), so both rows stand whole above "New session".
    name: "model-presets",
    file: "hangar-model-presets",
    maxBytes: 300 * KB,
    layout: {
      snapLayout: "single",
      closedGroups: ["recentlyOpened"],
      // The lead's crew folded (its key, mock.ts `uuid(1)`), so both rows stand whole.
      closedSubAgentTrees: [LEAD_KEY],
    },
    boot: (version) => BOOT(version, 2),
    settled: working(2),
    steps: [
      { ready: shows('.profile-row[data-program="claude"]') },
      {
        run: modelFlyout("claude"),
        ready: `(${shows(".model-menu .menu-item", "Fast and cheap")} &&
          ${shows(".model-menu .menu-item", "Thorough")} &&
          ${shows(".model-menu .menu-item", "Local and private")})`,
      },
    ],
  },
  {
    // Settings > Appearance: the twelve appearances as small previews of the window, "System"
    // showing Fog by day and Midnight by night, and the five accent colors with violet chosen.
    name: "themes",
    file: "hangar-themes",
    maxBytes: 300 * KB,
    layout: SINGLE,
    settings: { lightAppearance: "fog", darkAppearance: "midnight", accent: "violet" },
    steps: [
      ...openSettings("appearance"),
      { ready: `document.querySelectorAll(".appearance-option").length >= 7` },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // The lead's commands menu from its row: Claude Code's own commands in their new order, with
    // Check setup, Sign in and Quit program, and below them "Your commands", the person's own
    // commands and skills, the most used first.
    name: "command-menu",
    file: "hangar-command-menu",
    maxBytes: 300 * KB,
    layout: SINGLE,
    steps: [
      {
        run: rowMenu("Webhooks"),
        ready: shows('[role="menuitem"]', "Commands"),
      },
      {
        run: click('[role="menuitem"]', "Commands"),
        ready: `(${shows('[role="menuitem"]', "Check setup")} && ${shows(".popup-menu", "Your commands")})`,
      },
    ],
  },
  {
    // Split view: on the left the sub-agents of the active session in a pane of their own, the
    // tester's log open; on the right the lead with its chooser open: what this pane shows, one
    // of the sessions or the sub-agents. The lead's own crew column stays off, as its crew has the
    // pane.
    name: "split-view",
    file: "hangar-split-view",
    maxBytes: 300 * KB,
    layout: {
      snapLayout: "pair",
      paneRatios: { pair: [0.5] },
      paneViews: { pair: { subAgents: 0 } },
      closedGroups: FOLDED,
    },
    settings: { crewColumn: false },
    steps: [
      { ready: `document.querySelectorAll(".pane-content-button").length === 2` },
      {
        run: click(".subagent-row", "Write retry tests"),
        ready: shows(".subagent-log", "dead letter"),
      },
      {
        // The session panes' chooser comes first in the page, the views' after it.
        run: clickNth(".pane-content-button", 0),
        ready: shows(".popup-menu .menu-item", "Sub-agents of the active session"),
      },
    ],
  },
  {
    // Back after a break: the rows that changed meanwhile say so in one sentence (done, files
    // changed, a question waiting), the button above the list jumps to the waiting sessions, and
    // the day's card is open: sessions, finished turns, changed files and the cost so far.
    name: "today",
    file: "hangar-today",
    maxBytes: 300 * KB,
    // The lead's crew folded, so every row with its sentence stands whole, and the sidebar a
    // little narrower, so the centered card leaves the rows' ends in view.
    layout: { ...SINGLE, closedSubAgentTrees: [LEAD_KEY], sidebarWidth: 430 },
    boot: (version) => BOOT(version, 4),
    settled: working(2),
    steps: [
      { run: "(window.__readmeShots.leaveWindow(), true)", ready: shows(".session", "done") },
      {
        run: "(window.__readmeShots.returnWindow(), true)",
        ready: shows(".session", "Waiting for you"),
      },
      { run: click(".menu-button"), ready: shows('[role="menuitem"]', "View") },
      {
        run: click('[role="menuitem"]', "View"),
        ready: shows('[role="menuitem"]', "Daily review"),
      },
      {
        run: click('[role="menuitem"]', "Daily review"),
        ready: `document.querySelectorAll(".today-tile").length === 4`,
      },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // The guided first start on a new installation, step 2 of 3: the agents that are installed
    // to choose from, and two missing ones Hangar installs with one click.
    name: "welcome",
    file: "hangar-welcome",
    maxBytes: 300 * KB,
    // As a new installation starts: every group of the sidebar open.
    layout: { snapLayout: "single" },
    freshInstall: true,
    boot: (version) => `(document.querySelector(".welcome") !== null &&
      (document.querySelector(".brand-version")?.textContent ?? "").includes(${JSON.stringify(version)}))`,
    settled: "true",
    steps: [
      {
        run: click(".welcome .primary-button"),
        ready: `document.querySelectorAll(".welcome-installs li").length === 2`,
      },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // The Second Brain of acme-shop, shaped as a tree: the project's files, notes and folders,
    // the files changed today glowing. The search for "webhook" flew to its first match, and the
    // match's card is open at the neuron, ready to pass the file to the lead as context.
    name: "second-brain",
    file: "hangar-second-brain",
    maxBytes: 300 * KB,
    layout: SINGLE,
    steps: [
      {
        run: click(".sidebar-brain"),
        ready: `document.querySelector(".brain-canvas") !== null && document.querySelector(".brain-search:not(:disabled)") !== null`,
      },
      // The tree: the clearest shape at this size, and its dust leaves the image within the
      // limit (the brain shape's dust fills the whole view).
      { run: chooseOption(".brain-shape", "tree"), ready: "true" },
      { run: typeInto(".brain-search", "webhook"), ready: shows(".brain-count", " of ") },
      {
        run: click(".brain-current"),
        ready: `document.querySelector(".brain-neuron-card") !== null`,
      },
      { run: BLUR, ready: "true" },
    ],
  },
];

const readJson = (file) => JSON.parse(readFileSync(path.join(REPO, file), "utf8"));

/**
 * The version as the app would show it. tauri.conf.json is what the app reports at runtime; a
 * release (tools/release.py) writes X.Y.Z+Build there, a dev state only X.Y.Z, which then gets the
 * build number from Git the way vite.config.ts does it (ADR 0002).
 */
function appVersion() {
  const tauri = readJson("src-tauri/tauri.conf.json").version;
  const pkg = readJson("package.json");
  if (typeof tauri !== "string" || tauri !== pkg.version) {
    throw new Error(
      `Version mismatch: tauri.conf.json has ${tauri}, package.json has ${pkg.version}.`,
    );
  }
  const [base, build] = tauri.split("+");
  if (build !== undefined) return { base, version: tauri, build: null };
  const count = Number(
    execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim(),
  );
  const offset = Number(pkg.buildNumberBase ?? 0);
  const valid = Number.isInteger(count) && count > 0 && Number.isInteger(offset) && offset >= 0;
  return { base, version: tauri, build: valid ? offset + count : null };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startVite(version) {
  const port = await freePort();
  const server = await createServer({
    configFile: false,
    root: HERE,
    plugins: [react()],
    define: {
      __HANGAR_BUILD__: JSON.stringify(version.build),
      __README_SHOTS_VERSION__: JSON.stringify(version.version),
    },
    cacheDir: path.join(WORK, "vite-cache"),
    clearScreen: false,
    logLevel: "warn",
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      hmr: false,
      watch: null,
      fs: { allow: [REPO] },
    },
  });
  await server.listen();
  return { server, url: `http://127.0.0.1:${port}/` };
}

/**
 * Stops every CSS animation on a fixed frame: finite ones (dialogs opening) at their end, endless
 * ones at a fixed point of their cycle. The active row's drifting tint stops where its light
 * band sits nicely inside the row.
 */
const FREEZE_ANIMATIONS = `(() => {
  for (const animation of document.getAnimations()) {
    const timing = animation.effect?.getComputedTiming();
    const duration = typeof timing?.duration === "number" ? timing.duration : 0;
    if (timing?.iterations !== Infinity) {
      animation.finish();
      continue;
    }
    animation.pause();
    const point = animation.animationName === "active-drift" ? 0.35 : 0.5;
    animation.currentTime = duration * point;
  }
  return true;
})()`;

/** Loads one scene in one color scheme and returns the raw screenshot. */
async function render(page, url, scene, scheme, version) {
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" }).catch(() => undefined);
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" }).catch(() => undefined);
  await page.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: scheme },
      { name: "prefers-reduced-motion", value: "no-preference" },
    ],
  });

  // First load only to reach the origin's storage, then start the app with fixed settings.
  await page.goto(url);
  if ((await page.evaluate("document.title")) !== TITLE) {
    throw new Error(`${url} does not serve the screenshot harness.`);
  }
  const settings = {
    language: "en",
    theme: "system",
    cursorBlink: false,
    subAgentExcerpts: true,
    // The program badge as an avatar, so a session started as a sub-agent wears its figure.
    rowStyle: "avatar",
    // Two project groups instead of four program groups: the sidebar's rows fit the window.
    sessionGrouping: "project",
    ...scene.settings,
  };
  const storage = {
    "hangar.layout": {
      snapLayout: "pair",
      sidebarWidth: SIDEBAR_WIDTH,
      fontSize: 14,
      ...scene.layout,
    },
    "readmeShots.scene": scene.name,
    ...(scene.freshInstall ? {} : { "hangar.settings": settings }),
    ...scene.storage,
  };
  await page.evaluate(`(() => {
    localStorage.clear();
    const entries = ${JSON.stringify(storage)};
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, JSON.stringify(value));
    // The running version counts as seen, so "What's new" stays closed.
    localStorage.setItem("hangar.lastSeenVersion", ${JSON.stringify(version.base)});
  })()`);
  await page.goto(url);

  const shown =
    version.build === null ? version.version.replace("+", "-") : `${version.base}-${version.build}`;
  await waitFor(() => page.evaluate(scene.boot ? scene.boot(shown) : BOOT(shown)), {
    what: `the started app (version ${shown})`,
  });
  await page.evaluate("document.fonts.ready.then(() => true)");
  // The version (with its beta badge) must be readable, not cut off with an ellipsis. If this
  // fails, raise SIDEBAR_WIDTH.
  const missing = await page.evaluate(`(() => {
    const element = document.querySelector(".brand-version");
    return element === null ? 0 : element.scrollWidth - element.clientWidth;
  })()`);
  if (missing > 0) {
    throw new Error(`The version ${shown} is cut off in the sidebar header by ${missing} px.`);
  }
  for (const [index, step] of [
    { ready: scene.settled ?? SETTLED, timeout: 40_000 },
    ...scene.steps,
  ].entries()) {
    if (step.run) await page.evaluate(step.run);
    await waitFor(() => page.evaluate(step.ready), {
      timeout: step.timeout ?? 20_000,
      what: index === 0 ? "the settled sidebar" : `step ${index} of the scene ${scene.name}`,
    });
  }
  // Let the terminals settle, then move the pointer away, stop the spinners and the clock, and
  // freeze every animation on a fixed frame.
  await sleep(1000);
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: WIDTH - 2, y: HEIGHT - 2 });
  if (scene.hover) {
    const { selector, index } = scene.hover;
    const point = await page.evaluate(`(() => {
      const target = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!target) return null;
      const box = target.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    })()`);
    if (point === null) throw new Error(`Nothing to point at: ${selector} #${index}`);
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
  }
  await page.evaluate("window.__readmeShots.freeze = true");
  // The app's clocks tick once a second; let them pick up the frozen time.
  await sleep(1200);
  await page.evaluate(FREEZE_ANIMATIONS);
  await sleep(200);
  return page.screenshot();
}

/** Scene names from `--scene a --scene b` or `--scene a,b`; every scene without the option. */
function chosenScenes(argv) {
  const names = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--scene") names.push(...(argv[(i += 1)] ?? "").split(","));
    else if (arg.startsWith("--scene=")) names.push(...arg.slice(8).split(","));
    else throw new Error(`Unknown argument ${arg}. Usage: run.mjs [--scene <name>]...`);
  }
  if (names.length === 0) return SCENES;
  const known = SCENES.map((scene) => scene.name);
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    throw new Error(`Unknown scene ${unknown.join(", ")}. Known: ${known.join(", ")}.`);
  }
  return SCENES.filter((scene) => names.includes(scene.name));
}

function removeWork() {
  try {
    rmSync(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    console.warn(`Could not remove ${WORK}: ${error instanceof Error ? error.message : error}`);
  }
}

async function main() {
  const scenes = chosenScenes(process.argv.slice(2));
  const version = appVersion();
  const browserPath = findBrowser();
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  mkdirSync(WORK, { recursive: true });

  let vite = null;
  let page = null;
  try {
    vite = await startVite(version);
    console.log(`Vite ${vite.url}, browser ${browserPath}, version ${version.version}`);
    page = await launchBrowser(browserPath, path.join(WORK, "profile"));
    for (const scene of scenes) {
      for (const scheme of SCHEMES) {
        // A second try after a failure: the dev server may still be optimizing a dependency the
        // first load of a lazy view (the Second Brain) pulled in, which fails that import once.
        const raw = await render(page, vite.url, scene, scheme, version)
          .catch((error) => {
            console.warn(
              `${scene.name} (${scheme}) failed once, trying again: ${error instanceof Error ? error.message : String(error)}`,
            );
            return render(page, vite.url, scene, scheme, version);
          })
          .catch(async (error) => {
            // What the page showed when the scene got stuck, kept next to the work folder.
            const failed = path.join(REPO, `tests/.tmp/readme-shots-failed-${scene.name}.png`);
            await page
              .screenshot()
              .then((shot) => writeFileSync(failed, shot))
              .then(() => console.error(`The page as it stood: ${path.relative(REPO, failed)}`))
              .catch(() => undefined);
            throw error;
          });
        const optimized = optimizePng(raw);
        const { width, height } = pngSize(optimized);
        const name = `${scene.file}-${scheme}.png`;
        if (width !== WIDTH || height !== HEIGHT) {
          throw new Error(`${name}: got ${width} x ${height}, expected ${WIDTH} x ${HEIGHT}.`);
        }
        if (optimized.length > scene.maxBytes) {
          throw new Error(
            `${name}: ${optimized.length} bytes, more than the ${scene.maxBytes} allowed.`,
          );
        }
        const target = path.join(OUT_DIR, name);
        writeFileSync(target, optimized);
        console.log(
          `${path.relative(REPO, target)}: ${width} x ${height}, ${Math.round(optimized.length / KB)} KB` +
            ` (raw ${Math.round(raw.length / KB)} KB)`,
        );
      }
    }
    const problems = page.logs.filter((line) => /^(error|exception)|unmocked/i.test(line));
    if (problems.length > 0) console.warn(`Page reported:\n  ${problems.join("\n  ")}`);
  } finally {
    await page?.close().catch(() => undefined);
    await vite?.server.close().catch(() => undefined);
    removeWork();
  }
}

main().catch((error) => {
  console.error(`readme-shots: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
