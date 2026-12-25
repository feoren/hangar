import { describe, expect, it } from "vitest";

import type { Snippet } from "./snippets";
import { countUse, findSnippets, orderSnippets, parseUses } from "./snippetUse";

const list: Snippet[] = [
  { id: "a", text: "Review the changes\nLook for missing tests." },
  { id: "b", name: "Release", text: "Write the notes for the next version." },
  { id: "c", text: "Explain this file" },
  { id: "d", text: "Fix the build", pinned: true },
];
const ids = (snippets: readonly Snippet[]) => snippets.map((snippet) => snippet.id);
const found = (query: string, uses = {}) =>
  findSnippets(list, uses, query).map((hit) => hit.snippet.id);

describe("orderSnippets", () => {
  it("puts pinned ones first, then the most used, then the order of the settings", () => {
    expect(ids(orderSnippets(list, {}))).toEqual(["d", "a", "b", "c"]);
    expect(ids(orderSnippets(list, { c: 3, b: 1 }))).toEqual(["d", "c", "b", "a"]);
    expect(ids(list)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("findSnippets", () => {
  it("shows every snippet without a query, however many there are", () => {
    const many = Array.from({ length: 50 }, (_, index) => ({
      id: `s-${String(index)}`,
      text: `Text ${String(index)}`,
    }));
    expect(findSnippets(many, {}, " ")).toHaveLength(50);
  });

  it("finds the name, and behind it words anywhere in the text", () => {
    expect(found("release")).toEqual(["b"]);
    expect(found("TESTS missing")).toEqual(["a"]);
    expect(found("notes")).toEqual(["b"]);
    expect(found("nothing like it")).toEqual([]);
  });

  it("puts a word that stands in a text above letters scattered over a name", () => {
    const pair: Snippet[] = [
      { id: "loose", text: "Erkläre mir diese Datei Schritt für Schritt", pinned: true },
      { id: "real", name: "Prüfen", text: "Führe alle Tests aus." },
    ];
    expect(findSnippets(pair, {}, "test").map((hit) => hit.snippet.id)).toEqual(["real", "loose"]);
  });

  it("names a match in the label above one in the text only", () => {
    const pair: Snippet[] = [
      { id: "text", name: "Other", text: "about the build", pinned: true },
      { id: "name", text: "build" },
    ];
    expect(findSnippets(pair, {}, "build").map((hit) => hit.snippet.id)).toEqual(["name", "text"]);
  });
});

describe("the counts", () => {
  it("count a use and forget snippets that are gone", () => {
    expect(countUse({ a: 1, gone: 7 }, "a", list)).toEqual({ a: 2 });
    expect(countUse({}, "gone", list)).toEqual({});
    expect(countUse({ a: 1, gone: 7 }, null, list)).toEqual({ a: 1 });
  });

  it("read anything malformed as none", () => {
    expect(parseUses(null)).toEqual({});
    expect(parseUses("{")).toEqual({});
    expect(parseUses("[1]")).toEqual({});
    expect(parseUses('{"a":2,"b":"x","c":-1,"d":1.5}')).toEqual({ a: 2 });
  });
});
