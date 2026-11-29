// The webview's speech synthesis (Web Speech API) for reading waiting sessions aloud
// (speakQuestions.ts, ADR 0031). WebView2 and WKWebView bring voices of the system; WebKitGTK may
// lack `speechSynthesis` or report no voices, and then the setting is not offered at all.

import { useEffect, useState } from "react";

import type { Language } from "./i18n";
import { pickVoice, type Speaker } from "./speakQuestions";

/** Checked at run time: the DOM types claim it always exists, an engine without speech lacks it. */
function isSynthesis(value: unknown): value is SpeechSynthesis {
  if (typeof value !== "object" || value === null) return false;
  return ["speak", "cancel", "getVoices", "addEventListener"].every(
    (name) => typeof Reflect.get(value, name) === "function",
  );
}

/** The page's `speechSynthesis`, or `null` where the webview has none. */
export function speechApi(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("SpeechSynthesisUtterance" in window)) return null;
  const api: unknown = Reflect.get(window, "speechSynthesis");
  return isSynthesis(api) ? api : null;
}

/** The voices the engine offers now; empty without the API or before they are loaded. */
export function currentVoices(): SpeechSynthesisVoice[] {
  try {
    return speechApi()?.getVoices() ?? [];
  } catch {
    return [];
  }
}

/**
 * The engine's voices, updated on `voiceschanged` (Chromium loads them after the first call);
 * empty while there are none, so reading aloud is offered only once a voice exists.
 */
export function useSpeechVoices(): readonly SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<readonly SpeechSynthesisVoice[]>(currentVoices);
  useEffect(() => {
    const api = speechApi();
    if (api === null) return;
    const update = () => {
      setVoices(currentVoices());
    };
    update();
    api.addEventListener("voiceschanged", update);
    return () => {
      api.removeEventListener("voiceschanged", update);
    };
  }, []);
  return voices;
}

/** What the speaker reads at each announcement: the interface language and the chosen voice. */
export interface VoiceChoice {
  language: Language;
  voice: string | null;
}

/**
 * A speaker on the webview's `speechSynthesis`. Each text replaces whatever is still spoken
 * (QuestionAnnouncer cancels first), so announcements never queue up. Without the API it stays
 * silent.
 */
export function webSpeaker(choice: () => VoiceChoice): Speaker {
  return {
    speak(text) {
      const api = speechApi();
      if (api === null) return;
      const { language, voice } = choice();
      const utterance = new SpeechSynthesisUtterance(text);
      const picked = pickVoice(api.getVoices(), language, voice);
      if (picked !== null) utterance.voice = picked;
      utterance.lang = picked?.lang ?? language;
      try {
        api.speak(utterance);
      } catch {
        // An engine that refuses (no audio device) only loses this announcement.
      }
    },
    cancel() {
      try {
        speechApi()?.cancel();
      } catch {
        // Nothing to stop.
      }
    },
  };
}
