// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import { accentColors, applyAppearance, surfaces } from "./appearance";

describe("putting an appearance on the document", () => {
  const root = document.documentElement;

  afterEach(() => {
    root.removeAttribute("style");
    for (const name of ["data-theme", "data-appearance"]) root.removeAttribute(name);
  });

  it("sets the mode, the names and the tokens", () => {
    applyAppearance("paper", "green");
    expect(root.dataset.theme).toBe("light");
    expect(root.dataset.appearance).toBe("paper");
    // The accent lives in the tokens alone; no rule reads it from an attribute.
    expect(root.dataset.accent).toBeUndefined();
    expect(root.style.colorScheme).toBe("light");
    expect(root.style.getPropertyValue("--bg")).toBe(surfaces("paper").bg);
    expect(root.style.getPropertyValue("--accent")).toBe(accentColors("paper", "green").accent);
  });

  it("clears what the previous appearance set beyond the surfaces", () => {
    applyAppearance("fog", "blue");
    expect(root.style.getPropertyValue("--ok")).not.toBe("");
    applyAppearance("light", "blue");
    expect(root.style.getPropertyValue("--ok")).toBe("");
    expect(root.dataset.theme).toBe("light");
    applyAppearance("contrast", "pink");
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
    expect(root.style.getPropertyValue("--on-primary")).toBe("#000000");
  });
});
