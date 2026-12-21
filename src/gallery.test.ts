import { describe, expect, it } from "vitest";

import {
  GALLERY_TAGS,
  MAX_NAME,
  MAX_TAGS,
  commandLine,
  entryLanguage,
  hasHiddenCharacters,
  parseAvailability,
  parseDetail,
  parseDraft,
  parseMine,
  parsePage,
  parseProblem,
  parseReview,
  problemText,
  reviewLines,
  reviewWarnings,
  shareConfirmText,
  shareBlocker,
  shareFieldsReady,
  shortDigest,
  takenState,
  toggleTag,
} from "./gallery";
import { translate, type Translate } from "./i18n";

const t: Translate = (key, params) => translate("en", key, params);

function summary(extra: Record<string, unknown> = {}) {
  return {
    id: "abc123def456",
    kind: "subagent",
    name: "demo-agent",
    summary: "Reads code",
    tags: ["review"],
    authorName: "Someone",
    language: "en",
    version: 2,
    downloads: 7,
    license: "MIT-0",
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-02T10:00:00Z",
    ...extra,
  };
}

const AGENT_REVIEW = {
  kind: "subagent",
  name: "demo-agent",
  tools: null,
  power: [],
  unknown: [],
  danger: [],
  risky: false,
};

describe("reading what the backend sends", () => {
  it("reads a page and refuses the whole page when one entry is damaged", () => {
    const page = parsePage({ entries: [summary(), summary({ id: "zzz" })], nextPage: 2 });
    expect(page?.entries.map((entry) => entry.id)).toEqual(["abc123def456", "zzz"]);
    expect(page?.nextPage).toBe(2);
    expect(parsePage({ entries: [summary()], nextPage: null })?.nextPage).toBeNull();
    expect(parsePage({ entries: [summary(), { id: 5 }], nextPage: null })).toBeNull();
  });

  it("refuses an entry with an unknown kind or a negative count", () => {
    expect(parsePage({ entries: [summary({ kind: "plugin" })], nextPage: null })).toBeNull();
    expect(parsePage({ entries: [summary({ downloads: -1 })], nextPage: null })).toBeNull();
  });

  it("reads the detail only with content, digest and review", () => {
    const detail = {
      ...summary(),
      description: "",
      content: "text",
      sha256: "a".repeat(64),
      review: AGENT_REVIEW,
    };
    expect(parseDetail(detail)?.review.kind).toBe("subagent");
    expect(parseDetail({ ...detail, review: { kind: "profile" } })).toBeNull();
    expect(parseDetail({ ...detail, content: undefined })).toBeNull();
  });

  it("reads a profile review with its command and keys", () => {
    const review = parseReview({
      kind: "profile",
      id: "demo",
      command: "demo-cli",
      args: ["--flag"],
      secretEnv: ["DEMO_TOKEN"],
      resumeArgs: [],
      sessionIdArgs: [],
      resumeIdArgs: [],
      danger: [],
      risky: false,
    });
    expect(review?.kind).toBe("profile");
    expect(parseReview({ kind: "profile", id: "x", risky: false })).toBeNull();
  });

  it("reads own entries with a waiting update", () => {
    const mine = parseMine([
      {
        ...summary(),
        status: "approved",
        reason: null,
        update: { status: "rejected", reason: "too vague", submittedAt: "2026-12-03T10:00:00Z" },
      },
    ]);
    expect(mine?.[0]?.update?.status).toBe("rejected");
    expect(parseMine([{ ...summary(), status: "other", reason: null, update: null }])).toBeNull();
  });

  it("reads a draft with what was removed", () => {
    const draft = parseDraft({
      kind: "profile",
      content: "[[profile]]",
      sha256: "b".repeat(64),
      suggestedName: "Demo",
      suggestedSummary: "",
      homeReplaced: true,
      removed: ["cwd", "env"],
      notes: [],
      review: AGENT_REVIEW,
    });
    expect(draft?.removed).toEqual(["cwd", "env"]);
    expect(draft?.homeReplaced).toBe(true);
  });

  it("only an answer of exactly available offers the gallery", () => {
    expect(parseAvailability("available")).toBe("available");
    expect(parseAvailability("unavailable")).toBe("unavailable");
    expect(parseAvailability("maybe")).toBe("unknown");
    expect(parseAvailability(null)).toBe("unknown");
  });
});

describe("failures in the window's words", () => {
  it("names the refused field and the kinds of secret", () => {
    expect(problemText(parseProblem({ kind: "invalidRequest", field: "summary" }), t)).toContain(
      "summary",
    );
    expect(problemText(parseProblem({ kind: "secretFound", kinds: ["githubToken"] }), t)).toContain(
      "GitHub",
    );
  });

  it("turns the one-day wait into hours", () => {
    expect(problemText(parseProblem({ kind: "rateLimited", retryAfter: 86400 }), t)).toContain(
      "24",
    );
    expect(problemText(parseProblem({ kind: "rateLimited" }), t)).toContain("later");
  });

  it("gives every error kind a text and never echoes unknown ones", () => {
    const kinds = [
      "unavailable",
      "notSignedIn",
      "sessionEnded",
      "network",
      "server",
      "badResponse",
      "invalidRequest",
      "tooLarge",
      "secretFound",
      "homePath",
      "invalidContent",
      "entryNotFound",
      "rateLimited",
      "content",
      "digestMismatch",
      "exists",
      "changed",
      "confirm",
      "notFound",
      "io",
    ];
    for (const kind of kinds) {
      expect(problemText(parseProblem({ kind }), t).length).toBeGreaterThan(5);
    }
    const unknown = parseProblem({ kind: "from-the-server-with-words" });
    expect(unknown.kind).toBe("unknown");
    expect(problemText(unknown, t)).not.toContain("words");
  });

  it("names the shape problem of the content in words", () => {
    const text = problemText(parseProblem({ kind: "invalidContent", problems: ["shape"] }), t);
    expect(text).not.toContain("shape");
    expect(text.length).toBeGreaterThan(10);
  });
});

describe("what taking means", () => {
  it("a profile review names the command and the keys", () => {
    const review = parseReview({
      kind: "profile",
      id: "demo",
      command: "demo-cli",
      args: ["--flag", "x"],
      secretEnv: ["DEMO_TOKEN"],
      resumeArgs: [],
      sessionIdArgs: [],
      resumeIdArgs: [],
      danger: [],
      risky: false,
    });
    if (review === null) throw new Error("review");
    expect(reviewLines(review, t).join(" ")).toContain("DEMO_TOKEN");
    expect(commandLine("demo-cli", ["--flag", "x"])).toBe("demo-cli --flag x");
    expect(reviewWarnings(review, t)).toEqual([]);
  });

  it("a shell with an inline command and power fields warn", () => {
    const shell = parseReview({
      kind: "profile",
      id: "demo",
      command: "bash",
      args: ["-c", "echo"],
      secretEnv: [],
      resumeArgs: [],
      sessionIdArgs: [],
      resumeIdArgs: [],
      danger: ["shell"],
      risky: true,
    });
    const power = parseReview({ ...AGENT_REVIEW, power: ["hooks"], risky: true });
    if (shell === null || power === null) throw new Error("review");
    expect(reviewWarnings(shell, t)).toHaveLength(1);
    expect(reviewWarnings(power, t)[0]).toContain("hooks");
  });

  it("names unknown fields without saying that they run commands", () => {
    const unknown = parseReview({ ...AGENT_REVIEW, unknown: ["version", "author"], risky: true });
    if (unknown === null) throw new Error("review");
    expect(reviewWarnings(unknown, t)).toEqual([
      t("gallery.review.unknownFields", { fields: "version, author" }),
    ]);
  });

  it("asks to confirm commands only for an entry that can run them", () => {
    const text = (extra: object) => {
      const review = parseReview({ ...AGENT_REVIEW, risky: true, ...extra });
      if (review === null) throw new Error("review");
      return shareConfirmText(review, t);
    };
    expect(text({ unknown: ["version"] })).toBe(t("gallery.shareConfirmUnknown"));
    for (const extra of [
      { power: ["hooks"] },
      { unknown: ["version"], power: ["hooks"] },
      { unknown: ["version"], danger: ["bash"] },
    ]) {
      expect(text(extra)).toBe(t("gallery.shareConfirmRisky"));
    }
  });

  it("says all tools for a skill that allows every one", () => {
    const skill = parseReview({ ...AGENT_REVIEW, kind: "skill", tools: ["*"], risky: true });
    if (skill === null) throw new Error("review");
    expect(reviewLines(skill, t)).toEqual([t("gallery.review.skillAllTools")]);
  });

  it("tells a new entry from a taken one and from a newer version", () => {
    const installed = [{ id: "abc123def456", kind: "subagent" as const, version: 1, name: "x" }];
    expect(takenState([], { id: "abc123def456", version: 1 })).toEqual({ kind: "new" });
    expect(takenState(installed, { id: "abc123def456", version: 1 })).toEqual({
      kind: "same",
      version: 1,
    });
    expect(takenState(installed, { id: "abc123def456", version: 2 })).toEqual({
      kind: "older",
      have: 1,
    });
  });

  it("shows only the start of the digest", () => {
    expect(shortDigest("0123456789abcdef0123")).toBe("0123456789ab");
  });
});

describe("sharing", () => {
  it("needs a name and a one-line summary within the limits", () => {
    const ok = {
      name: "Demo",
      summary: "Does a thing",
      description: "",
      tags: new Array<string>(),
    };
    expect(shareFieldsReady(ok)).toBe(true);
    expect(shareFieldsReady({ ...ok, name: " " })).toBe(false);
    expect(shareFieldsReady({ ...ok, name: "x".repeat(MAX_NAME + 1) })).toBe(false);
    expect(shareFieldsReady({ ...ok, summary: "a\nb" })).toBe(false);
    expect(shareFieldsReady({ ...ok, summary: "" })).toBe(false);
  });

  it("takes at most five tags and toggles them", () => {
    let tags: string[] = [];
    for (const tag of GALLERY_TAGS.slice(0, MAX_TAGS + 2)) tags = toggleTag(tags, tag);
    expect(tags).toHaveLength(MAX_TAGS);
    const first = GALLERY_TAGS[0] ?? "";
    expect(toggleTag(tags, first)).toHaveLength(MAX_TAGS - 1);
  });

  it("finds invisible and bidirectional characters, not emoji or accents", () => {
    expect(hasHiddenCharacters(`a${String.fromCharCode(0x200b)}b`)).toBe(true);
    expect(hasHiddenCharacters(`a${String.fromCharCode(0x202e)}b`)).toBe(true);
    expect(hasHiddenCharacters(`a${String.fromCharCode(0xfeff)}b`)).toBe(true);
    expect(hasHiddenCharacters("caf\u00e9 \u2764\ufe0f")).toBe(false);
  });

  it("shares in the language of the window, Portuguese as the Brazilian form", () => {
    expect(entryLanguage("de")).toBe("de");
    expect(entryLanguage("pt")).toBe("pt-BR");
  });
});

describe("what is missing before sharing", () => {
  const ok = {
    name: "Demo",
    summary: "Does a thing",
    description: "",
    tags: new Array<string>(),
    consent: true,
    needsConfirm: false,
    confirmed: false,
  };

  it("names the first missing thing, in the order of the form", () => {
    expect(shareBlocker(ok)).toBeNull();
    expect(shareBlocker({ ...ok, name: " " })).toBe("gallery.shareNeedsName");
    expect(shareBlocker({ ...ok, summary: "" })).toBe("gallery.shareNeedsSummary");
    expect(shareBlocker({ ...ok, summary: "a\nb" })).toBe("gallery.shareNeedsLimits");
    expect(shareBlocker({ ...ok, name: "x".repeat(MAX_NAME + 1) })).toBe(
      "gallery.shareNeedsLimits",
    );
    expect(shareBlocker({ ...ok, tags: GALLERY_TAGS.slice(0, MAX_TAGS + 1) })).toBe(
      "gallery.shareNeedsTags",
    );
    expect(shareBlocker({ ...ok, description: `a${String.fromCharCode(0x202e)}` })).toBe(
      "gallery.err.contentEncoding",
    );
    expect(shareBlocker({ ...ok, needsConfirm: true })).toBe("gallery.shareNeedsConfirm");
    expect(shareBlocker({ ...ok, needsConfirm: true, confirmed: true })).toBeNull();
    expect(shareBlocker({ ...ok, consent: false })).toBe("gallery.shareNeedsConsent");
  });
});

describe("every content problem has its own words", () => {
  it("gives each id of the backend a distinct, non-empty text", () => {
    const ids = [
      "tooLarge",
      "encoding",
      "shape",
      "unsupported",
      "impersonates",
      "frontmatter",
      "reserved",
    ];
    const texts = ids.map((problem) =>
      problemText(parseProblem({ kind: "content", problem, detail: "x" }), t),
    );
    expect(texts.every((text) => text.length > 10)).toBe(true);
    expect(new Set(texts).size).toBe(ids.length);
    expect(texts.join(" ")).not.toContain("Form dieser Art");
  });

  it("names the file when the record of taken entries is damaged, and says when it is full", () => {
    const damaged = problemText(parseProblem({ kind: "recordDamaged", detail: "C:/x.json" }), t);
    expect(damaged).toContain("C:/x.json");
    const full = problemText(parseProblem({ kind: "recordFull" }), t);
    expect(full).not.toBe(t("gallery.err.unknown"));
  });

  it("warns for every reason the backend gives for a risky entry", () => {
    const review = (danger: string[]) =>
      parseReview({ ...AGENT_REVIEW, kind: "skill", danger, risky: true });
    for (const id of [
      "shell",
      "interpreter",
      "starter",
      "agentSwitch",
      "bash",
      "tools",
      "shellInText",
      "unknownProgram",
      "arguments",
    ]) {
      const parsed = review([id]);
      if (parsed === null) throw new Error(id);
      expect(reviewWarnings(parsed, t)).toHaveLength(1);
    }
  });
});
