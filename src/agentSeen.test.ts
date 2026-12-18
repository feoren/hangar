import { describe, expect, it } from "vitest";

import {
  accessLabel,
  filterSeen,
  groupSeen,
  openable,
  parseSeenReport,
  summaryText,
  warningTexts,
  type SeenItem,
} from "./agentSeen";
import { createTranslator } from "./i18n";

const t = createTranslator("en");

function entry(over: Partial<SeenItem> = {}): SeenItem {
  return {
    kind: "file",
    access: "read",
    target: "src/a.rs",
    count: 1,
    last: 1_700_000_000,
    secretFile: false,
    outside: false,
    secrets: [],
    ...over,
  };
}

describe("parseSeenReport", () => {
  it("takes a well formed answer", () => {
    const report = parseSeenReport({
      located: true,
      partial: false,
      summary: { files: 2, commands: 1, pages: 0, searches: 0, warnings: 1 },
      items: [entry({ secrets: ["githubToken"] }), entry({ target: "b.rs" })],
    });
    expect(report?.located).toBe(true);
    expect(report?.summary.files).toBe(2);
    expect(report?.items).toHaveLength(2);
    expect(report?.items[0]?.secrets).toEqual(["githubToken"]);
  });

  it("drops malformed entries and unknown kinds of secret", () => {
    const report = parseSeenReport({
      located: true,
      summary: {},
      items: [
        entry({ target: "ok" }),
        { ...entry(), kind: "nope" },
        { ...entry(), access: "x" },
        { ...entry(), target: "" },
        { ...entry(), count: -1 },
        { ...entry({ target: "marks" }), secrets: ["githubToken", "made-up", 3] },
        "text",
        null,
      ],
    });
    expect(report?.items.map((item) => item.target)).toEqual(["ok", "marks"]);
    expect(report?.items[1]?.secrets).toEqual(["githubToken"]);
  });

  it("refuses an answer of another shape", () => {
    expect(parseSeenReport(null)).toBeNull();
    expect(parseSeenReport({ items: [] })).toBeNull();
    expect(parseSeenReport({ summary: {}, items: "x" })).toBeNull();
  });
});

describe("summaryText", () => {
  it("names only what is there", () => {
    expect(summaryText({ files: 42, commands: 3, pages: 1, searches: 0, warnings: 1 }, t)).toBe(
      "Files: 42 · Commands: 3 · Web pages: 1 · Warnings: 1",
    );
    expect(summaryText({ files: 0, commands: 0, pages: 0, searches: 0, warnings: 0 }, t)).toBe("");
  });
});

describe("groups and search", () => {
  const items = [
    entry({ target: ".env", secretFile: true }),
    entry({ target: "src/a.rs" }),
    entry({ target: "/etc/hosts", outside: true }),
    entry({ kind: "command", access: "run", target: "cargo test" }),
    entry({ kind: "web", access: "fetch", target: "https://example.org" }),
  ];

  it("puts marked entries first and shows no line twice", () => {
    const groups = groupSeen(items);
    expect(groups.warnings.map((item) => item.target)).toEqual([".env", "/etc/hosts"]);
    expect(groups.files.map((item) => item.target)).toEqual(["src/a.rs"]);
    expect(groups.commands).toHaveLength(1);
    expect(groups.web).toHaveLength(1);
  });

  it("filters by a part of the target, ignoring case", () => {
    expect(filterSeen(items, "  SRC ").map((item) => item.target)).toEqual(["src/a.rs"]);
    expect(filterSeen(items, "")).toHaveLength(5);
    expect(filterSeen(items, "zzz")).toEqual([]);
  });
});

describe("marks", () => {
  it("names each mark in the window's language, never a value", () => {
    const marks = warningTexts(
      entry({ secretFile: true, outside: true, secrets: ["githubToken", "privateKey"] }),
      t,
    );
    expect(marks).toEqual([
      "Secret sent: GitHub token, private key",
      "File usually holds secrets",
      "Outside the project folder",
    ]);
    expect(warningTexts(entry(), t)).toEqual([]);
  });

  it("opens only files of the project that were read or changed", () => {
    expect(openable(entry())).toBe(true);
    expect(openable(entry({ access: "edit" }))).toBe(true);
    expect(openable(entry({ access: "list" }))).toBe(false);
    expect(openable(entry({ access: "search" }))).toBe(false);
    expect(openable(entry({ outside: true }))).toBe(false);
    expect(openable(entry({ kind: "command", access: "run" }))).toBe(false);
    // A cut or masked path is not the real one.
    expect(openable(entry({ target: `${"a/".repeat(99)}\u2026` }))).toBe(false);
    expect(openable(entry({ target: "src/[redacted]/x.rs" }))).toBe(false);
  });

  it("labels every access", () => {
    expect(accessLabel("read", t)).toBe("read");
    expect(accessLabel("webSearch", t)).toBe("searched for");
  });
});
