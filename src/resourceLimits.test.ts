import { describe, expect, it } from "vitest";

import { LANGUAGES } from "./i18n";
import {
  CPU_LIMIT,
  cpuFromInput,
  gigabyteUnit,
  MEMORY_LIMIT_MB,
  memoryBoundText,
  memoryFromInput,
  memoryInputText,
  memorySteps,
  parseLimitsView,
  parseMemoryState,
} from "./resourceLimits";
import { formatCpu } from "./resources";

const GB = 1024 ** 3;

describe("parseLimitsView", () => {
  it("reads the backend's answer and drops values out of bounds", () => {
    const view = {
      limits: { cpuPercent: 50, memoryMb: 8192 },
      cpuSupported: true,
      memoryTotal: 32 * GB,
    };
    expect(parseLimitsView(view)).toEqual(view);
    expect(
      parseLimitsView({ ...view, limits: { cpuPercent: 100, memoryMb: 1 }, memoryTotal: null }),
    ).toEqual({
      limits: { cpuPercent: null, memoryMb: null },
      cpuSupported: true,
      memoryTotal: null,
    });
  });

  it("refuses anything else", () => {
    for (const value of [null, undefined, 1, {}, { limits: null, cpuSupported: true }]) {
      expect(parseLimitsView(value)).toBeNull();
    }
  });
});

describe("parseMemoryState", () => {
  it("reads a whole state only", () => {
    const state = { over: true, used: 9 * GB, limit: 8 * GB };
    expect(parseMemoryState(state)).toEqual(state);
    expect(parseMemoryState({ over: true, used: 1 })).toBeNull();
    expect(parseMemoryState(null)).toBeNull();
  });
});

describe("the choices", () => {
  it("offers shares of this computer's memory", () => {
    expect(memorySteps(32 * GB)).toEqual([
      { percent: 75, mb: 24 * 1024 },
      { percent: 50, mb: 16 * 1024 },
      { percent: 25, mb: 8 * 1024 },
    ]);
    expect(memorySteps(null)).toEqual([]);
  });

  it("reads an own CPU value as whole percent within bounds", () => {
    expect(cpuFromInput(" 40 % ")).toBe(40);
    for (const text of ["", "9", "100", "12.5", "-5", "abc"]) {
      expect(cpuFromInput(text), text).toBeNull();
    }
  });

  it("reads an own memory value in GB, with a point or a comma", () => {
    expect(memoryFromInput("12", "en")).toBe(12 * 1024);
    expect(memoryFromInput("1,5 GB", "en")).toBe(1536);
    expect(memoryFromInput("0.5", "en")).toBe(512);
    for (const text of ["", "0.4", "512 MB", "8 TB", "8 Go", "99999", "x", "1.2.3"]) {
      expect(memoryFromInput(text, "en"), text).toBeNull();
    }
    expect(memoryInputText(1536, "en")).toBe("1.5");
    expect(memoryInputText(1536, "de")).toBe("1,5");
    expect(memoryFromInput("1,5 Go", "fr")).toBe(1536);
    expect(gigabyteUnit("fr")).toBe("Go");
  });

  it("takes the bounds exactly as the hint names them, in every language", () => {
    for (const language of LANGUAGES) {
      for (const mb of [MEMORY_LIMIT_MB.min, MEMORY_LIMIT_MB.max]) {
        const text = memoryBoundText(mb, language);
        expect(memoryFromInput(text, language), `${language}: ${text}`).toBe(mb);
      }
      for (const percent of [CPU_LIMIT.min, CPU_LIMIT.max]) {
        const text = formatCpu(percent, language);
        expect(cpuFromInput(text), `${language}: ${text}`).toBe(percent);
      }
    }
  });
});
