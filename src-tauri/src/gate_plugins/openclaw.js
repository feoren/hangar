
// OpenClaw loads this plugin from the session's own folder, named by the configuration overlay
// Hangar writes there: a `before_tool_call` handler that can block a write or edit before it
// runs. Its tools name paths relative to the folder it was started in, which Hangar also sets as
// the agent's working folder. OpenClaw blocks a call whose handler fails or takes too long.
import { fileURLToPath } from "node:url";

const EDIT_TOOLS = {
  write: { tool: "Write", patchKeys: [] },
  edit: { tool: "Edit", patchKeys: [] },
  apply_patch: { tool: "Edit", patchKeys: ["input", "patch"] },
};

const SHELL_TOOLS = { exec: "Shell" };

// OpenClaw's longest handler time (600 s), and the time a whole call may wait below it.
const HANDLER_MS = 600000;
const HANGAR_MS = 570000;

const UNKNOWN_EDIT =
  "Hangar: the gate finds no file in this edit, so it cannot check it. Name the file as the edit tool documents it, or use `write`.";

// OpenClaw's own repairs of a path a model garbled, before its write and edit tools use it
// (2026.12.17 `normalizeFileToolPathParam`).
function corrected(named) {
  return named
    .replace(/<\/arg_value>>+$/, "")
    .replace(
      /\.(doc|ppt|xls)(?:odex|codex|xodex|xcodex)$/i,
      (_, family) => "." + family.toLowerCase() + "x",
    );
}

// Every file OpenClaw may mean by a name: as it stands and as it repairs it.
function openclawPaths(named) {
  return [...new Set([named, corrected(named)].flatMap(readings))];
}

// The files OpenClaw's write and edit tools may mean by a name (2026.12.17
// `resolveLocalPathToCwd`): a drive written as `/c/`, `/mnt/c/` or `/cygdrive/c/` on Windows, a
// leading "@" dropped, `file://` URLs, "~" for the home folder. A name with "@" is also asked as
// it stands, which OpenClaw takes when such a file exists.
function readings(named) {
  let path = named;
  if (process.platform === "win32") {
    path = path.replace(
      /^(@?)\/(?:(?:cygdrive|mnt)\/)?([a-z])(?:\/|$)(.*)$/i,
      (_, at, drive, rest) => at + drive.toUpperCase() + ":\\" + rest.replaceAll("/", "\\"),
    );
  }
  if (path.startsWith("@")) path = path.slice(1);
  if (path.startsWith("@")) path = "./" + path;
  if (path.startsWith("file://")) {
    try {
      path = fileURLToPath(path);
    } catch {
      // Not a URL this system reads: asked as it stands.
    }
  }
  const paths = [path];
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) {
    const homes = [...new Set([process.env.HOME, process.env.USERPROFILE, homedir()])];
    paths.splice(0, 1, ...homes.filter(Boolean).map((home) => home + path.slice(1)));
  }
  if (named.startsWith("@")) paths.push("./" + named);
  return paths;
}

async function beforeToolCall(event) {
  const name = event?.toolName;
  const input = event?.params;
  try {
    const cwd = process.cwd();
    let verdict;
    const shell = commandTool(SHELL_TOOLS, EDIT_TOOLS, name, input);
    if (shell !== undefined) {
      verdict = await decideCommand(shell, input?.command, cwd, undefined, HANGAR_MS);
    } else {
      const spec = lookup(EDIT_TOOLS, name);
      if (spec === undefined) return undefined;
      const paths = editPaths(input, spec);
      if (Array.isArray(event.derivedPaths)) {
        for (const path of event.derivedPaths) addPath(paths, path);
      }
      if (paths.length === 0) return { block: true, blockReason: UNKNOWN_EDIT };
      verdict = await decideEdit(spec.tool, paths, cwd, undefined, openclawPaths, HANGAR_MS);
    }
    if (verdict.kind === "allow") return undefined;
    return { block: true, blockReason: verdict.reason ?? "Hangar: the tool call was cancelled." };
  } catch {
    return failsClosed(SHELL_TOOLS, EDIT_TOOLS, name, input)
      ? { block: true, blockReason: UNCHECKED_COMMAND }
      : undefined;
  }
}

export default {
  id: "hangar-gate",
  name: "Hangar gate",
  register(api) {
    api.on("before_tool_call", beforeToolCall, { timeoutMs: HANDLER_MS });
  },
};
