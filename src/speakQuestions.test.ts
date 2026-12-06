// Reading waiting sessions aloud: which waits are spoken, what is said, and that each state is
// spoken once while a new one interrupts the announcement before it.

import { describe, expect, it } from "vitest";

import type { PendingDecision } from "./gate";
import { createTranslator } from "./i18n";
import {
  announcement,
  DEFAULT_SPEECH,
  parseSpeechPrefs,
  pickVoice,
  QuestionAnnouncer,
  questionLine,
  shorten,
  spokenKind,
  spokenName,
  stateKey,
  voicesFor,
  waitText,
  type Speaker,
  type VoiceInfo,
} from "./speakQuestions";

const en = createTranslator("en");

function voice(voiceURI: string, lang: string, isDefault = false): VoiceInfo {
  return { voiceURI, name: voiceURI, lang, default: isDefault };
}

function decision(overrides: Partial<PendingDecision> = {}): PendingDecision {
  return {
    id: 7,
    sessionId: 1,
    tool: "Edit",
    path: "src/app/main.ts",
    otherSessions: [2],
    teammates: [],
    reserved: [],
    level: "sameFile",
    lines: [],
    createdAt: 0,
    command: null,
    agents: [],
    ...overrides,
  };
}

class FakeSpeaker implements Speaker {
  readonly said: string[] = [];
  cancels = 0;
  speak(text: string): void {
    this.said.push(text);
  }
  cancel(): void {
    this.cancels++;
  }
}

describe("speech settings", () => {
  it("is off by default and falls back field by field", () => {
    expect(DEFAULT_SPEECH.enabled).toBe(false);
    expect(DEFAULT_SPEECH.sayName).toBe(false);
    expect(parseSpeechPrefs(null)).toEqual(DEFAULT_SPEECH);
    expect(parseSpeechPrefs([])).toEqual(DEFAULT_SPEECH);
    expect(parseSpeechPrefs({ enabled: true, voice: 3, onlyInBackground: "no" })).toEqual({
      ...DEFAULT_SPEECH,
      enabled: true,
    });
    expect(parseSpeechPrefs({ voice: "urn:voice", sayName: true })).toEqual({
      ...DEFAULT_SPEECH,
      voice: "urn:voice",
      sayName: true,
    });
    expect(parseSpeechPrefs({ voice: "" }).voice).toBeNull();
  });
});

describe("voices", () => {
  const voices = [voice("en", "en-US", true), voice("de1", "de-DE"), voice("de2", "de_AT", true)];

  it("offers the voices of the interface language, the default first", () => {
    expect(voicesFor(voices, "de").map((v) => v.voiceURI)).toEqual(["de2", "de1"]);
  });

  it("offers every voice when none speaks the language", () => {
    expect(voicesFor(voices, "ja")).toHaveLength(3);
  });

  it("keeps a chosen voice and falls back when it is gone", () => {
    expect(pickVoice(voices, "de", "en")?.voiceURI).toBe("en");
    expect(pickVoice(voices, "de", "gone")?.voiceURI).toBe("de2");
    expect(pickVoice(voices, "de", null)?.voiceURI).toBe("de2");
    expect(pickVoice([], "de", null)).toBeNull();
  });
});

describe("what is spoken", () => {
  it("speaks waits for an answer, not working, resting or ended sessions", () => {
    expect(spokenKind("attention", "quiet")).toBe("waiting");
    expect(spokenKind("attention", "bell")).toBe("waiting");
    expect(spokenKind("attention", "permission")).toBe("permission");
    expect(spokenKind("attention", "gate")).toBe("gate");
    expect(spokenKind("attention", "exit")).toBeNull();
    expect(spokenKind("working", "quiet")).toBeNull();
    expect(spokenKind("idle", null)).toBeNull();
    expect(spokenKind(undefined, undefined)).toBeNull();
  });

  it("keys a gate wait by its decision", () => {
    expect(stateKey("gate", decision({ id: 3 }))).toBe("gate:3");
    expect(stateKey("gate", null)).toBe("gate");
    expect(stateKey("waiting", null)).toBe("waiting");
  });

  it("cuts long texts at a word", () => {
    expect(shorten("  a   b  ")).toBe("a b");
    const long = `${"word ".repeat(40)}end`;
    const cut = shorten(long, 30);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(31);
    expect(cut).toBe("word word word word word word…");
  });

  it("finds the question on screen without its frame", () => {
    const screen = [
      "╭──────────────╮",
      "│ Bash command │",
      "│ Do you want to proceed? │",
      "│ ❯ 1. Yes     │",
      "│   2. No      │",
    ];
    expect(questionLine(screen)).toBe("Do you want to proceed?");
    expect(questionLine(["Done. Anything else?", "> "])).toBeNull();
  });

  it("drops invisible characters from what it reads", () => {
    expect(questionLine(["Do you want to​ proceed?", "❯ 1. Yes", "  2. No"])).toBe(
      "Do you want to proceed?",
    );
  });

  it("names the program and number unless names are allowed", () => {
    const sessions = [
      { id: 4, profileId: "claude", title: "Fix the login" },
      { id: 2, profileId: "claude", title: "Other" },
      { id: 3, profileId: "codex", title: "" },
    ];
    const program = (id: string) => (id === "claude" ? "Claude Code" : undefined);
    expect(spokenName(sessions, program, 4, false)).toBe("Claude Code 2");
    expect(spokenName(sessions, program, 2, false)).toBe("Claude Code 1");
    expect(spokenName(sessions, program, 4, true)).toBe("Fix the login");
    expect(spokenName(sessions, program, 3, true)).toBe("codex 1");
    expect(spokenName(sessions, program, 9, false)).toBe("#9");
  });

  it("says the file of a held edit, the rule of a held command or the question", () => {
    const base = { name: "Claude Code 1", question: null };
    expect(waitText({ ...base, kind: "gate", decision: decision() }, en)).toBe(
      "Claude Code 1 wants to change main.ts.",
    );
    const ask = {
      call: "rm",
      text: "rm -r build",
      hidden: 0,
      rememberable: true,
      allowable: true,
    };
    const command = decision({
      path: "",
      command: { ...ask, rules: [{ id: "own", description: "Deletes the build", builtin: false }] },
    });
    expect(waitText({ ...base, kind: "gate", decision: command }, en)).toBe(
      "Claude Code 1 wants to run a command: Deletes the build",
    );
    const bare = decision({ path: "", command: { ...ask, rules: [] } });
    expect(waitText({ ...base, kind: "gate", decision: bare }, en)).toBe(
      "Claude Code 1 wants to run a command.",
    );
    expect(waitText({ ...base, kind: "permission", decision: null }, en)).toBe(
      "Claude Code 1 is waiting for your approval.",
    );
    expect(
      waitText({ ...base, kind: "permission", decision: null, question: "Allow it?" }, en),
    ).toBe("Claude Code 1 asks: Allow it?");
    expect(waitText({ ...base, kind: "waiting", decision: null }, en)).toBe(
      "Claude Code 1 is waiting for you.",
    );
  });

  it("counts several new waits in one sentence", () => {
    const wait = { kind: "waiting" as const, name: "x", decision: null, question: null };
    expect(announcement([wait, wait], en)).toBe("Sessions waiting for you: 2.");
  });
});

describe("QuestionAnnouncer", () => {
  const say = (fresh: readonly number[]) => fresh.join(",");

  it("speaks each state once", () => {
    const speaker = new FakeSpeaker();
    const announcer = new QuestionAnnouncer(speaker);
    announcer.update(new Map([[1, "waiting"]]), true, say);
    announcer.update(new Map([[1, "waiting"]]), true, say);
    expect(speaker.said).toEqual(["1"]);
  });

  it("speaks again after the session stopped waiting", () => {
    const speaker = new FakeSpeaker();
    const announcer = new QuestionAnnouncer(speaker);
    announcer.update(new Map([[1, "waiting"]]), true, say);
    announcer.update(new Map(), true, say);
    announcer.update(new Map([[1, "waiting"]]), true, say);
    expect(speaker.said).toEqual(["1", "1"]);
  });

  it("lets a new question interrupt the announcement before it", () => {
    const speaker = new FakeSpeaker();
    const announcer = new QuestionAnnouncer(speaker);
    announcer.update(new Map([[1, "waiting"]]), true, say);
    const cancels = speaker.cancels;
    announcer.update(new Map([[1, "gate:5"]]), true, say);
    expect(speaker.said).toEqual(["1", "1"]);
    expect(speaker.cancels).toBe(cancels + 1);
  });

  it("does not stack several waits but says them at once", () => {
    const speaker = new FakeSpeaker();
    const announcer = new QuestionAnnouncer(speaker);
    announcer.update(
      new Map([
        [1, "waiting"],
        [2, "permission"],
      ]),
      true,
      say,
    );
    expect(speaker.said).toEqual(["1,2"]);
  });

  it("stays silent later for a wait that began while speaking was not allowed", () => {
    const speaker = new FakeSpeaker();
    const announcer = new QuestionAnnouncer(speaker);
    announcer.update(new Map([[1, "waiting"]]), false, say);
    announcer.update(new Map([[1, "waiting"]]), true, say);
    expect(speaker.said).toEqual([]);
  });

  it("stops the announcement when its session is answered", () => {
    const speaker = new FakeSpeaker();
    const announcer = new QuestionAnnouncer(speaker);
    announcer.update(new Map([[1, "waiting"]]), true, say);
    const cancels = speaker.cancels;
    announcer.update(new Map(), true, say);
    expect(speaker.cancels).toBe(cancels + 1);
  });
});
