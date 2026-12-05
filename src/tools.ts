// Whether git and Node.js are installed (Rust: `Availability` in tools.rs). The window hides what
// needs a missing program instead of showing the raw error of the failed call.

export type ToolState = "available" | "missing";

export interface ToolAvailability {
  git: ToolState;
  node: ToolState;
}

function stateOf(value: unknown, name: string): ToolState | null {
  const found: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
  return found === "available" || found === "missing" ? found : null;
}

/** Checks the backend's answer; `null` when it does not have the expected shape. */
export function parseToolAvailability(value: unknown): ToolAvailability | null {
  const git = stateOf(value, "git");
  const node = stateOf(value, "node");
  return git === null || node === null ? null : { git, node };
}

/**
 * Whether git is known to be missing. Only a definite answer hides anything: while the answer is
 * pending (or could not be read) the window shows its git areas as before.
 */
export function gitMissing(tools: ToolAvailability | null): boolean {
  return tools !== null && tools.git === "missing";
}

/** Whether something is missing, so a later look is worth it. */
export function somethingMissing(tools: ToolAvailability | null): boolean {
  return tools !== null && (tools.git === "missing" || tools.node === "missing");
}
