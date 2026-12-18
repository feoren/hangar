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
 * localStorage entries the window starts with. The mock reads the scene's name too (mock.ts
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
    // state. The top bar shows the five local model servers, four of them running, and the globe
    // wears a green dot: Hangar's website answers.
    name: "overview",
    file: "hangar",
    maxBytes: 300 * KB,
    layout: {
      snapLayout: "single",
      closedGroups: ["newSession"],
      // The crew stands beside the terminal, so its tree in the sidebar stays folded.
      closedSubAgentTrees: [LEAD_KEY],
    },
    settings: { ...FLOW, rowLines: 3 },
    boot: (version) => BOOT(version, 4),
    settled: `(${working(2)} && ${shows(".session", "done")} && ${shows(".session", "waiting 12")})`,
    steps: [
      {
        ready: `(document.querySelectorAll(".crew-item").length === 3 &&
          ${LAST_ROW_IN_VIEW} &&
          document.querySelectorAll(".local-llm-badge.running").length === 4 &&
          document.querySelector(".session .subagent-count") !== null &&
          ${TITLES_WHOLE} &&
          document.querySelector(".session-tests.passed") !== null &&
          document.querySelectorAll(".session .note-mark").length === 4 &&
          document.querySelector('.main-bar-website[data-status="up"]') !== null &&
          ${shows(".session-model", "glm-5.3-flash")} &&
          ${shows(".work-state-row", "Checkout release")} &&
          ${shows(".session", "tok/s")})`,
      },
    ],
  },
  {
    // The crew: five sub-agents as cards, the one that needs an approval on top with "View", the
    // working ones with run time, what they do in words and the files they touched, the finished
    // one last with its result and a check on its portrait. The approval it waits for stands above the terminal.
    name: "crew",
    file: "hangar-crew",
    maxBytes: 300 * KB,
    layout: { ...SINGLE, closedSubAgentTrees: [LEAD_KEY], sidebarWidth: 340 },
    settings: { rowLines: 3 },
    boot: (version) => BOOT(version, 4),
    settled: `(${working(1)} && ${shows(".session", "done")} && ${shows(".crew-item.state-waiting", "backend")})`,
    steps: [
      {
        ready: `(document.querySelectorAll(".crew-item").length === 5 &&
          document.querySelectorAll(".crew-file").length >= 4 &&
          document.querySelector(".crew-look") !== null &&
          document.querySelector(".gate-card") !== null &&
          ${shows(".crew-item.state-done", "The plan holds")})`,
      },
    ],
  },
  {
    // The Second Brain of acme-shop as an atom in the Neon design, one wheel step closer: every
    // glowing dot is a file or a note, the pulses run to the files the working sessions change.
    // Neon is a dark stage of its own in both themes.
    name: "second-brain",
    file: "hangar-second-brain",
    maxBytes: 300 * KB,
    colorStep: 3,
    layout: { ...SINGLE, sidebarWidth: 340 },
    settings: { brainShape: "atom", brainDesign: "neon", rowLines: 3 },
    steps: [
      {
        run: click(".sidebar-brain"),
        ready: `document.querySelector(".brain-canvas") !== null && document.querySelector(".brain-search:not(:disabled)") !== null`,
      },
      {
        run: `(() => {
          const canvas = document.querySelector(".brain-canvas");
          const box = canvas.getBoundingClientRect();
          return canvas.dispatchEvent(new WheelEvent("wheel", {
            deltaY: -120, bubbles: true, cancelable: true,
            clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
          })) || true;
        })()`,
        ready: "true",
      },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // Work states: a click on "Checkout release" in "Recently opened" brought its three sessions
    // back, each in its pane and linked again, and the confirmation says so. The list below keeps
    // the other work states and the single sessions.
    name: "work-states",
    file: "hangar-work-states",
    maxBytes: 300 * KB,
    layout: { snapLayout: "single", closedGroups: ["newSession"], sidebarWidth: 400 },
    settings: { rowLines: 2 },
    boot: (version) => `(document.querySelectorAll(".session").length === 1 &&
      (document.querySelector(".brand-version")?.textContent ?? "").includes(${JSON.stringify(version)}))`,
    settled: shows(".work-state-row", "Checkout release"),
    steps: [
      { ready: shows(".split-view, .pane, main", "localhost") },
      {
        run: click(".work-state-row .recent-open", "Checkout release"),
        ready: `(document.querySelectorAll(".session").length === 4 && ${shows(".start-hint", "Checkout release")})`,
      },
      {
        ready: `(${working(2)} && ${shows(".session", "gemini")} === false && ${shows(".session", "Order e-mails")})`,
      },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // "Add model ..." in the model menu: GGUF models on Hugging Face for Ollama, the first one
    // opened with the traffic light of each variant, the next one with its recommended variant.
    name: "local-models",
    file: "hangar-local-models",
    maxBytes: 300 * KB,
    layout: { snapLayout: "single", closedGroups: ["recentlyOpened"] },
    storage: { "hangar.dialogSize.hf-dialog": { width: 860, height: 800 } },
    steps: [
      { ready: shows('.profile-row[data-program="claude"]') },
      { run: modelFlyout("claude"), ready: shows(".menu-item", "Add model") },
      { run: click(".menu-item", "Add model"), ready: shows(".hf-dialog", "Qwen3-Coder-30B") },
      {
        run: typeInto(".hf-dialog input[type=search]", "qwen3 coder"),
        ready: `(${shows(".hf-heading", "qwen3 coder")} && document.querySelectorAll(".hf-card .hf-summary").length >= 2)`,
      },
      { run: click(".hf-toggle"), ready: shows(".hf-table", "Q4_K_M") },
      { run: click(".hf-variants .link-button"), ready: shows(".hf-table", "Too big") },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // Settings > Providers: the five local model servers, one card each with its state, address
    // and optional key; LM Studio runs without its server, which Hangar starts.
    name: "local-servers",
    file: "hangar-local-servers",
    maxBytes: 300 * KB,
    layout: SINGLE,
    storage: { "hangar.settingsDialogSize": { width: 1080, height: 792 } },
    steps: [
      ...openSettings("providers"),
      { ready: `document.querySelectorAll(".server-card").length === 5` },
      {
        run: `(document.querySelector(".server-card:last-of-type").scrollIntoView({ block: "end" }), true)`,
        ready: "true",
      },
      { run: BLUR, ready: "true" },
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
    storage: { "hangar.settingsDialogSize": { width: 1080, height: 800 } },
    steps: [
      ...openSettings("appearance"),
      { ready: `document.querySelectorAll(".appearance-option").length === 13` },
      { run: BLUR, ready: "true" },
    ],
  },
  {
    // Settings > Skills: the skills on this computer in two groups of the person's own, one line
    // each with the agents that read it and one switch.
    name: "skills",
    file: "hangar-skills",
    maxBytes: 300 * KB,
    layout: SINGLE,
    steps: [
      ...openSettings("skills"),
      { ready: shows(".settings-panel", "code-review") },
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
