import { describe, expect, it } from "vitest";

import { createTranslator } from "./i18n";
import {
  formatDownloads,
  formatRemaining,
  formatSize,
  hubErrorText,
  installFor,
  isActive,
  parseHfPage,
  parseHfVariants,
  parseHubError,
  parseInstallView,
  parseInstallViews,
  percentDone,
  progressText,
  splitVariants,
  validRepo,
  type HfVariant,
  type InstallView,
} from "./modelHub";

const t = createTranslator("en");
const GIB = 1024 ** 3;

function variant(quant: string, level: HfVariant["fit"]["level"], gib = 4): HfVariant {
  return { quant, size: gib * GIB, files: 1, fit: { level }, recommended: false };
}

function view(patch: Partial<InstallView> = {}): InstallView {
  return {
    job: 1,
    server: "ollama",
    repo: "a/b",
    quant: "Q4_K_M",
    phase: "downloading",
    done: 0,
    total: 0,
    already: false,
    ...patch,
  };
}

describe("validRepo", () => {
  it("takes owner/name from a strict set of characters", () => {
    expect(validRepo("unsloth/Qwen3-8B-GGUF")).toBe(true);
    for (const bad of ["", "a", "a/b/c", "../x", "a/..", "a b/c", "a/b?x", "-a/b", 5, null]) {
      expect(validRepo(bad)).toBe(false);
    }
  });
});

describe("parseHubError", () => {
  it("reads the backend's code, and treats anything else as a plain failure", () => {
    expect(parseHubError({ code: "diskFull" })).toEqual({ code: "diskFull" });
    expect(parseHubError({ code: "failed", message: " boom " })).toEqual({
      code: "failed",
      message: "boom",
    });
    expect(parseHubError({ code: "teleport" })).toEqual({ code: "failed" });
    expect(parseHubError("some string")).toEqual({ code: "failed" });
    expect(parseHubError(null)).toEqual({ code: "failed" });
  });

  it("words every case for the person", () => {
    expect(hubErrorText({ code: "offline" }, "Ollama", t)).toMatch(/internet connection/);
    expect(hubErrorText({ code: "rateLimited" }, "Ollama", t)).toMatch(/Wait a few minutes/);
    expect(hubErrorText({ code: "serverGone" }, "LM Studio", t)).toMatch(/^LM Studio is not/);
    expect(hubErrorText({ code: "stalled" }, "LM Studio", t)).toMatch(
      /^LM Studio has not downloaded/,
    );
    expect(hubErrorText({ code: "diskFull" }, "Ollama", t)).toMatch(/not enough space/);
    expect(hubErrorText({ code: "tooOld" }, "Ollama", t)).toMatch(/Update Ollama/);
    expect(hubErrorText({ code: "gated" }, "Ollama", t)).toMatch(/gated/);
    expect(parseHubError({ code: "keyRefused" })).toEqual({ code: "keyRefused" });
    expect(hubErrorText({ code: "keyRefused" }, "Ollama", t)).toBe(
      "Ollama wants a key or refuses yours. Enter it in Settings under Providers.",
    );
    expect(hubErrorText({ code: "failed", message: "x" }, "Ollama", t)).toBe(
      "That did not work. Ollama says: x",
    );
    expect(hubErrorText({ code: "failed" }, "Ollama", t)).toBe("That did not work. Try again.");
  });
});

describe("parseHfPage", () => {
  it("keeps valid repos, treats a repo not shown as open as gated and bounds the cursor", () => {
    const page = parseHfPage({
      items: [
        { id: "a/b", downloads: 12, gated: false, license: "mit" },
        { id: "c/d", downloads: -5, gated: "manual" },
        { id: "bad id", downloads: 1, gated: false },
        { id: "e/f" },
        "junk",
      ],
      next: "abc=",
    });
    expect(page).toEqual({
      items: [
        { id: "a/b", downloads: 12, gated: false, license: "mit" },
        { id: "c/d", downloads: 0, gated: true },
        { id: "e/f", downloads: 0, gated: true },
      ],
      next: "abc=",
    });
    expect(parseHfPage({ items: [], next: "a&b" })).toEqual({ items: [] });
    expect(parseHfPage({})).toBeNull();
    expect(parseHfPage([])).toBeNull();
  });
});

describe("parseHfVariants", () => {
  it("checks every variant and keeps the backend's light", () => {
    const parsed = parseHfVariants({
      repo: "a/b",
      gated: false,
      license: "apache-2.0",
      variants: [
        {
          quant: "Q4_K_M",
          size: 4 * GIB,
          files: 2,
          fit: { level: "green", need: 5 * GIB, vram: 12 * GIB, ram: 32 * GIB },
          recommended: true,
        },
        { quant: "Q4_K_M", size: 1, files: 1 },
        { quant: "bad quant", size: 1, files: 1 },
        { quant: "Q2_K", size: 0, files: 1 },
        { quant: "Q8_0", size: 9 * GIB },
      ],
    });
    expect(parsed?.variants.map((v) => [v.quant, v.recommended, v.fit.level, v.files])).toEqual([
      ["Q4_K_M", true, "green", 2],
      ["Q8_0", false, "unknown", 1],
    ]);
    expect(parsed?.license).toBe("apache-2.0");
    expect(parsed?.multiFile).toBe(0);
    expect(
      parseHfVariants({ repo: "a/b", gated: false, variants: [], multiFile: 2 })?.multiFile,
    ).toBe(2);
    expect(parseHfVariants({ repo: "../x", variants: [] })).toBeNull();
    expect(parseHfVariants({ repo: "a/b" })).toBeNull();
  });
});

describe("splitVariants", () => {
  it("holds back the variants too big for this PC", () => {
    const split = splitVariants([
      variant("Q8_0", "green"),
      variant("Q4_K_M", "yellow"),
      variant("BF16", "red"),
      variant("Q6_K", "unknown"),
    ]);
    expect(split.shown.map((v) => v.quant)).toEqual(["Q8_0", "Q4_K_M", "Q6_K"]);
    expect(split.tooBig.map((v) => v.quant)).toEqual(["BF16"]);
    expect(split.allTooBig).toBe(false);
  });

  it("lists them all when every variant is too big, so the list is never empty", () => {
    const split = splitVariants([variant("Q8_0", "red"), variant("BF16", "red")]);
    expect(split.shown).toHaveLength(2);
    expect(split.tooBig).toHaveLength(0);
    expect(split.allTooBig).toBe(true);
    expect(splitVariants([])).toEqual({ shown: [], tooBig: [], allTooBig: false });
  });
});

describe("parseInstallView", () => {
  it("reads a running installation and a failed one with its error", () => {
    expect(
      parseInstallView({
        job: 3,
        server: "lmstudio",
        repo: "a/b",
        quant: "Q8_0",
        phase: "downloading",
        done: 50,
        total: 200,
        bytesPerSecond: 10.4,
        etaSeconds: 14.6,
      }),
    ).toEqual({
      job: 3,
      server: "lmstudio",
      repo: "a/b",
      quant: "Q8_0",
      phase: "downloading",
      done: 50,
      total: 200,
      bytesPerSecond: 10,
      etaSeconds: 15,
      already: false,
    });
    const failed = parseInstallView({
      job: 4,
      server: "ollama",
      repo: "a/b",
      quant: "Q8_0",
      phase: "failed",
      done: 0,
      total: 0,
      error: { code: "diskFull" },
    });
    expect(failed?.error).toEqual({ code: "diskFull" });
  });

  it("refuses what is not an installation of Ollama or LM Studio", () => {
    const base = { job: 1, server: "ollama", repo: "a/b", quant: "Q8_0", phase: "starting" };
    expect(parseInstallView(base)).not.toBeNull();
    expect(parseInstallView({ ...base, server: "strata" })).toBeNull();
    expect(parseInstallView({ ...base, repo: "../x" })).toBeNull();
    expect(parseInstallView({ ...base, quant: "a b" })).toBeNull();
    expect(parseInstallView({ ...base, phase: "paused" })).toBeNull();
    expect(parseInstallView({ ...base, job: "1" })).toBeNull();
    expect(parseInstallView(null)).toBeNull();
    expect(parseInstallViews([base, "x", { ...base, phase: "nope" }])).toHaveLength(1);
    expect(parseInstallViews({})).toEqual([]);
  });
});

describe("progress", () => {
  it("counts whole percent and says when the total is not known", () => {
    expect(percentDone({ done: 1, total: 3 })).toBe(33);
    expect(percentDone({ done: 3, total: 3 })).toBe(100);
    expect(percentDone({ done: 5, total: 3 })).toBe(100);
    expect(percentDone({ done: 0, total: 0 })).toBeNull();
  });

  it("words the line under the bar with percent, size and remaining time", () => {
    const total = Math.round(4.3 * GIB);
    const line = progressText(
      view({ done: Math.round(total * 0.5), total, etaSeconds: 190 }),
      t,
      "en",
    );
    expect(line).toBe("50 % of 4.3 GB · 4 min left");
    expect(progressText(view({ phase: "starting" }), t, "en")).toBe("Starting …");
    expect(progressText(view({ phase: "finishing" }), t, "en")).toBe("Checking and storing …");
    expect(progressText(view({ phase: "downloading", total: 0 }), t, "en")).toBe("Downloading …");
    expect(progressText(view({ phase: "done" }), t, "en")).toBe("");
  });

  it("tells running from finished and finds the newest installation of a variant", () => {
    expect(isActive(view({ phase: "starting" }))).toBe(true);
    expect(isActive(view({ phase: "done" }))).toBe(false);
    expect(isActive(view({ phase: "failed" }))).toBe(false);
    const views = [
      view({ job: 1, phase: "failed" }),
      view({ job: 2, phase: "downloading" }),
      view({ job: 3, quant: "Q8_0" }),
      view({ job: 4, server: "lmstudio" }),
    ];
    expect(installFor(views, "ollama", "a/b", "Q4_K_M")?.job).toBe(2);
    expect(installFor(views, "ollama", "a/b", "Q2_K")).toBeUndefined();
  });
});

describe("numbers", () => {
  it("shortens downloads, sizes and times", () => {
    expect(formatDownloads(1_234_567, "en")).toBe("1.2M");
    expect(formatSize(300 * 1024 ** 2, "en")).toBe("300 MB");
    expect(formatSize(1, "en")).toBe("1 MB");
    expect(formatSize(4.3 * GIB, "en")).toBe("4.3 GB");
    // Rounded up, so a size never reads smaller than it is.
    expect(formatSize(4.31 * GIB, "en")).toBe("4.4 GB");
    expect(formatSize(4.3 * GIB, "de")).toBe("4,3 GB");
    expect(formatRemaining(0.2, t)).toBe("1 s");
    expect(formatRemaining(45, t)).toBe("45 s");
    expect(formatRemaining(61, t)).toBe("2 min");
    expect(formatRemaining(3600, t)).toBe("1 h 0 min");
    expect(formatRemaining(3 * 3600 + 25 * 60, t)).toBe("3 h 25 min");
  });
});

describe("Magnitude", () => {
  const label = "Q4_0 \u00b7 QAD";

  it("keeps its variant names, which hold spaces and a middle dot", () => {
    const answer = {
      repo: "a/b",
      gated: false,
      variants: [{ quant: label, size: 5, files: 1 }],
    };
    expect(parseHfVariants(answer, "ollama")?.variants).toEqual([]);
    const parsed = parseHfVariants(answer, "magnitude");
    expect(parsed?.variants.map((variant) => variant.quant)).toEqual([label]);
    const view = parseInstallView({
      job: 1,
      server: "magnitude",
      repo: "a/b",
      quant: label,
      phase: "finishing",
    });
    expect(view?.quant).toBe(label);
  });

  it("words a model it did not download", () => {
    const t = createTranslator("en");
    expect(hubErrorText(parseHubError({ code: "notOwned" }), "Magnitude", t)).toContain(
      "did not download",
    );
  });
});
