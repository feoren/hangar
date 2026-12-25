// Renders the README screenshots into docs/images from the real frontend with a mocked backend
// (mock.ts) in a headless Chromium based browser: one image per scene and color scheme, e.g.
// hangar-dark.png (the overview) and hangar-snippets-light.png.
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
 * True once nothing has taken the focus for two seconds: the first row of the model menu can take it
 * a moment after the menu opens, which would leave a focus ring in only some of the pictures.
 */
const STAYS_BLURRED = `(() => {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused !== document.body) {
    focused.blur();
    window.__blurredSince = undefined;
  }
  window.__blurredSince ??= performance.now();
  return performance.now() - window.__blurredSince > 2000;
})()`;

/** Types `text` into the field `selector` finds at `index`, as React expects it. */
const fill = (selector, text, index = 0) => `(() => {
  const field = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
  if (!field) throw new Error("Nothing to fill: " + ${JSON.stringify(`${selector} ${index}`)});
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${JSON.stringify(text)});
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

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
const SINGLE = {
  snapLayout: "single",
  closedGroups: FOLDED,
  // The crew stands beside the terminal, so its tree in the sidebar stays folded.
  closedSubAgentTrees: [LEAD_KEY],
};

/**
 * The scenes, in README order. `file`: the image name without scheme; `maxBytes`: the size limit
 * of one image; `layout` and `settings`: changes to the stored layout and settings; `storage`:
 * further entries of the window's storage; `settled`:
 * what the sidebar must show before the steps start (default: SETTLED); `boot`: what must show for the
 * app to count as started, given the version shown (default: BOOT); `steps`: what to run once the
 * app is up, each followed by what must show before the next; `colorStep`: how far png.mjs may
 * round the colors to keep the image small (default: not at all). The mock reads the scene's name too (mock.ts
 * `SCENE`).
 */
const SCENES = [
  {
    // The hero: the lead in acme-shop with its crew beside the terminal as cards (each
    // sub-agent's portrait, run time, task, what it does in words and files) and Hangar's status line
    // under the prompt. In the sidebar every row wears its model as a pill, the lead writes
    // 84 tok/s, its last test run lit the green test light, the red dot after its title counts its
    // three running sub-agents, the link group's boxes and light flow to the working sessions, and
    // the asking session has waited for 12 minutes. Below them "Recently opened" with a work
    // state. The top bar shows the six local model servers, five of them running, the globe wears a
    // green dot (Hangar's website answers), and the snippets have their button beside the brain's.
    name: "overview",
    file: "hangar",
    maxBytes: 300 * KB,
    layout: {
      snapLayout: "single",
      closedGroups: ["newSession"],
      closedSubAgentTrees: [LEAD_KEY],
    },
    settings: { ...FLOW, rowLines: 3 },
    boot: (version) => BOOT(version, 4),
    settled: `(${working(2)} && ${shows(".session", "done")} && ${shows(".session", "waiting 12")})`,
    steps: [
      {
        ready: `(document.querySelectorAll(".crew-item").length === 3 &&
          ${LAST_ROW_IN_VIEW} &&
          document.querySelectorAll(".local-llm-badge.running").length === 5 &&
          document.querySelector(".session .subagent-count") !== null &&
          ${TITLES_WHOLE} &&
          document.querySelector(".session-tests.passed") !== null &&
          document.querySelectorAll(".session .note-mark").length === 4 &&
          document.querySelector('.main-bar-website[data-status="up"]') !== null &&
          document.querySelector('.main-bar [aria-label="Insert snippet"]') !== null &&
          ${shows(".session-model", "glm-5.3-flash")} &&
          ${shows(".work-state-row", "Checkout release")} &&
          ${shows(".session", "tok/s")})`,
      },
    ],
  },
  {
    // The snippet picker (Ctrl+Shift+E), opened with its button in the top bar: the pinned ones
    // first, beside the list the whole text of the chosen one with its gap and variables.
    name: "snippets",
    file: "hangar-snippets",
    maxBytes: 300 * KB,
    layout: SINGLE,
    settings: { rowLines: 3 },
    steps: [
      {
        run: click('.main-bar [aria-label="Insert snippet"]'),
        ready: `(document.querySelectorAll(".snippet-picker-row").length === 11 &&
          document.querySelectorAll(".snippet-pin.pinned").length === 2 &&
          ${shows(".snippet-preview", "{{?Topic}}")})`,
      },
    ],
  },
  {
    // "Send to several": a text with two gaps, their fields filled once for all, and the sessions
    // that get it. The docs server is a shell and starts unchecked; the session with an open
    // question is taken out.
    name: "broadcast",
    file: "hangar-broadcast",
    maxBytes: 300 * KB,
    layout: SINGLE,
    settings: { rowLines: 3 },
    steps: [
      { run: click(".menu-button"), ready: shows('[role="menuitem"]', "Tools") },
      {
        run: click('[role="menuitem"]', "Tools"),
        ready: shows('[role="menuitem"]', "Send to several"),
      },
      {
        run: click('[role="menuitem"]', "Send to several"),
        ready: `document.querySelectorAll(".broadcast-list li").length === 5`,
      },
      {
        run: fill(
          ".broadcast-text",
          "We cut the release on {{?Release day}}. Until then only change {{?Allowed changes}}.\nCommit what you have and list what is still open.",
        ),
        ready: `document.querySelectorAll(".broadcast .template-name input").length === 2`,
      },
      { run: fill(".broadcast .template-name input", "Thursday at 4 pm"), ready: "true" },
      {
        run: fill(".broadcast .template-name input", "bug fixes that come with a test", 1),
        ready: `document.querySelector(".broadcast .primary-button:not(:disabled)") !== null`,
      },
      {
        run: click(".broadcast-list label", "hangar-security"),
        ready: `document.querySelectorAll(".broadcast-list input:checked").length === 3`,
      },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // The command guard: Claude Code wants to force its push over main, and Hangar holds the
    // command above the terminal until someone allows or blocks it.
    name: "guard",
    file: "hangar-guard",
    maxBytes: 300 * KB,
    layout: SINGLE,
    settings: { rowLines: 3 },
    boot: (version) => BOOT(version, 4),
    settled: `(${working(1)} && ${shows(".session", "done")} && ${shows(".gate-command", "--force")})`,
    steps: [
      { ready: `document.querySelector('.gate-actions button:not([aria-disabled])') !== null` },
    ],
  },
  {
    // Settings > General at "Performance and costs": the CPU limit all sessions share, set to a step, and
    // the memory from which Hangar warns, set to an own value.
    name: "limits",
    file: "hangar-limits",
    maxBytes: 300 * KB,
    layout: SINGLE,
    settings: { rowLines: 3, showAllSettings: true },
    steps: [
      { run: click('[aria-label="Settings"]'), ready: shows(".settings-tab", "General") },
      {
        run: click(".settings-tab", "General"),
        ready: `document.querySelector('[data-setting="memoryLimit"] .limit-own') !== null`,
      },
      {
        run: `(() => {
          document.querySelector('[data-setting="cpuLimit"]').closest("section").scrollIntoView();
          return true;
        })()`,
        ready: "true",
      },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // The Second Brain of acme-shop as a bonsai: folders are its branches, files its leaves, and
    // beams lead from the working sessions to the files they change. In its head the button that
    // stops the turning and the slider for its speed.
    name: "second-brain",
    file: "hangar-second-brain",
    maxBytes: 300 * KB,
    colorStep: 4,
    layout: SINGLE,
    settings: { brainShape: "tree", brainDesign: "standard", rowLines: 3 },
    steps: [
      {
        run: click(".sidebar-brain"),
        ready: `document.querySelector(".brain-canvas") !== null &&
          document.querySelector(".brain-search:not(:disabled)") !== null &&
          document.querySelector('.brain-spin input[type="range"]') !== null`,
      },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // The models "New session" offers for Hermes Agent: those of Ollama and LM Studio on this
    // computer with size, light and memory, then OpenRouter in the cloud with the models picked
    // last, its search and its top list. Notes at Ollama and OpenRouter say how Hermes starts with them.
    name: "hermes",
    file: "hangar-hermes",
    maxBytes: 300 * KB,
    layout: { ...SINGLE, closedGroups: ["recentlyOpened"], sidebarWidth: 400 },
    // Without Aider the list of programs stands whole above the footer.
    settings: { rowLines: 2, programs: { order: [], hidden: ["aider"], icons: {} } },
    storage: {
      "hangar.cloudModels.recent": {
        openrouter: [
          { id: "z-ai/glm-5.3-flash", label: "Z.ai: GLM 5.3 Flash", reasoning: true },
          { id: "qwen/qwen3.6-coder", label: "Qwen: Qwen3.6 Coder", reasoning: false },
          { id: "moonshotai/kimi-k3", label: "MoonshotAI: Kimi K3", reasoning: true },
        ],
      },
    },
    steps: [
      { ready: shows('.profile-row[data-program="hermes"]') },
      {
        run: modelFlyout("hermes"),
        ready: `(${shows(".model-menu", "GLM 5.3 Flash")} && document.querySelectorAll(".model-menu .mem-split").length === 4)`,
      },
      { ready: STAYS_BLURRED },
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
    "hangar.settings": settings,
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
        const optimized = optimizePng(raw, scene.colorStep);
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
