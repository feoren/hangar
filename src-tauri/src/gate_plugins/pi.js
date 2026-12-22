
// Pi and Oh My Pi load this file with `-e`: a `tool_call` handler that can block a write or edit
// before it runs. Every error is caught here, because a throwing handler blocks the tool in Pi;
// a call that may run a shell command is then blocked with a reason, an edit goes ahead.
// Oh My Pi's `edit` carries its files in `input` in most modes: the patch of apply_patch, or the
// section headers of the others (measured with 19.8.8,
// docs/wiki/pages/syntheses/agent-gate-adapters.md).
const EDIT_TOOLS = {
  write: { tool: "Write", patchKeys: [] },
  edit: { tool: "Edit", patchKeys: ["input"] },
  ast_edit: { tool: "Edit", patchKeys: [] },
};

// Pi's shell tools and the dialect Hangar reads each in; both take `input.command` (Pi 1.5.2
// `dist/core/tools/bash.js` and `powershell.js`, docs/wiki/pages/sources/shell-tool-input-shapes.md).
const SHELL_TOOLS = { bash: "Bash", powershell: "PowerShell" };

// The files of Oh My Pi's `edit` that sit in no path field: `@@:open <path>` (sloppy, its
// default), `*** Edit File: <path>` (the older form), `# <path>` sections (magic) and the target
// of a rename (patch). Its hashline mode names `path` and `paths` itself. `false` when a heading
// names a file the gate cannot read.
function addOmpPaths(paths, input) {
  if (Array.isArray(input?.edits)) {
    for (const entry of input.edits) addPath(paths, entry?.rename);
  }
  const text = input?.input;
  if (typeof text !== "string") return true;
  let readable = true;
  const headings = !text.startsWith("@@:") && !text.includes("*** Begin Patch");
  for (const line of text.split("\n")) {
    let named;
    const edit = /^\*{3}[ \t]+Edit[ \t]+File:/i.exec(line);
    if (line.startsWith("@@:open")) named = line.slice(7).trim();
    else if (edit !== null) {
      named = line.slice(edit[0].length).trim();
    } else if (headings && line.startsWith("# ")) named = line.slice(2).trim();
    else continue;
    // A trailing "all" belongs to the heading or to the name: both are asked about.
    const names = [named];
    const short = named.replace(/\s+all$/i, "");
    if (short !== named) names.push(short);
    for (let name of names) {
      if (name.startsWith('"')) {
        try {
          name = JSON.parse(name);
        } catch {
          // With the "all" still on it, the quoted name does not parse; without, it does.
          if (names.length > 1 && name === named) continue;
          readable = false;
          continue;
        }
      }
      if (typeof name !== "string" || name === "") readable = false;
      else addPath(paths, name);
    }
  }
  return readable;
}

// An `edit` whose files the gate cannot find is not let through unchecked: a mode it does not
// know would otherwise change files past it.
const UNKNOWN_EDIT =
  "Hangar: the gate finds no file in this edit, so it cannot check it. Name the file as the edit tool documents it, or use `write`.";

export default function hangarGate(pi) {
  pi.on("tool_call", async (event, ctx) => {
    try {
      const cwd = typeof ctx?.cwd === "string" ? ctx.cwd : process.cwd();
      let verdict;
      const shell = commandTool(SHELL_TOOLS, EDIT_TOOLS, event?.toolName, event?.input);
      if (shell !== undefined) {
        verdict = await decideCommand(shell, event.input?.command, cwd, ctx?.signal);
      } else {
        const spec = lookup(EDIT_TOOLS, event?.toolName);
        if (spec === undefined) return undefined;
        const paths = editPaths(event.input, spec);
        const readable = event.toolName !== "edit" || addOmpPaths(paths, event.input);
        if (!readable || paths.length === 0) return { block: true, reason: UNKNOWN_EDIT };
        verdict = await decideEdit(spec.tool, paths, cwd, ctx?.signal, piPath);
      }
      if (verdict.kind === "aborted") {
        return { block: true, reason: "Hangar: the tool call was cancelled." };
      }
      if (verdict.kind === "ask" && ctx?.hasUI) {
        const go = await ctx.ui.confirm("Hangar", verdict.reason);
        return go ? undefined : { block: true, reason: verdict.reason };
      }
      if (verdict.kind === "deny" || verdict.kind === "ask") {
        return { block: true, reason: verdict.reason };
      }
      if (verdict.notes.length > 0 && ctx?.hasUI) {
        ctx.ui.notify("Hangar gate: " + verdict.notes[0] + "; the tool call goes ahead", "warning");
      }
      return undefined;
    } catch {
      return failsClosed(SHELL_TOOLS, EDIT_TOOLS, event?.toolName, event?.input)
        ? { block: true, reason: UNCHECKED_COMMAND }
        : undefined;
    }
  });
}
