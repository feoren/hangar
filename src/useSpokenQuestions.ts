// Reads waiting sessions aloud in the main window (speakQuestions.ts, ADR 0031). Hears every
// change of the attention, its reasons and the pending gate decisions; speaks only with the
// master switch and reading aloud on, outside quiet hours and, if so chosen, only while the
// window is not in front.

import { useCallback, useEffect, useRef } from "react";

import type { AttentionReason, AttentionState } from "./attention";
import type { PendingDecision } from "./gate";
import { createTranslator, type Language } from "./i18n";
import { isQuietTime, type QuietHours } from "./quietHours";
import {
  announcement,
  questionLine,
  QuestionAnnouncer,
  spokenKind,
  spokenName,
  stateKey,
  type SpeechPrefs,
  type Speaker,
  type SpokenWait,
} from "./speakQuestions";
import { webSpeaker } from "./speech";

export interface SpokenQuestionsInput {
  attention: ReadonlyMap<number, AttentionState>;
  reasons: ReadonlyMap<number, AttentionReason>;
  /** Pending gate decisions, oldest first. */
  pending: readonly PendingDecision[];
  sessions: readonly { id: number; profileId: string; title: string }[];
  settings: {
    attentionEnabled: boolean;
    language: Language;
    quietHours: QuietHours;
    speech: SpeechPrefs;
  };
  /** The program's name for a profile id ("Claude Code"). */
  programName: (profileId: string) => string | undefined;
  /** The newest screen lines of a session, read only when its wait is spoken. */
  screenOf: (id: number) => readonly string[];
  /** For tests; the webview's speech synthesis otherwise. */
  speaker?: Speaker;
}

/** Is the user looking at the window? Visible and with keyboard focus (as in App.tsx). */
function windowWatched(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function useSpokenQuestions(input: SpokenQuestionsInput): void {
  const latest = useRef(input);
  // Declared first, so the announcing effect below reads this render's values.
  useEffect(() => {
    latest.current = input;
  });
  // Made in the first effect that needs it: the speaker reads the newest settings from `latest`.
  const announcerRef = useRef<QuestionAnnouncer | null>(null);
  const announcer = useCallback((): QuestionAnnouncer => {
    announcerRef.current ??= new QuestionAnnouncer(
      latest.current.speaker ??
        webSpeaker(() => ({
          language: latest.current.settings.language,
          voice: latest.current.settings.speech.voice,
        })),
    );
    return announcerRef.current;
  }, []);
  const { attention, reasons, pending, settings } = input;
  const active = settings.attentionEnabled && settings.speech.enabled;

  useEffect(() => {
    const current = latest.current;
    const decisions = new Map<number, PendingDecision>();
    for (const decision of pending) {
      if (!decisions.has(decision.sessionId)) decisions.set(decision.sessionId, decision);
    }
    const kinds = new Map<number, ReturnType<typeof spokenKind>>();
    const waiting = new Map<number, string>();
    for (const [id, state] of attention) {
      const kind = spokenKind(state, reasons.get(id));
      if (kind === null) continue;
      kinds.set(id, kind);
      waiting.set(id, stateKey(kind, decisions.get(id) ?? null));
    }
    const { speech, quietHours, language } = current.settings;
    const allowed =
      active &&
      !isQuietTime(quietHours, new Date()) &&
      !(speech.onlyInBackground && windowWatched());
    announcer().update(waiting, allowed, (fresh) => {
      const waits = fresh.map((id): SpokenWait => ({
        kind: kinds.get(id) ?? "waiting",
        name: spokenName(current.sessions, current.programName, id, speech.sayName),
        decision: decisions.get(id) ?? null,
        question: fresh.length === 1 ? questionLine(current.screenOf(id)) : null,
      }));
      return announcement(waits, createTranslator(language));
    });
  }, [announcer, attention, reasons, pending, active]);

  // Turned off: what is still being said stops at once.
  useEffect(() => {
    if (!active) announcerRef.current?.stop();
  }, [active]);
  useEffect(
    () => () => {
      announcerRef.current?.stop();
    },
    [],
  );
}
