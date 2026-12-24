// @vitest-environment happy-dom

import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";

import { bufferText, exportEol, exportFileName, htmlDocument, utf8Bytes } from "./sessionExport";
import { setupUnicode } from "./terminalUnicode";

describe("exportEol", () => {
  it("uses CRLF on Windows and LF elsewhere", () => {
    expect(
      exportEol("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/130.0"),
    ).toBe("\r\n");
    expect(exportEol("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe(
      "\n",
    );
    expect(exportEol("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe("\n");
    expect(exportEol("")).toBe("\n");
  });
});

describe("bufferText", () => {
  it("joins wrapped rows and keeps real line breaks", () => {
    const rows = [
      { text: "first part ", wrapped: false },
      { text: "continues", wrapped: true },
      { text: "second", wrapped: false },
    ];
    expect(bufferText(rows, "\n")).toBe("first part continues\nsecond\n");
  });

  it("trims trailing spaces and empty lines at the end", () => {
    const rows = [
      { text: "a   ", wrapped: false },
      { text: "", wrapped: false },
      { text: "b", wrapped: false },
      { text: "   ", wrapped: false },
      { text: "", wrapped: false },
    ];
    expect(bufferText(rows, "\r\n")).toBe("a\r\n\r\nb\r\n");
  });

  it("is empty for an empty buffer", () => {
    expect(bufferText([], "\n")).toBe("");
    expect(bufferText([{ text: "  ", wrapped: false }], "\n")).toBe("");
  });

  it("treats a wrapped first row as a line of its own", () => {
    expect(bufferText([{ text: "x", wrapped: true }], "\n")).toBe("x\n");
  });
});

describe("exportFileName", () => {
  const date = new Date(2026, 10, 8, 9, 5);

  it("combines title, date and extension", () => {
    expect(exportFileName("Claude Code", date, "text")).toBe("Claude Code 2026-11-08 09-05.txt");
    expect(exportFileName("PowerShell 7 (2)", date, "html")).toBe(
      "PowerShell 7 (2) 2026-11-08 09-05.html",
    );
  });

  it("removes characters that file systems forbid", () => {
    expect(exportFileName('a<b>c:d"e/f\\g|h?i*j', date, "text")).toBe(
      "a b c d e f g h i j 2026-11-08 09-05.txt",
    );
    expect(exportFileName("tab\there\u0007", date, "text")).toBe("tab here 2026-11-08 09-05.txt");
  });

  it("keeps Unicode and falls back to Hangar for empty titles", () => {
    expect(exportFileName("Überblick 日本", date, "text")).toBe(
      "Überblick 日本 2026-11-08 09-05.txt",
    );
    expect(exportFileName(" ::: ", date, "text")).toBe("Hangar 2026-11-08 09-05.txt");
    expect(exportFileName("dots...", date, "text")).toBe("dots 2026-11-08 09-05.txt");
  });

  it("shortens very long titles", () => {
    const name = exportFileName("x".repeat(300), date, "text");
    expect(name.length).toBeLessThanOrEqual(80 + " 2026-11-08 09-05.txt".length);
  });
});

describe("htmlDocument", () => {
  it("turns the clipboard fragment into a file with charset and title", () => {
    const fragment =
      "<html><body><!--StartFragment--><pre>hi</pre><!--EndFragment--></body></html>";
    const html = htmlDocument(fragment, "A <b> & C", "#0e1116");
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain("<title>A &lt;b&gt; &amp; C</title>");
    expect(html).toContain("<pre>hi</pre>");
    expect(html.match(/<html>/g)).toHaveLength(1);
    expect(html.match(/<\/body>/g)).toHaveLength(1);
  });
});

describe("htmlDocument of real terminal output", () => {
  /** The exported page of `output`, parsed as a browser would. */
  async function exported(output: string): Promise<{ html: string; page: Document }> {
    const term = new Terminal({ allowProposedApi: true, cols: 120, rows: 4 });
    setupUnicode(term);
    const serialize = new SerializeAddon();
    term.loadAddon(serialize);
    await new Promise<void>((resolve) => {
      term.write(output, resolve);
    });
    const html = htmlDocument(serialize.serializeAsHTML(), "Marker", "#000000");
    term.dispose();
    return { html, page: new DOMParser().parseFromString(html, "text/html") };
  }

  it("keeps markup in the output as text, also behind a character that joins with it", async () => {
    // Grapheme rules put these characters and the "<" after them into one cell, which the
    // addon does not escape.
    for (const joining of ["", "\u0600", "\u06dd", "\u070f", "\u{110bd}"]) {
      for (const tag of ["<b title=marker>", "<!--", "<span style='x:url(y)'>"]) {
        const { page } = await exported(`${joining}${tag}text`);
        expect(page.querySelector("b"), JSON.stringify(joining + tag)).toBeNull();
        expect(page.body.textContent, JSON.stringify(joining + tag)).toContain(`${tag}text`);
      }
      // A closing tag of the addon's own kind may end the block early, but opens nothing foreign.
      const { page } = await exported(`${joining}</pre>${joining}<b>text`);
      expect(page.querySelector("b"), JSON.stringify(joining)).toBeNull();
    }
  });

  it("keeps an element with a style of its own as text", async () => {
    for (const style of [
      "position:fixed;top:0;left:0;width:100%",
      "color: #fff; position: fixed;",
      "color: #fff; background-image: none;",
    ]) {
      const tag = `<div style='${style}'>`;
      const { page } = await exported(`\u0600${tag}cover`);
      expect(page.body.textContent, style).toContain(`${tag}cover`);
      expect(page.body.innerHTML, style).not.toContain(`style="${style}"`);
    }
  });

  it("keeps every style xterm writes", async () => {
    const { page } = await exported(
      "\x1b[48;2;10;20;30mback\x1b[0m \x1b[38;5;208mindexed\x1b[0m \x1b[4munder\x1b[0m " +
        "\x1b[3mitalic\x1b[0m \x1b[2mdim\x1b[0m \x1b[8mhidden\x1b[0m \x1b[7minverse\x1b[0m \x1b[9mstrike\x1b[0m",
    );
    const style = (text: string) =>
      [...page.querySelectorAll("span")]
        .find((span) => span.textContent === text)
        ?.getAttribute("style");
    expect(style("back")).toContain("background-color: #0a141e");
    expect(style("indexed")).toContain("color: #ff8700");
    expect(style("under")).toContain("underline");
    expect(style("italic")).toContain("italic");
    expect(style("dim")).toContain("opacity");
    expect(style("hidden")).toContain("visibility: hidden");
    expect(style("inverse")).toContain("color");
    expect(style("strike")).toContain("line-through");
    expect(page.querySelector("pre > div")?.getAttribute("style")).toContain("font-family");
  });

  it("keeps the colors and forbids scripts and requests in the file", async () => {
    const { html, page } = await exported("\x1b[1;31mred\x1b[0m a < b && c");
    const red = [...page.querySelectorAll("span")].find((span) => span.textContent === "red");
    expect(red?.getAttribute("style")).toContain("color");
    expect(page.body.textContent).toContain("a < b && c");
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'");
  });
});

describe("utf8Bytes", () => {
  it("counts bytes, not characters", () => {
    expect(utf8Bytes("abc")).toBe(3);
    expect(utf8Bytes("ä")).toBe(2);
    expect(utf8Bytes("日")).toBe(3);
  });
});

describe("exportFileName cut", () => {
  it("never ends the name on half an emoji", () => {
    const name = exportFileName(`${"a".repeat(79)}\u{1F680}`, new Date(2026, 0, 2, 3, 4), "text");
    expect(name.startsWith(`${"a".repeat(79)} `)).toBe(true);
  });
});
