// Whether the window is drawn without a graphics processor: a virtual machine without 3D
// acceleration, a missing driver or a remote session. There every animation frame is painted by
// the processor, so the looping animations cost whole cores (measured: 1.5 to 2 cores at rest on
// Linux, 2 % without them). Hangar then saves energy as on battery (power.ts). Asked once, with a
// throwaway WebGL context whose renderer name tells a software rasterizer from a GPU where the
// engine gives it (WebView2). WebKitGTK masks it as "Apple GPU"; there the backend reads the
// graphics drivers instead (src-tauri/src/graphics.rs).

/** Renderer names of the software rasterizers WebKitGTK, WebView2 and WKWebView fall back to. */
const SOFTWARE_RENDERER = /llvmpipe|softpipe|swrast|swiftshader|software|basic render driver/i;

/** Whether a WebGL renderer name belongs to a software rasterizer. */
export function isSoftwareRenderer(name: string): boolean {
  return SOFTWARE_RENDERER.test(name);
}

/** What the probe needs from a WebGL context. */
export interface RendererContext {
  readonly RENDERER: number;
  getParameter(name: number): unknown;
  getExtension(name: "WEBGL_debug_renderer_info"): { UNMASKED_RENDERER_WEBGL: number } | null;
  getExtension(name: "WEBGL_lose_context"): { loseContext(): void } | null;
}

/** Creates a context to probe; a parameter so tests need no WebGL. */
export type RendererProbe = () => RendererContext | null;

function browserProbe(): RendererContext | null {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    return canvas.getContext("webgl2") ?? canvas.getContext("webgl");
  } catch {
    return null;
  }
}

/**
 * The renderer's name: the unmasked one where the engine tells it, the plain one otherwise (some
 * engines name the rasterizer there too). Empty where neither is a string.
 */
function rendererName(context: RendererContext): string {
  const info = context.getExtension("WEBGL_debug_renderer_info");
  const unmasked: unknown = info ? context.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
  if (typeof unmasked === "string" && unmasked !== "") return unmasked;
  const plain: unknown = context.getParameter(context.RENDERER);
  return typeof plain === "string" ? plain : "";
}

let known: boolean | null = null;

/**
 * Whether the window is drawn by a software rasterizer; kept for the window's life. Without any
 * WebGL context the answer is no: the engine gives no name to go by, and a wrong yes would still
 * a machine that draws fine.
 */
export function softwareRendering(probe: RendererProbe = browserProbe): boolean {
  if (known !== null) return known;
  const context = probe();
  known = context !== null && isSoftwareRenderer(rendererName(context));
  // The probe's context would count against the engine's limit until collected.
  context?.getExtension("WEBGL_lose_context")?.loseContext();
  return known;
}

/** Forgets the answer (tests). */
export function resetRendererProbe(): void {
  known = null;
}
