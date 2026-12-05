// Whether this window can draw the second brain at all (ADR 0040): it needs WebGL2. Asked once,
// with a throwaway canvas whose context is given back at once, so the buttons and the minimap
// are only offered where the brain can show ("only offer what works").

/** The one thing the probe does with its context: give it back. */
export interface ProbeContext {
  getExtension(name: "WEBGL_lose_context"): { loseContext(): void } | null;
}

/** Creates a context to probe; a parameter so tests need no WebGL. */
export type ContextProbe = () => ProbeContext | null;

function browserProbe(): ProbeContext | null {
  if (typeof document === "undefined") return null;
  try {
    return document.createElement("canvas").getContext("webgl2");
  } catch {
    return null;
  }
}

let known: boolean | null = null;

/** Whether WebGL2 is there; the answer is kept for the window's life. */
export function webgl2Available(probe: ContextProbe = browserProbe): boolean {
  if (known !== null) return known;
  const context = probe();
  known = context !== null;
  // The probe's context would count against the browser's limit until collected.
  context?.getExtension("WEBGL_lose_context")?.loseContext();
  return known;
}

/** Forgets the answer (tests). */
export function resetWebgl2Probe(): void {
  known = null;
}
