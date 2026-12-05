import { describe, expect, it } from "vitest";

import { gitMissing, parseToolAvailability, somethingMissing } from "./tools";

describe("parseToolAvailability", () => {
  it("reads the backend's answer", () => {
    expect(parseToolAvailability({ git: "missing", node: "available" })).toEqual({
      git: "missing",
      node: "available",
    });
  });

  it("refuses an answer of another shape", () => {
    expect(parseToolAvailability(null)).toBeNull();
    expect(parseToolAvailability({ git: "available" })).toBeNull();
    expect(parseToolAvailability({ git: true, node: false })).toBeNull();
    expect(parseToolAvailability({ git: "found", node: "available" })).toBeNull();
  });
});

describe("gitMissing", () => {
  it("hides nothing until the answer says so", () => {
    expect(gitMissing(null)).toBe(false);
    expect(gitMissing({ git: "available", node: "missing" })).toBe(false);
    expect(gitMissing({ git: "missing", node: "available" })).toBe(true);
  });
});

describe("somethingMissing", () => {
  it("asks for another look only while a tool is missing", () => {
    expect(somethingMissing(null)).toBe(false);
    expect(somethingMissing({ git: "available", node: "available" })).toBe(false);
    expect(somethingMissing({ git: "available", node: "missing" })).toBe(true);
  });
});
