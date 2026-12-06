// Finds a Chromium based browser (Edge, Chrome, Chromium) and drives it headless over the Chrome
// DevTools Protocol through a pipe pair (--remote-debugging-pipe), not a TCP port. No dependencies.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/** Candidate executables per platform, in order of preference. */
function candidates() {
  if (process.platform === "win32") {
    const roots = [
      process.env["PROGRAMFILES(X86)"],
      process.env.PROGRAMFILES,
      process.env.LOCALAPPDATA,
    ].filter((root) => typeof root === "string" && root !== "");
    const relative = [
      "Microsoft/Edge/Application/msedge.exe",
      "Google/Chrome/Application/chrome.exe",
      "Chromium/Application/chrome.exe",
    ];
    return relative.flatMap((rel) => roots.map((root) => path.join(root, rel)));
  }
  if (process.platform === "darwin") {
    const apps = [
      "Google Chrome.app/Contents/MacOS/Google Chrome",
      "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "Chromium.app/Contents/MacOS/Chromium",
    ];
    const home = process.env.HOME ?? "";
    return apps.flatMap((app) => [
      path.join("/Applications", app),
      path.join(home, "Applications", app),
    ]);
  }
  return ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]
    .map(onPath)
    .filter((found) => found !== null);
}

/** Absolute path of a program on PATH, or null. */
function onPath(name) {
  const result = spawnSync("which", [name], { encoding: "utf8" });
  const found = result.status === 0 ? result.stdout.trim() : "";
  return found === "" ? null : found;
}

/**
 * The browser executable: `README_SHOTS_BROWSER` if set, otherwise the first installed candidate.
 * Throws with a clear message if none is found.
 */
export function findBrowser() {
  const override = process.env.README_SHOTS_BROWSER;
  if (override) {
    if (!existsSync(override))
      throw new Error(`README_SHOTS_BROWSER points to ${override}, which does not exist.`);
    return override;
  }
  const found = candidates().find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(
      "No Chromium based browser found (Microsoft Edge, Google Chrome or Chromium). " +
        "Install one or set README_SHOTS_BROWSER to its executable.",
    );
  }
  return found;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `check` returns a truthy value, polling every `interval` ms. */
export async function waitFor(
  check,
  { timeout = 20_000, interval = 100, what = "condition" } = {},
) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(interval);
  }
}

/**
 * Splits the browser's output on NUL, the end of every message of --remote-debugging-pipe.
 * Returns the complete messages (as text) and the unfinished rest to prepend to the next chunk.
 */
export function splitMessages(rest, chunk) {
  let buffer = Buffer.concat([rest, chunk]);
  const messages = [];
  for (let end = buffer.indexOf(0); end !== -1; end = buffer.indexOf(0)) {
    if (end > 0) messages.push(buffer.subarray(0, end).toString("utf8"));
    buffer = buffer.subarray(end + 1);
  }
  return { messages, rest: buffer };
}

/**
 * The command line of the browser. The DevTools protocol runs over two inherited pipes
 * (--remote-debugging-pipe) instead of a TCP port, so no other program on the machine can reach
 * the browser while it runs.
 */
export function browserArguments(profileDir) {
  return [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-gpu",
    "--hide-scrollbars",
    "--mute-audio",
    "--force-color-profile=srgb",
    // English dates and weeks in the shots, whatever the machine's language.
    "--lang=en-US",
    "about:blank",
  ];
}

/** stdio of the browser: nothing on 0 to 2, then the pipes the browser reads (3) and writes (4). */
export const BROWSER_STDIO = ["ignore", "ignore", "ignore", "pipe", "pipe"];

/**
 * Minimal CDP connection over the pipe pair: `input` is what the browser reads, `output` what it
 * writes. Messages are JSON, each ended by NUL. Page commands go through a flattened session
 * (`session(id)`), the browser's own through `send`.
 */
export function connectPipe(input, output) {
  let nextId = 0;
  let rest = Buffer.alloc(0);
  let closed = false;
  const pending = new Map();
  const listeners = new Map();
  const key = (method, sessionId) => `${sessionId ?? ""}|${method}`;

  output.on("data", (chunk) => {
    const split = splitMessages(rest, chunk);
    rest = split.rest;
    for (const text of split.messages) {
      const data = JSON.parse(text);
      if (data.id !== undefined && pending.has(data.id)) {
        const { resolve, reject } = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) reject(new Error(`${data.error.message} (${data.error.code})`));
        else resolve(data.result);
      } else if (data.method) {
        for (const listener of listeners.get(key(data.method, data.sessionId)) ?? [])
          listener(data.params);
      }
    }
  });
  const end = () => {
    closed = true;
    for (const { reject } of pending.values()) reject(new Error("The browser closed the pipe."));
    pending.clear();
  };
  output.on("close", end);
  output.on("error", end);
  input.on("error", () => undefined);

  const send = (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error("The browser closed the pipe."));
        return;
      }
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  const on = (method, listener, sessionId = undefined) => {
    const name = key(method, sessionId);
    listeners.set(name, [...(listeners.get(name) ?? []), listener]);
  };
  return {
    send,
    on,
    session(sessionId) {
      return {
        send: (method, params = {}) => send(method, params, sessionId),
        on: (method, listener) => {
          on(method, listener, sessionId);
        },
        once(method) {
          return new Promise((resolve) => {
            const name = key(method, sessionId);
            const listener = (params) => {
              const list = listeners.get(name) ?? [];
              list.splice(list.indexOf(listener), 1);
              resolve(params);
            };
            on(method, listener, sessionId);
          });
        },
      };
    },
  };
}

/**
 * Starts the browser headless with its own profile in `profileDir` (never the user's profile) and
 * returns a driver for its first page.
 */
export async function launchBrowser(executable, profileDir) {
  const proc = spawn(executable, browserArguments(profileDir), { stdio: BROWSER_STDIO });
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  proc.once("error", () => undefined);

  const root = connectPipe(proc.stdio[3], proc.stdio[4]);
  const page = await waitFor(
    async () => {
      const { targetInfos } = await root.send("Target.getTargets");
      return targetInfos.find((target) => target.type === "page") ?? null;
    },
    { what: "the browser's first page" },
  );
  const { sessionId } = await root.send("Target.attachToTarget", {
    targetId: page.targetId,
    flatten: true,
  });
  const cdp = root.session(sessionId);
  const logs = [];
  cdp.on("Runtime.consoleAPICalled", (params) => {
    logs.push(`${params.type}: ${params.args.map((a) => a.value ?? a.description).join(" ")}`);
  });
  cdp.on("Runtime.exceptionThrown", (params) => {
    const details = params.exceptionDetails;
    logs.push(`exception: ${details.exception?.description ?? details.text}`);
  });
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  return {
    logs,
    send: cdp.send,
    async goto(url) {
      const loaded = cdp.once("Page.loadEventFired");
      await cdp.send("Page.navigate", { url });
      await loaded;
    },
    // Runs an expression in the page (Runtime.evaluate) and returns its JSON value.
    async evaluate(expression) {
      const result = await cdp.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(
          `Page script failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`,
        );
      }
      return result.result.value;
    },
    async screenshot() {
      const result = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      return Buffer.from(result.data, "base64");
    },
    /** Asks the browser to quit, kills it if it does not, and waits until it is gone. */
    async close() {
      await root.send("Browser.close").catch(() => undefined);
      if (proc.exitCode === null) {
        const quit = await Promise.race([exited.then(() => true), sleep(5000).then(() => false)]);
        if (!quit) {
          proc.kill();
          await exited;
        }
      }
    },
  };
}

export { sleep };
