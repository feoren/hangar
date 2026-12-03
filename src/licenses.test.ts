import { describe, expect, it } from "vitest";

import { filterSections, noticeSections } from "./licenses";

const NOTICES = [
  "# Third-party notices",
  "",
  "Intro.",
  "",
  "## Rust crates",
  "",
  "### tokio 1.48.0",
  "",
  "- License: MIT",
  "- License text: MIT #2",
  "",
  "### serde 1.0.0",
  "",
  "- License: MIT OR Apache-2.0",
  "",
  "## License texts",
  "",
  "### MIT #2",
  "",
  "```text",
  "### MIT License",
  "Permission is hereby granted",
  "```",
  "",
].join("\n");

describe("noticeSections", () => {
  it("splits at every heading", () => {
    const sections = noticeSections(NOTICES).map((section) => section.text.split("\n")[0]);
    expect(sections).toEqual([
      "# Third-party notices",
      "## Rust crates",
      "### tokio 1.48.0",
      "### serde 1.0.0",
      "## License texts",
      "### MIT #2",
    ]);
  });

  it("keeps a heading inside a license text in its part", () => {
    const last = noticeSections(NOTICES).at(-1);
    expect(last?.text).toBe(
      "### MIT #2\n\n```text\n### MIT License\nPermission is hereby granted\n```",
    );
  });

  it("closes a fence only with a marker at least as long", () => {
    const text = "### a\n\n````text\n```\n### not a heading\n````\n\n### b";
    expect(noticeSections(text).map((section) => section.text.split("\n")[0])).toEqual([
      "### a",
      "### b",
    ]);
  });

  it("reads CRLF line ends", () => {
    expect(noticeSections("### a\r\nx\r\n### b\r\ny").map((section) => section.text)).toEqual([
      "### a\nx",
      "### b\ny",
    ]);
  });
});

describe("filterSections", () => {
  const sections = noticeSections(NOTICES);

  it("keeps everything for an empty query", () => {
    expect(filterSections(sections, "  ")).toBe(sections);
  });

  it("keeps the parts that hold every word, in any case", () => {
    const found = filterSections(sections, "TOKIO mit");
    expect(found.map((section) => section.text.split("\n")[0])).toEqual(["### tokio 1.48.0"]);
  });

  it("finds a license text by its name", () => {
    const found = filterSections(sections, "mit #2");
    expect(found.map((section) => section.text.split("\n")[0])).toEqual([
      "### tokio 1.48.0",
      "### MIT #2",
    ]);
  });

  it("finds nothing for an unknown word", () => {
    expect(filterSections(sections, "nonexistent")).toEqual([]);
  });
});
