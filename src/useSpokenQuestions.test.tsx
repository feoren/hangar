// @vitest-environment happy-dom

// Reading waiting sessions aloud in the main window, against a fake `speechSynthesis`: once per
// state, a new question interrupts the old one, nothing during quiet hours, with the window in
// front or with the master switch off, and silence where the webview has no speech.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AttentionReason, AttentionState } from "./attention";
import type { PendingDecision } from "./gate";
import { DEFAULT_QUIET_HOURS, type QuietHours } from "./quietHours";
import { DEFAULT_SPEECH, type SpeechPrefs } from "./speakQuestions";
import { useSpokenQuestions, type SpokenQuestionsInput } from "./useSpokenQuestions";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

class FakeUtterance {
  voice: unknown = null;
  lang = "";
  constructor(readonly text: string) {}
}

interface FakeSynthesis {
  spoken: FakeUtterance[];
  cancels: number;
  speak(utterance: FakeUtterance): void;
  cancel(): void;
  getVoices(): { voiceURI: string; name: string; lang: string; default: boolean }[];
  addEventListener(): void;
  removeEventListener(): void;
}

function fakeSynthesis(): FakeSynthesis {
  return {
    spoken: [],
    cancels: 0,
    speak(utterance) {
      this.spoken.push(utterance);
    },
    cancel() {
      this.cancels++;
    },
    getVoices: () => [
      { voiceURI: "en-voice", name: "English", lang: "en-US", default: true },
      { voiceURI: "de-voice", name: "Deutsch", lang: "de-DE", default: false },
    ],
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

let container: HTMLDivElement;
let root: Root;
let synthesis: FakeSynthesis;
let focused = false;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  synthesis = fakeSynthesis();
  vi.stubGlobal("speechSynthesis", synthesis);
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  focused = false;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function Probe(props: SpokenQuestionsInput) {
  useSpokenQuestions(props);
  return null;
}

const SESSIONS = [
  { id: 1, profileId: "claude", title: "Fix the login" },
  { id: 2, profileId: "claude", title: "Write the docs" },
];

interface Case {
  attention?: [number, AttentionState][];
  reasons?: [number, AttentionReason][];
  pending?: PendingDecision[];
  speech?: Partial<SpeechPrefs>;
  attentionEnabled?: boolean;
  quietHours?: QuietHours;
  screen?: string[];
}

function render(input: Case) {
  act(() => {
    root.render(
      <Probe
        attention={new Map(input.attention ?? [])}
        reasons={new Map(input.reasons ?? [])}
        pending={input.pending ?? []}
        sessions={SESSIONS}
        settings={{
          attentionEnabled: input.attentionEnabled ?? true,
          language: "en",
          quietHours: input.quietHours ?? DEFAULT_QUIET_HOURS,
          speech: { ...DEFAULT_SPEECH, enabled: true, ...input.speech },
        }}
        programName={(id) => (id === "claude" ? "Claude Code" : undefined)}
        screenOf={() => input.screen ?? []}
      />,
    );
  });
}

const said = () => synthesis.spoken.map((utterance) => utterance.text);

describe("useSpokenQuestions", () => {
  it("says which session waits, once per state", () => {
    render({ attention: [[1, "working"]] });
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]] });
    render({ attention: [[1, "attention"]], reasons: [[1, "bell"]] });
    expect(said()).toEqual(["Claude Code 1 is waiting for you."]);
    expect(synthesis.spoken[0]?.lang).toBe("en-US");
  });

  it("reads the question on screen and names the session only when allowed", () => {
    render({
      attention: [[2, "attention"]],
      reasons: [[2, "permission"]],
      speech: { sayName: true },
      screen: ["Do you want to proceed?", "❯ 1. Yes", "  2. No"],
    });
    expect(said()).toEqual(["Write the docs asks: Do you want to proceed?"]);
  });

  it("lets a new question interrupt the announcement still running", () => {
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]] });
    const before = synthesis.cancels;
    const gate: PendingDecision = {
      id: 9,
      sessionId: 1,
      tool: "Edit",
      path: "src/main.ts",
      otherSessions: [2],
      teammates: [],
      reserved: [],
      level: "sameFile",
      lines: [],
      createdAt: 0,
      command: null,
      agents: [],
    };
    render({ attention: [[1, "attention"]], reasons: [[1, "gate"]], pending: [gate] });
    expect(said()).toEqual([
      "Claude Code 1 is waiting for you.",
      "Claude Code 1 wants to change main.ts.",
    ]);
    expect(synthesis.cancels).toBe(before + 1);
  });

  it("stays silent during quiet hours", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 29, 23, 30));
    render({
      attention: [[1, "attention"]],
      reasons: [[1, "quiet"]],
      quietHours: { enabled: true, from: 22 * 60, to: 7 * 60 },
    });
    expect(said()).toEqual([]);
  });

  it("speaks outside quiet hours", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 29, 12, 0));
    render({
      attention: [[1, "attention"]],
      reasons: [[1, "quiet"]],
      quietHours: { enabled: true, from: 22 * 60, to: 7 * 60 },
    });
    expect(said()).toHaveLength(1);
  });

  it("stays silent while the window is in front, unless chosen otherwise", () => {
    focused = true;
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]] });
    expect(said()).toEqual([]);
    render({
      attention: [[2, "attention"]],
      reasons: [[2, "quiet"]],
      speech: { onlyInBackground: false },
    });
    expect(said()).toEqual(["Claude Code 2 is waiting for you."]);
  });

  it("stays silent with reading aloud or the master switch off", () => {
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]], speech: { enabled: false } });
    render({ attention: [[2, "attention"]], reasons: [[2, "quiet"]], attentionEnabled: false });
    expect(said()).toEqual([]);
  });

  it("does not read an ended session", () => {
    render({ attention: [[1, "attention"]], reasons: [[1, "exit"]] });
    expect(said()).toEqual([]);
  });

  it("stops speaking when turned off", () => {
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]] });
    const before = synthesis.cancels;
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]], speech: { enabled: false } });
    expect(synthesis.cancels).toBeGreaterThan(before);
  });

  it("stays silent for a session that already waited when reading aloud was turned on", () => {
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]], speech: { enabled: false } });
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]] });
    expect(said()).toEqual([]);
    render({
      attention: [
        [1, "attention"],
        [2, "attention"],
      ],
      reasons: [
        [1, "quiet"],
        [2, "quiet"],
      ],
    });
    expect(said()).toEqual(["Claude Code 2 is waiting for you."]);
  });

  it("stops speaking when the main window goes away", () => {
    render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]] });
    const before = synthesis.cancels;
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
    expect(synthesis.cancels).toBeGreaterThan(before);
  });

  it("does nothing where the webview has no speech", () => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, "speechSynthesis");
    expect(() => {
      render({ attention: [[1, "attention"]], reasons: [[1, "quiet"]] });
    }).not.toThrow();
    expect(said()).toEqual([]);
  });
});
