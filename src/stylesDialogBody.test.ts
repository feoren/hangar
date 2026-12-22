/// <reference types="node" />
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const CSS = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** The declarations of the rule that starts with exactly `selector`. */
function rule(selector: string): string {
  const start = CSS.indexOf(`\n${selector} {\n`);
  return start === -1 ? "" : CSS.slice(start, CSS.indexOf("}", start));
}

describe("scrolling lists in a dialog the user made larger", () => {
  it("grow with the dialog instead of keeping their own cap", () => {
    const panel = rule(".overlay > .dialog-frame.sized > .seen-dialog");
    expect(panel).toContain("flex-direction: column");
    const body = rule(".overlay > .dialog-frame.sized .seen-body");
    expect(body).toContain("flex: 1 1 0");
    expect(body).toContain("max-height: none");
    const gallery = rule(".overlay > .dialog-frame.sized .gallery-body");
    expect(gallery).toContain("max-height: none");
  });
});
