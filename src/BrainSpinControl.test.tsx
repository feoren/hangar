// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { BrainSpinControl } from "./BrainSpinControl";
import { t as translate } from "./i18n";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

function show(on: boolean) {
  const host = document.createElement("div");
  const calls = { onToggle: vi.fn(), onSpeed: vi.fn() };
  act(() => {
    createRoot(host).render(<BrainSpinControl on={on} speed={150} {...calls} />);
  });
  const button = host.querySelector("button");
  if (button === null) throw new Error("no button");
  return { button, slider: host.querySelector("input"), ...calls };
}

describe("the turning's controls", () => {
  it("offers to stop, and the speed, while the brain turns", () => {
    const { button, slider, onToggle } = show(true);
    expect(button.getAttribute("aria-label")).toBe(translate("brain.spinStop"));
    expect(slider?.value).toBe("150");
    expect(slider?.getAttribute("aria-label")).toBe(translate("brain.spinSpeed"));
    expect(slider?.getAttribute("aria-valuetext")).toContain("150");
    act(() => {
      button.click();
    });
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("offers to go on, and no speed, while it stands still", () => {
    const { button, slider, onToggle } = show(false);
    expect(button.getAttribute("aria-label")).toBe(translate("brain.spinStart"));
    expect(slider).toBeNull();
    act(() => {
      button.click();
    });
    expect(onToggle).toHaveBeenCalledWith(true);
  });
});
