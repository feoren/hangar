// @vitest-environment happy-dom

// "Read aloud who is waiting": offered only where the webview speaks and has a voice, the voices
// of the interface language first, and the details only while it is on.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { defaultSettings, type Settings } from "./settings";
import { SpeechSettings } from "./SpeechSettings";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

type Voice = { voiceURI: string; name: string; lang: string; default: boolean };

class FakeUtterance {
  voice: unknown = null;
  lang = "";
  constructor(readonly text: string) {}
}

function fakeSynthesis(initial: Voice[]) {
  let voices = initial;
  const listeners = new Set<() => void>();
  const spoken: FakeUtterance[] = [];
  return {
    spoken,
    speak(utterance: FakeUtterance) {
      this.spoken.push(utterance);
    },
    cancel: () => undefined,
    getVoices: () => voices,
    addEventListener: (_: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_: string, listener: () => void) => {
      listeners.delete(listener);
    },
    load(next: Voice[]) {
      voices = next;
      for (const listener of listeners) listener();
    },
  };
}

const VOICES: Voice[] = [
  { voiceURI: "en-voice", name: "English voice", lang: "en-US", default: true },
  { voiceURI: "de-voice", name: "Deutsche Stimme", lang: "de-DE", default: false },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

function render(settings: Settings, onChange: (patch: Partial<Settings>) => void = vi.fn()) {
  act(() => {
    root.render(
      <I18nContext.Provider value={createTranslator(settings.language)}>
        <SpeechSettings settings={settings} onChange={onChange} />
      </I18nContext.Provider>,
    );
  });
}

describe("SpeechSettings", () => {
  it("is not offered without speech synthesis", () => {
    Reflect.deleteProperty(window, "speechSynthesis");
    render(defaultSettings("en"));
    expect(container.textContent).toBe("");
  });

  it("is not offered while the engine has no voice, and appears once one loads", () => {
    const synthesis = fakeSynthesis([]);
    vi.stubGlobal("speechSynthesis", synthesis);
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    render(defaultSettings("en"));
    expect(container.textContent).toBe("");
    act(() => {
      synthesis.load(VOICES);
    });
    expect(container.textContent).toContain("Read aloud who is waiting");
  });

  it("is off by default and shows its details only while on", () => {
    vi.stubGlobal("speechSynthesis", fakeSynthesis(VOICES));
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    const settings = defaultSettings("en");
    render(settings);
    expect(settings.speech.enabled).toBe(false);
    expect(container.querySelector("#speech-voice")).toBeNull();
    render({ ...settings, speech: { ...settings.speech, enabled: true } });
    expect(container.querySelector("#speech-voice")).not.toBeNull();
    expect(container.textContent).toContain("Only when Hangar is in the background");
    expect(container.textContent).toContain("Read session names aloud");
  });

  it("offers the voices of the interface language and stores the choice", () => {
    vi.stubGlobal(
      "speechSynthesis",
      fakeSynthesis([
        ...VOICES,
        { voiceURI: "de-2", name: "Zweite", lang: "de-AT", default: false },
      ]),
    );
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    const onChange = vi.fn();
    const settings = defaultSettings("de");
    render({ ...settings, speech: { ...settings.speech, enabled: true } }, onChange);
    const select = container.querySelector<HTMLSelectElement>("#speech-voice");
    expect([...(select?.options ?? [])].map((option) => option.value)).toEqual([
      "de-voice",
      "de-2",
    ]);
    act(() => {
      if (select === null) return;
      select.value = "de-2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith({
      speech: { ...settings.speech, enabled: true, voice: "de-2" },
    });
  });

  it("plays a sample with the chosen voice", () => {
    const synthesis = fakeSynthesis(VOICES);
    vi.stubGlobal("speechSynthesis", synthesis);
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    const settings = defaultSettings("en");
    render({ ...settings, speech: { ...settings.speech, enabled: true } });
    const button = [...container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Preview",
    );
    act(() => {
      button?.click();
    });
    expect(synthesis.spoken.map((utterance) => utterance.text)).toEqual([
      "Claude Code 1 is waiting for you.",
    ]);
    expect(synthesis.spoken[0]?.voice).toBe(VOICES[0]);
  });
});
