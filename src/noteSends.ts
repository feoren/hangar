// Texts Hangar Note sent into a session over Hangar's local channel (ADR 0035). None reaches the
// terminal on its own: each waits below its session's row as a card the person pastes with one
// click, never with Enter, or discards. The backend keeps them (note_sends.rs); this file reads
// its answer and gives each row its cards in the shape of a waiting message, so they show with
// the same card (WaitingMessages.tsx). Pure.

import type { WaitingMessage } from "./partnerInbox";

/** The backend's `NoteSend`. */
export interface NoteSend {
  id: number;
  /** The session whose row shows the card. */
  session: number;
  /** Where the text came from in Hangar Note, checked by the backend; `null` when not given. */
  source: string | null;
  /** Cleaned by the backend; pasted exactly so. */
  text: string;
  /** Unix time in milliseconds when it arrived. */
  at: number;
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function noteSend(value: unknown): NoteSend | null {
  if (typeof value !== "object" || value === null) return null;
  const id: unknown = Reflect.get(value, "id");
  const session: unknown = Reflect.get(value, "session");
  const source: unknown = Reflect.get(value, "source");
  const text: unknown = Reflect.get(value, "text");
  const at: unknown = Reflect.get(value, "at");
  if (!positiveId(id) || typeof session !== "number" || !Number.isSafeInteger(session)) {
    return null;
  }
  if (typeof text !== "string" || text.trim() === "") return null;
  if (source !== null && (typeof source !== "string" || source.trim() === "")) return null;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return { id, session, source, text, at };
}

/** The backend's answer; a malformed entry is left out, anything else malformed reads as none. */
export function parseNoteSends(value: unknown): NoteSend[] {
  if (!Array.isArray(value)) return [];
  return value.map(noteSend).filter((send): send is NoteSend => send !== null);
}

/**
 * The cards each row shows, oldest first, without the ones the person just discarded. `title`
 * names the card's head: Hangar Note, with the source when there is one.
 */
export function noteSendRows(
  sends: readonly NoteSend[],
  hidden: ReadonlySet<number>,
  title: (source: string | null) => string,
): Map<number, WaitingMessage[]> {
  const rows = new Map<number, WaitingMessage[]>();
  for (const send of sends) {
    if (hidden.has(send.id)) continue;
    const card: WaitingMessage = {
      id: send.id,
      from: "Hangar Note",
      to: "",
      text: send.text,
      at: send.at,
      title: title(send.source),
    };
    const row = rows.get(send.session);
    if (row === undefined) rows.set(send.session, [card]);
    else row.push(card);
  }
  return rows;
}
