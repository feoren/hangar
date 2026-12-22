import { describe, expect, it } from "vitest";

import { createTranslator } from "./i18n";
import { qualityLabel, quantBits, quantQuality, repoParts } from "./modelVariants";

describe("quantBits", () => {
  it("reads the bits a quantization's name states", () => {
    expect(
      ["Q8_0", "Q6_K", "Q5_K_M", "Q4_K_M", "Q4_0", "IQ4_XS", "Q3_K_L", "IQ2_XXS", "TQ1_0"].map(
        quantBits,
      ),
    ).toEqual([8, 6, 5, 4, 4, 4, 3, 2, 1]);
  });

  it("knows the formats named in letters and ignores Unsloth's prefix and the case", () => {
    expect(
      ["BF16", "F16", "F32", "MXFP4", "UD-Q4_K_XL", "ud-iq1_m", "q8_0"].map(quantBits),
    ).toEqual([16, 16, 32, 4, 4, 1, 8]);
  });

  it("says nothing for a name without bits", () => {
    expect(["GGUF", "Q", "QX_1", "", "Q0_0", "Q99"].map(quantBits)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("quantQuality", () => {
  it("maps the bits to four steps", () => {
    expect(
      ["BF16", "Q8_0", "Q6_K", "Q5_K_S", "Q4_K_M", "IQ3_XXS", "Q2_K", "x"].map(quantQuality),
    ).toEqual(["best", "best", "veryGood", "veryGood", "good", "small", "small", null]);
  });

  it("words the step for people, and nothing when it is not known", () => {
    const t = createTranslator("en");
    expect(qualityLabel("Q8_0", t)).toBe("best quality");
    expect(qualityLabel("Q6_K", t)).toBe("very good quality");
    expect(qualityLabel("Q4_K_M", t)).toBe("good quality");
    expect(qualityLabel("Q2_K", t)).toBe("small, weaker");
    expect(qualityLabel("weird", t)).toBe("");
    expect(qualityLabel("Q4_K_M", createTranslator("de"))).toBe("gute Qualität");
  });
});

describe("repoParts", () => {
  it("splits maker and name", () => {
    expect(repoParts("unsloth/Qwen3-8B-GGUF")).toEqual({ owner: "unsloth", name: "Qwen3-8B-GGUF" });
    expect(repoParts("plain")).toEqual({ owner: "", name: "plain" });
  });
});
