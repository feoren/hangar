import { afterEach, describe, expect, it } from "vitest";

import {
  isSoftwareRenderer,
  resetRendererProbe,
  softwareRendering,
  type RendererContext,
} from "./renderer";

const RENDERER = 0x1f01;
const UNMASKED = 0x9246;

/** A fake context naming `unmasked` through the debug extension (if given) and `plain` otherwise. */
function context(
  plain: unknown,
  unmasked?: unknown,
): { context: RendererContext; lost: () => number } {
  let lost = 0;
  function getExtension(
    name: "WEBGL_debug_renderer_info",
  ): { UNMASKED_RENDERER_WEBGL: number } | null;
  function getExtension(name: "WEBGL_lose_context"): { loseContext(): void } | null;
  function getExtension(
    name: string,
  ): { UNMASKED_RENDERER_WEBGL: number } | { loseContext(): void } | null {
    if (name === "WEBGL_debug_renderer_info") {
      return unmasked === undefined ? null : { UNMASKED_RENDERER_WEBGL: UNMASKED };
    }
    return {
      loseContext: () => {
        lost += 1;
      },
    };
  }
  const fake: RendererContext = {
    RENDERER,
    getParameter: (name: number): unknown => (name === UNMASKED ? unmasked : plain),
    getExtension,
  };
  return { context: fake, lost: () => lost };
}

afterEach(() => {
  resetRendererProbe();
});

describe("isSoftwareRenderer", () => {
  it("knows the software rasterizers", () => {
    for (const name of [
      "llvmpipe (LLVM 17.0.6, 256 bits)",
      "Mesa softpipe",
      "Software Rasterizer",
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)",
      "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)",
    ]) {
      expect(isSoftwareRenderer(name), name).toBe(true);
    }
  });

  it("takes graphics processors for what they are", () => {
    for (const name of [
      "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)",
      "Mesa Intel(R) UHD Graphics 620 (KBL GT2)",
      "AMD Radeon RX 7800 XT (radeonsi, navi32, LLVM 17.0.6)",
      "virgl (Mesa)",
      "Apple M2",
      "WebKit WebGL",
      "",
    ]) {
      expect(isSoftwareRenderer(name), name).toBe(false);
    }
  });
});

describe("softwareRendering", () => {
  it("reads the unmasked name, asks once and gives the context back", () => {
    const fake = context("WebKit WebGL", "llvmpipe (LLVM 17.0.6, 256 bits)");
    let asked = 0;
    const probe = () => {
      asked += 1;
      return fake.context;
    };
    expect(softwareRendering(probe)).toBe(true);
    expect(softwareRendering(probe)).toBe(true);
    expect(asked).toBe(1);
    expect(fake.lost()).toBe(1);
  });

  it("falls back to the plain name without the debug extension", () => {
    expect(softwareRendering(() => context("llvmpipe").context)).toBe(true);
    resetRendererProbe();
    expect(softwareRendering(() => context("WebKit WebGL").context)).toBe(false);
  });

  it("takes a graphics processor as one", () => {
    expect(softwareRendering(() => context("WebKit WebGL", "Apple M2").context)).toBe(false);
  });

  it("says no without any WebGL context or a readable name", () => {
    expect(softwareRendering(() => null)).toBe(false);
    resetRendererProbe();
    expect(softwareRendering(() => context(null, null).context)).toBe(false);
  });
});
