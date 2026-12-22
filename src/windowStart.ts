// Starting a window (main.tsx): its view waits for the texts it shows.

import type { ComponentType } from "react";

/**
 * A lazily loaded view that is ready only once the texts are, so its first frame never shows
 * another language or key names. Both load side by side.
 */
export async function withTexts<Module>(
  texts: Promise<void>,
  view: Promise<Module>,
  pick: (module: Module) => ComponentType,
): Promise<{ default: ComponentType }> {
  const [module] = await Promise.all([view, texts]);
  return { default: pick(module) };
}
