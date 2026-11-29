// Reading waiting sessions aloud (ADR 0031): when a session starts waiting for an answer, Hangar
// can say which one waits and, when known, what it asks or which tool it wants, through the
// webview's speech synthesis (speech.ts). Together with dictation this makes Hangar usable hands
// free. Off by default, only offered where the webview has voices, silent during quiet hours.
// Each waiting state is spoken once; a new one interrupts the announcement before it. Pure: the
// speaker and the screen come in from outside.

import type { AttentionReason, AttentionState } from "./attention";
import { ruleText, type PendingDecision } from "./gate";
import type { Language, Translate } from "./i18n";
import { revealInvisible } from "./invisible";
import { looksLikeQuestion } from "./promptGuard";

export interface SpeechPrefs {
  /** Read waiting sessions aloud; off by default. */
  enabled: boolean;
  /** `voiceURI` of the chosen voice; `null` picks one for the interface language. */
  voice: string | null;
  /** Speak only while the Hangar window is not in front. */
  onlyInBackground: boolean;
  /**
   * Name the session by its name (which may hold the first prompt) instead of its program and
   * number, like `includeTitle` of the push (phonePush.ts).
   */
  sayName: boolean;
}

export const DEFAULT_SPEECH: SpeechPrefs = {
  enabled: false,
  voice: null,
  onlyInBackground: true,
  sayName: false,
};

/** Stored speech settings; anything invalid falls back to the defaults field by field. */
export function parseSpeechPrefs(raw: unknown): SpeechPrefs {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return DEFAULT_SPEECH;
  const flag = (key: "enabled" | "onlyInBackground" | "sayName"): boolean => {
    const value: unknown = Reflect.get(raw, key);
    return typeof value === "boolean" ? value : DEFAULT_SPEECH[key];
  };
  const voice: unknown = Reflect.get(raw, "voice");
  return {
    enabled: flag("enabled"),
    voice: typeof voice === "string" && voice !== "" && voice.length <= 512 ? voice : null,
    onlyInBackground: flag("onlyInBackground"),
    sayName: flag("sayName"),
  };
}

/** What the settings and the speaker need of a `SpeechSynthesisVoice`. */
export interface VoiceInfo {
  voiceURI: string;
  name: string;
  /** BCP 47 tag such as "de-DE"; some engines use "_" instead of "-". */
  lang: string;
  default: boolean;
}

/** The primary subtag of a voice's language, lowercase: "de" for "de-AT" and "de_DE". */
function primaryTag(lang: string): string {
  return lang.split(/[-_]/u)[0]?.toLowerCase() ?? "";
}

/**
 * The voices that speak `language`, the engine's default first; every voice when none does, so
 * there is always something to choose.
 */
export function voicesFor<V extends VoiceInfo>(voices: readonly V[], language: Language): V[] {
  const matching = voices.filter((voice) => primaryTag(voice.lang) === language);
  const list = matching.length > 0 ? matching : [...voices];
  return list.sort((a, b) => Number(b.default) - Number(a.default));
}

/**
 * The voice to speak with: the chosen one while the engine still has it, otherwise the first
 * voice for `language`; `null` without voices (the engine then picks by the utterance's `lang`).
 */
export function pickVoice<V extends VoiceInfo>(
  voices: readonly V[],
  language: Language,
  chosen: string | null,
): V | null {
  const stored = chosen === null ? undefined : voices.find((voice) => voice.voiceURI === chosen);
  return stored ?? voicesFor(voices, language)[0] ?? null;
}

/** What a waiting session waits for, as far as it is spoken. */
export type SpokenKind = "waiting" | "permission" | "gate";

/**
 * The kind of wait worth reading aloud; `null` for a session that works, rests or has ended (an
 * ended process asks nothing).
 */
export function spokenKind(
  state: AttentionState | undefined,
  reason: AttentionReason | null | undefined,
): SpokenKind | null {
  if (state !== "attention") return null;
  switch (reason) {
    case "gate":
      return "gate";
    case "permission":
      return "permission";
    case "quiet":
    case "bell":
      return "waiting";
    default:
      return null;
  }
}

/**
 * One key per waiting state: the same key again is the same state and stays silent. A gate
 * decision counts by its id, so the next held edit of the same session is a new question.
 */
export function stateKey(kind: SpokenKind, decision: PendingDecision | null): string {
  return kind === "gate" && decision !== null ? `gate:${String(decision.id)}` : kind;
}

/** Spoken texts stay short: a long question is cut at a word boundary. */
export const SPOKEN_MAX_CHARS = 120;

/** `text` with runs of white space collapsed, cut to `max` characters at a word with "…". */
export function shorten(text: string, max: number = SPOKEN_MAX_CHARS): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Frame and pointer characters at the start or end of a screen line ("│ ❯ Do you…? │"). */
const FRAME = /^[\s│┃|╭╮╰╯─━❯›>▶►▸●→*]+|[\s│┃|╭╮╰╯─━]+$/gu;

/**
 * The question on screen, when the newest lines show one (promptGuard.ts): the last line that
 * ends with "?", without its frame. `null` when the screen shows no question or none in one line.
 */
export function questionLine(lines: readonly string[]): string | null {
  if (!looksLikeQuestion(lines)) return null;
  const recent = lines.slice(-16);
  for (let index = recent.length - 1; index >= 0; index--) {
    const line = audible(recent[index] ?? "").replace(FRAME, "");
    if (line.endsWith("?") && line.length > 1) return shorten(line);
  }
  return null;
}

/**
 * `text` without invisible characters (invisible.ts): on screen they show as placeholders, aloud
 * they would be read out letter by letter, so they are dropped.
 */
export function audible(text: string): string {
  return revealInvisible(text).replace(/<U\+[0-9A-F]{4,6}>/gu, "");
}

/** The last part of a path, which reads better aloud than the whole path. */
function fileName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

export interface SpokenWait {
  kind: SpokenKind;
  /** How the session is named aloud (spokenName). */
  name: string;
  /** The pending decision of a gate wait, when known. */
  decision: PendingDecision | null;
  /** The question on screen (questionLine), when known. */
  question: string | null;
}

/** The sentence for one waiting session. */
export function waitText(wait: SpokenWait, t: Translate): string {
  const name = wait.name;
  if (wait.kind === "gate" && wait.decision !== null) {
    const { command, path } = wait.decision;
    if (command !== null) {
      const rule = command.rules[0];
      return rule === undefined
        ? t("speech.command", { name })
        : t("speech.commandRule", { name, rule: shorten(ruleText(rule, t)) });
    }
    if (path !== "") {
      return t("speech.edit", { name, file: shorten(audible(fileName(path))) });
    }
  }
  if (wait.question !== null) return t("speech.question", { name, question: wait.question });
  return t(wait.kind === "waiting" ? "speech.waiting" : "speech.permission", { name });
}

/**
 * How a session is named aloud: its name when allowed, otherwise its program and running number
 * among the sessions of that program ("Claude Code 2"), as the push names it (push.rs).
 */
export function spokenName(
  sessions: readonly { id: number; profileId: string; title: string }[],
  programName: (profileId: string) => string | undefined,
  id: number,
  sayName: boolean,
): string {
  const session = sessions.find((s) => s.id === id);
  if (session === undefined) return `#${String(id)}`;
  if (sayName && session.title.trim() !== "") return shorten(audible(session.title), 60);
  const same = sessions
    .filter((s) => s.profileId === session.profileId)
    .map((s) => s.id)
    .sort((a, b) => a - b);
  const program = programName(session.profileId) ?? session.profileId;
  return `${program} ${String(same.indexOf(id) + 1)}`;
}

/** Speaks one text at a time (speech.ts wraps `speechSynthesis`). */
export interface Speaker {
  speak(text: string): void;
  cancel(): void;
}

/**
 * Remembers what each waiting session was last announced for. A state is spoken once, whether
 * it could be heard or not: a wait that began while speaking was not allowed (window in front,
 * quiet hours) stays silent later too, like the desktop notification. Several new waits at once
 * are one sentence; a new wait cancels the announcement still running, so nothing stacks up.
 */
export class QuestionAnnouncer {
  private readonly spoken = new Map<number, string>();
  /** The session the last announcement was about, to stop it once that session is answered. */
  private speaking: number | null = null;

  constructor(private readonly speaker: Speaker) {}

  /**
   * `waiting`: every session that waits now with its state key (stateKey). `compose` makes the
   * sentence for the sessions whose state is new; it is only called when speaking is `allowed`.
   */
  update(
    waiting: ReadonlyMap<number, string>,
    allowed: boolean,
    compose: (fresh: readonly number[]) => string,
  ): void {
    for (const id of [...this.spoken.keys()]) {
      if (waiting.has(id)) continue;
      this.spoken.delete(id);
      if (this.speaking === id) this.stop();
    }
    const fresh: number[] = [];
    for (const [id, key] of waiting) {
      if (this.spoken.get(id) === key) continue;
      this.spoken.set(id, key);
      fresh.push(id);
    }
    if (!allowed || fresh.length === 0) return;
    this.speaker.cancel();
    this.speaker.speak(compose(fresh));
    this.speaking = fresh.length === 1 ? (fresh[0] ?? null) : null;
  }

  /** Stops what is being said, for example when reading aloud is turned off. */
  stop(): void {
    this.speaker.cancel();
    this.speaking = null;
  }
}

/** The sentence for the new waits of one update: one session by name, several by count. */
export function announcement(fresh: readonly SpokenWait[], t: Translate): string {
  const first = fresh[0];
  if (fresh.length === 1 && first !== undefined) return waitText(first, t);
  return t("speech.many", { count: fresh.length });
}
