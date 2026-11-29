import { describe, expect, it } from "vitest";

import {
  closedInput,
  hitParts,
  offeredReopen,
  parseClosedEntry,
  parseClosedMeta,
  parseClosedSearch,
  parseEnabled,
  plainText,
  utf8Length,
} from "./closedScrollback";
import type { RecentSession } from "./recentlyOpened";
import type { BufferRowText, RowSource } from "./sessionSearch";

const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";

function rows(list: readonly (string | [string, boolean])[]): RowSource {
  const parsed: BufferRowText[] = list.map((row) =>
    typeof row === "string" ? { text: row, wrapped: false } : { text: row[0], wrapped: row[1] },
  );
  return { length: parsed.length, row: (index) => parsed[index] };
}

const meta = {
  key: KEY,
  title: "Claude Code",
  cwd: "C:\\Projects\\My App",
  profileId: "claude",
  closedAt: 1_764_400_000_000,
  reopen: null,
};

describe("plainText", () => {
  it("joins soft wrapped rows, trims them and drops blank rows at the end", () => {
    const source = rows(["first   ", ["sec", false], ["ond  ", true], "", "   ", ""]);
    expect(plainText(source)).toBe("first\nsecond\n");
  });

  it("keeps the newest lines that fit the cap", () => {
    const source = rows(["one", "two", "three"]);
    expect(plainText(source, 10)).toBe("two\nthree\n");
    expect(plainText(source, 5)).toBe("");
    expect(plainText(source, 6)).toBe("three\n");
  });

  it("is empty for an empty buffer", () => {
    expect(plainText(rows([]))).toBe("");
    expect(plainText(rows(["", "  "]))).toBe("");
  });

  it("counts UTF-8 bytes like the backend", () => {
    expect(utf8Length("a")).toBe(1);
    expect(utf8Length("é")).toBe(2);
    expect(utf8Length("€")).toBe(3);
    expect(utf8Length("😀")).toBe(4);
    expect(utf8Length("a😀é")).toBe(new TextEncoder().encode("a😀é").length);
  });
});

describe("closedInput", () => {
  const session = { profileId: "claude", cwd: "C:\\Projects\\My App", title: "Claude Code" };

  it("names the session and offers a reopen for a private session", () => {
    const input = closedInput(KEY, session, 5);
    expect(input?.key).toBe(KEY);
    expect(input?.reopen?.cwd).toBe(session.cwd);
    expect(input?.reopen?.closedAt).toBe(5);
  });

  it("keeps a team session without a reopen and no update session at all", () => {
    expect(closedInput(KEY, { ...session, mode: "team" }, 5)?.reopen).toBeNull();
    expect(closedInput(KEY, { ...session, kind: "update" }, 5)).toBeNull();
  });
});

describe("parsing the backend's answers", () => {
  it("reads a search answer and drops hits of unknown entries", () => {
    const hit = { key: KEY, line: 3, column: 4, excerpt: "the hit", start: 4, length: 3 };
    const stray = { ...hit, key: "7c9e6679-7425-40de-944b-e07fc1f90ae7" };
    const result = parseClosedSearch({
      hits: [hit, stray],
      entries: [meta],
      truncated: true,
      cancelled: false,
    });
    expect(result.hits).toEqual([hit]);
    expect(result.entries).toEqual([meta]);
    expect(result.truncated).toBe(true);
  });

  it("reads anything malformed as no hits", () => {
    expect(parseClosedSearch(null).hits).toEqual([]);
    expect(parseClosedSearch({ hits: [{ key: KEY }], entries: [meta] }).hits).toEqual([]);
    expect(parseClosedSearch({ hits: [], entries: [{ ...meta, closedAt: -1 }] }).entries).toEqual(
      [],
    );
  });

  it("keeps an entry whose reopen is invalid, without the reopen", () => {
    const parsed = parseClosedMeta({ ...meta, reopen: { profileId: "" } });
    expect(parsed?.reopen).toBeNull();
    expect(parsed?.title).toBe("Claude Code");
  });

  it("reads an entry and the switch", () => {
    expect(parseClosedEntry({ meta, text: "a\nb\n" })?.text).toBe("a\nb\n");
    expect(parseClosedEntry({ meta })).toBeNull();
    expect(parseEnabled(true)).toBe(true);
    expect(parseEnabled("true")).toBe(false);
  });
});

describe("hitParts", () => {
  it("splits the text at the hit's line and column", () => {
    const parts = hitParts("one\ntwo needle\nthree\n", { line: 1, column: 4, length: 6 });
    expect(parts).toEqual({ before: "one\ntwo ", match: "needle", after: "\nthree\n" });
  });

  it("is null for a line the text does not have", () => {
    expect(hitParts("one\n", { line: 5, column: 0, length: 1 })).toBeNull();
  });
});

describe("offeredReopen", () => {
  const CONVERSATION = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  const reopen: RecentSession = {
    profileId: "claude",
    cwd: "C:\\Projects\\My App",
    title: "Old agent",
    color: null,
    emoji: null,
    cliSessionId: CONVERSATION,
    closedAt: 5,
  };

  it("offers the reopen while no open session holds its conversation", () => {
    expect(offeredReopen(reopen, [{ cliSessionId: null }, {}])).toBe(reopen);
    expect(offeredReopen(null, [])).toBeNull();
  });

  it("offers none while an open session resumes the same conversation", () => {
    expect(offeredReopen(reopen, [{ cliSessionId: CONVERSATION.toUpperCase() }])).toBeNull();
  });

  it("offers a reopen without a conversation whatever runs", () => {
    const shell = { ...reopen, cliSessionId: null };
    expect(offeredReopen(shell, [{ cliSessionId: CONVERSATION }])).toBe(shell);
  });
});
