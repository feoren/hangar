// Routing a terminal capture and the daily review to Hangar Note (ADR 0027). The backend
// (`hangar_note_routing.rs`) decides; this module reads its answer and runs the window's steps.
// The rule is the backend's: Hangar writes a note itself only when nothing reached Hangar Note,
// and after an answer that leaves it open the person decides, with one click, once.

import { backendErrorText, splitBackendError } from "./backendError";
import { t } from "./i18n";

/** The answer of `hangar_note_capture` and `hangar_note_create`. */
export type Routed =
  | { kind: "saved"; id: string | null }
  /** Hangar Note started with the text and shows it. */
  | { kind: "started" }
  /** Nothing reached Hangar Note: Hangar writes it itself. */
  | { kind: "own" };

/** What came of handing something to Hangar Note. */
export type Handoff =
  | Routed
  /** It went out, but nothing says whether it arrived. */
  | { kind: "unconfirmed" }
  /** Hangar Note refused it; `message` in the window's words. */
  | { kind: "failed"; message: string };

const OWN: Routed = { kind: "own" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function keysAre(value: object, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/**
 * The backend's answer, strictly; `null` for anything else. The call came back without an error,
 * so the backend may have handed the note over: an answer that cannot be read is never taken as
 * `own`, which could write the note twice.
 */
export function parseRouted(value: unknown): Routed | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const kind: unknown = Reflect.get(value, "kind");
  if (kind === "saved" && keysAre(value, ["kind", "id"])) {
    const id: unknown = Reflect.get(value, "id");
    if (id === null) return { kind: "saved", id: null };
    if (typeof id === "string" && UUID.test(id)) return { kind: "saved", id };
    return null;
  }
  if ((kind === "started" || kind === "own") && keysAre(value, ["kind"])) return { kind };
  return null;
}

/**
 * Sends with `send` and reads the outcome. A coded Hangar Note error is shown, or offered for
 * "Save in Hangar instead" when unconfirmed; an error without a code comes from the checks before
 * anything was sent (window, focus, a refused call), so Hangar writes it itself.
 */
export async function handOff(send: () => Promise<unknown>): Promise<Handoff> {
  let answer: unknown;
  try {
    answer = await send();
  } catch (error) {
    if (typeof error !== "string") return OWN;
    const { code } = splitBackendError(error);
    if (code === "hangar_note_unconfirmed") return { kind: "unconfirmed" };
    if (code?.startsWith("hangar_note_") === true) {
      return { kind: "failed", message: backendErrorText(error) };
    }
    return OWN;
  }
  return parseRouted(answer) ?? { kind: "unconfirmed" };
}

/** `run` on the first call only; every later call gets the first call's promise. */
export function once(run: () => Promise<void>): () => Promise<void> {
  let first: Promise<void> | null = null;
  return () => {
    first ??= run();
    return first;
  };
}

/** The window's steps for a terminal capture. */
export interface CaptureSteps {
  /** A note is open in the notes area: the capture goes into it, in Hangar. */
  noteOpen: boolean;
  /** Asks the backend (`api.hangarNoteCapture`). */
  send: () => Promise<unknown>;
  /** Hangar's own way: into the notes area as before. */
  own: () => Promise<void>;
  /** A short confirmation. */
  hint: (text: string) => void;
  /**
   * "Handing over to Hangar Note …" while the handover takes longer than a moment (starting
   * Hangar Note can take seconds), `null` once it is over.
   */
  progress: (text: string | null) => void;
  /** Offers "Save in Hangar instead"; `saveHere` writes once, however often it is called. */
  offerSaveHere: (saveHere: () => Promise<void>) => void;
  fail: (message: string) => void;
}

/** How long a handover runs before the window says it is handing over. */
export const HANDOVER_HINT_MS = 300;

/** "Add selection to note": into the open note, else to Hangar Note, else Hangar's own way. */
export async function routeCapture(steps: CaptureSteps): Promise<void> {
  if (steps.noteOpen) {
    await steps.own();
    return;
  }
  // Only after a moment: without Hangar Note the answer comes at once and nothing flickers.
  const hint = { shown: false };
  const timer = setTimeout(() => {
    hint.shown = true;
    steps.progress(t("hangarNote.handingOver"));
  }, HANDOVER_HINT_MS);
  let outcome: Handoff;
  try {
    outcome = await handOff(steps.send);
  } finally {
    clearTimeout(timer);
    if (hint.shown) steps.progress(null);
  }
  switch (outcome.kind) {
    case "saved":
      steps.hint(t("hangarNote.saved"));
      return;
    case "started":
      steps.hint(t("hangarNote.captureStarting"));
      return;
    case "own":
      await steps.own();
      return;
    case "unconfirmed":
      steps.offerSaveHere(once(steps.own));
      return;
    case "failed":
      steps.fail(outcome.message);
      return;
  }
}

/** Where the daily review went. */
export type ReviewSaved =
  | { kind: "here" }
  | { kind: "hangarNote" }
  /** Not confirmed by Hangar Note; `saveHere` writes it in Hangar, once. */
  | { kind: "unconfirmed"; saveHere: () => Promise<void> };

/**
 * "Add to notes" of the daily review: to Hangar Note, else Hangar's own way (`own`). A refusal
 * is thrown with its text, as the own way's errors are.
 */
export async function routeReview(
  send: () => Promise<unknown>,
  own: () => Promise<void>,
): Promise<ReviewSaved> {
  const outcome = await handOff(send);
  switch (outcome.kind) {
    case "saved":
    case "started":
      return { kind: "hangarNote" };
    case "own":
      await own();
      return { kind: "here" };
    case "unconfirmed":
      return { kind: "unconfirmed", saveHere: once(own) };
    case "failed":
      throw new Error(outcome.message);
  }
}
