// Saving private notes next to Hangar Note (ADR 0025): one slot per note, outside every panel.
//
// Each note (folder and id) has its own slot with the newest text not yet on disk, the version a
// write expects, and at most one write on its way. Typing in one note never touches another
// note's slot, so a failed save cannot be replaced by the next note's input. The slot keeps
// trying on its own with a growing pause while the failure passes (the other app holds the
// notes); a panel only puts text in, asks for a write, and waits for one attempt when it leaves
// the note. A slot without an editor ("alone") turns a conflict into a copy of its own and ends,
// when nothing works, with a copy in the General area. Quitting makes one more attempt per note
// and then goes straight to the General copy.

import type { NoteFolder } from "./api";
import {
  GENERAL_FOLDER,
  noteKey,
  parseNoteWrite,
  retriesSave,
  SAVE_RETRIES,
  saveRetryDelay,
} from "./notes";

export interface NoteRef {
  folder: NoteFolder;
  id: string;
}

/** The backend calls a slot makes; `api` in the app, mocks in tests. */
export interface SaveBackend {
  write: (
    folder: NoteFolder,
    id: string,
    text: string,
    expected: string | null,
  ) => Promise<unknown>;
  create: (folder: NoteFolder, title: string) => Promise<unknown>;
  /** Moves a note to the trash only while it is still at `expected` (never a written one). */
  remove: (folder: NoteFolder, id: string, expected: string) => Promise<unknown>;
  givenUp: (reason: "busy" | "refused" | "failed") => Promise<unknown>;
}

export type SaveEvent =
  /** The text is on disk at `version`. */
  | { kind: "saved"; note: NoteRef; text: string; version: string | null }
  /**
   * The note changed elsewhere (`version`) or is gone there (`null`): nothing is written until
   * the person answers (`keepMine`, `takeTheirs`), or the slot is alone and copies the text.
   */
  | { kind: "conflict"; note: NoteRef; text: string; version: string | null }
  /** An attempt failed; the slot tries again on its own while the failure passes. */
  | { kind: "failed"; note: NoteRef; error: unknown }
  /** The text was kept as a note of its own (`copy`), next to the other version. */
  | { kind: "copied"; note: NoteRef; copy: NoteRef; title: string }
  /**
   * The text now lives in `by`: "Keep my version" of a note deleted elsewhere, or a shared note
   * whose file changed elsewhere, kept by the backend as a new note titled `title` (ADR 0036).
   */
  | { kind: "replaced"; note: NoteRef; by: NoteRef; version: string | null; title?: string }
  /** Nothing worked, not even the General copy; the backend was told without the text. */
  | { kind: "givenUp"; note: NoteRef };

/**
 * The version of an empty note: SHA-256 of the empty input, as both apps compute it (ADR 0025,
 * "Shared rules"). A note a slot made is empty until written; removing it with this version
 * leaves it alone once the other app wrote into it.
 */
export const EMPTY_VERSION = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** One attempt, then the General copy, then giving up: the longest a quit waits. */
export const QUIT_WAIT_MS = 7000;

/**
 * At most this many new notes are made for one text when each changed elsewhere before the text
 * was in it; then the attempt fails and the text waits for the next one.
 */
export const MAX_FRESH_NOTES = 3;

/** A note made for a text. */
interface MadeNote {
  id: string;
  /**
   * The version its next write expects: the empty note at first, then what the last write
   * answered. Never unchecked, so text another writer put there meanwhile is never overwritten.
   */
  version: string | null;
  written: boolean;
}

interface Made extends MadeNote {
  /** `replace`: the new home of a note deleted elsewhere; `copy`: "my version" next to it. */
  purpose: "replace" | "copy";
}

type WriteCall = SaveBackend["write"];

/**
 * Writes `text` into `made`, a note made for it (security review N2). Between making it and the
 * first write Hangar Note (its watcher) or a sync may write into it; the write expects
 * `made.version`, so that text is never overwritten. The note is then left to the other writer and
 * `renew` makes another one for the text, up to `MAX_FRESH_NOTES` in all.
 */
async function writeMade<M extends MadeNote>(
  write: WriteCall,
  folder: NoteFolder,
  first: M,
  text: string,
  renew: () => Promise<M>,
): Promise<M> {
  let made = first;
  for (let count = 1; ; count += 1) {
    const answer = parseNoteWrite(await write(folder, made.id, text, made.version));
    // A shared note changed elsewhere: the backend kept the text in a note of its own.
    if (answer?.kind === "copied") {
      return { ...made, id: answer.id, version: answer.version, written: true };
    }
    if (answer?.kind !== "changed") {
      made.version = answer?.version ?? null;
      made.written = true;
      return made;
    }
    if (count >= MAX_FRESH_NOTES) throw new Error("every new note changed elsewhere");
    made = await renew();
  }
}

/** A new, empty note in `folder` to write into. */
async function createEmpty(
  backend: Pick<SaveBackend, "create">,
  folder: NoteFolder,
  title: string,
): Promise<MadeNote> {
  const id = await backend.create(folder, title);
  if (typeof id !== "string") throw new Error("no note id");
  return { id, version: EMPTY_VERSION, written: false };
}

/**
 * A new note in `folder` with `text` (the daily review's "Add to notes"), written only while it is
 * still empty; its id.
 */
export async function writeNewNote(
  backend: Pick<SaveBackend, "create" | "write">,
  folder: NoteFolder,
  title: string,
  text: string,
): Promise<string> {
  const made = () => createEmpty(backend, folder, title);
  return (await writeMade(backend.write, folder, await made(), text, made)).id;
}

interface Slot {
  note: NoteRef;
  title: string;
  copyTitle: string;
  /** Newest text not on disk yet; `null` when nothing waits. */
  waiting: string | null;
  /** The text of the write on its way, `null` without one. An editor opened meanwhile shows it. */
  sending: string | null;
  /** The version the next write expects; `null`: unknown, written unchecked. */
  base: string | null;
  /** The text known to be on disk. */
  onDisk: string | undefined;
  inFlight: Promise<void> | null;
  attempt: number;
  timer: ReturnType<typeof setTimeout> | null;
  conflict: { version: string | null } | null;
  /** "Keep my version" is on its way. */
  resolving: boolean;
  /** No editor shows the note: a conflict is copied, a failure ends in the General area. */
  alone: boolean;
  /** The note made for this text; every later try writes into it instead of making another. */
  made: Made | null;
  /** The first failure of the current text, for the reason given when it is given up. */
  failure: unknown;
  /** Trying again is over: the next step is the last one (`toGeneral`). */
  final: boolean;
}

export interface OpenNote {
  version: string | null;
  text: string;
  title: string;
  copyTitle: string;
}

export class SaveCoordinator {
  private readonly slots = new Map<string, Slot>();
  private readonly listeners = new Set<(event: SaveEvent) => void>();
  private readonly tracked = new Set<Promise<unknown>>();
  private quitting = false;

  constructor(private readonly backend: SaveBackend) {}

  /** Forgets every slot and stops its pauses; a fresh start, as each test needs one. */
  clear(): void {
    for (const slot of this.slots.values()) this.clearTimer(slot);
    this.slots.clear();
    this.tracked.clear();
  }

  subscribe(listener: (event: SaveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * An editor shows `note`, read at `version` with `text`. A slot still holding unsaved text or a
   * conflict (left earlier and still trying) keeps it; its text is returned so the editor shows
   * that instead of the older disk text.
   */
  open(note: NoteRef, read: OpenNote): string | null {
    const slot = this.slot(note, read.title, read.copyTitle);
    slot.alone = false;
    // Attached again: a failure waits in the editor, it no longer ends in the General area.
    slot.final = false;
    slot.title = read.title;
    slot.copyTitle = read.copyTitle;
    if (slot.waiting !== null || slot.conflict !== null || slot.inFlight !== null) {
      // The newest text of the note: what waits, else what is on its way. Showing the older disk
      // text here would let the next input write over the text on its way once it is saved.
      return slot.waiting ?? slot.sending;
    }
    slot.base = read.version;
    slot.onDisk = read.text;
    return null;
  }

  /** A newer read from disk replaced the editor's text (nothing waited). */
  reread(note: NoteRef, version: string | null, text: string): void {
    const slot = this.slots.get(noteKey(note));
    if (slot === undefined || this.busy(slot)) return;
    slot.base = version;
    slot.onDisk = text;
  }

  /** The newest text of `note`; written by `flush` (the panel waits a moment after typing). */
  put(note: NoteRef, text: string, title = "", copyTitle = title): void {
    const slot = this.slot(note, title, copyTitle);
    slot.waiting = text;
    slot.attempt = 0;
    slot.failure = null;
    slot.final = false;
  }

  /** Writes the waiting text now, without waiting for a pause that is running. */
  flush(note: NoteRef): void {
    const slot = this.slots.get(noteKey(note));
    if (slot === undefined) return;
    this.clearTimer(slot);
    this.run(slot);
  }

  /**
   * Writes now and waits for that one attempt, at most `timeoutMs`. `true` when nothing of the
   * note waits any more (saved, or nothing to save); a conflict or a failure answers `false`.
   */
  async drain(note: NoteRef, timeoutMs: number): Promise<boolean> {
    this.flush(note);
    const slot = this.slots.get(noteKey(note));
    if (slot === undefined) return true;
    if (slot.inFlight !== null) await withTimeout(slot.inFlight, timeoutMs);
    return !this.busy(slot);
  }

  /**
   * The editor left `note`. What still waits goes on alone: a failure keeps trying and ends in
   * the General area, a conflict is kept as a copy. `true` when nothing waits.
   */
  release(note: NoteRef): boolean {
    const slot = this.slots.get(noteKey(note));
    if (slot === undefined) return true;
    slot.alone = true;
    if (!this.busy(slot)) {
      this.slots.delete(noteKey(note));
      return true;
    }
    if (slot.failure !== null && slot.timer === null && !retriesSave(slot.failure)) {
      slot.final = true;
    }
    if (slot.inFlight === null && slot.timer === null) this.run(slot);
    return false;
  }

  /**
   * The person deleted the note: nothing of it is saved any more. A write still on its way
   * finishes, but reports nothing and starts nothing after it (`live`).
   */
  drop(note: NoteRef): void {
    const slot = this.slots.get(noteKey(note));
    if (slot === undefined) return;
    this.clearTimer(slot);
    slot.waiting = null;
    slot.conflict = null;
    this.slots.delete(noteKey(note));
  }

  /** "Reload": the person's waiting text and the conflict are dropped. */
  takeTheirs(note: NoteRef): void {
    const slot = this.slots.get(noteKey(note));
    if (slot === undefined || slot.resolving) return;
    this.clearTimer(slot);
    slot.waiting = null;
    slot.conflict = null;
  }

  /**
   * "Keep my version": written over the version on disk, or, for a note deleted elsewhere, into
   * a note made for it (made once; a second try writes into the same one).
   */
  keepMine(note: NoteRef): Promise<void> {
    const slot = this.slots.get(noteKey(note));
    if (slot?.conflict == null || slot.resolving || slot.inFlight !== null) {
      return Promise.resolve();
    }
    const conflict = slot.conflict;
    this.clearTimer(slot);
    slot.resolving = true;
    const text = slot.waiting ?? slot.onDisk ?? "";
    slot.waiting = null;
    slot.sending = text;
    const work = (async () => {
      try {
        if (conflict.version === null) {
          const made = await this.writeIntoMade(slot, "replace", slot.title, text);
          if (!this.live(slot)) return;
          this.moveTo(slot, made.id, text, made.version);
          return;
        }
        const answer = parseNoteWrite(
          await this.backend.write(slot.note.folder, slot.note.id, text, conflict.version),
        );
        if (!this.live(slot)) return;
        if (answer?.kind === "changed") {
          slot.waiting ??= text;
          slot.conflict = { version: answer.version };
          this.emit({
            kind: "conflict",
            note: slot.note,
            text: slot.waiting,
            version: answer.version,
          });
          return;
        }
        if (answer?.kind === "copied") {
          this.movedToCopy(slot, answer, text);
          return;
        }
        slot.conflict = null;
        this.saved(slot, text, answer?.version ?? null);
      } catch (error) {
        if (!this.live(slot)) return;
        slot.waiting ??= text;
        this.emit({ kind: "failed", note: slot.note, error });
        // The question comes back; a slot left meanwhile copies the text instead.
        this.emit({
          kind: "conflict",
          note: slot.note,
          text: slot.waiting,
          version: conflict.version,
        });
      } finally {
        slot.resolving = false;
        slot.inFlight = null;
        slot.sending = null;
      }
      this.next(slot);
    })();
    slot.inFlight = work;
    return work;
  }

  /** Something of `note` is not on disk yet (waiting, on its way, or a conflict). */
  pending(note: NoteRef): boolean {
    const slot = this.slots.get(noteKey(note));
    return slot !== undefined && this.busy(slot);
  }

  /** A conflict of `note` waits for the person. */
  held(note: NoteRef): boolean {
    return this.slots.get(noteKey(note))?.conflict != null;
  }

  /**
   * The conflict of `note` waiting for the person: the version on disk, `null` when the note is
   * gone there; `undefined` without a conflict.
   */
  conflictOf(note: NoteRef): string | null | undefined {
    return this.slots.get(noteKey(note))?.conflict?.version;
  }

  /** The version the next write of `note` expects, `null` when unknown. */
  version(note: NoteRef): string | null {
    return this.slots.get(noteKey(note))?.base ?? null;
  }

  /** The text known to be on disk, `undefined` when unknown. */
  onDisk(note: NoteRef): string | undefined {
    return this.slots.get(noteKey(note))?.onDisk;
  }

  /** Quitting waits for `work` (an answer to a conflict still on its way), like for the saves. */
  track(work: Promise<unknown>): void {
    this.tracked.add(work);
    void work.finally(() => this.tracked.delete(work));
  }

  /**
   * Quitting: every note gets one more attempt and goes straight to the General copy when it
   * fails; waits at most `timeoutMs` for all of them.
   */
  async drainAll(timeoutMs = QUIT_WAIT_MS): Promise<void> {
    this.quitting = true;
    const deadline = Date.now() + timeoutMs;
    try {
      for (const slot of this.slots.values()) {
        slot.alone = true;
        this.clearTimer(slot);
        this.run(slot);
      }
      for (;;) {
        const work: Promise<unknown>[] = [...this.tracked];
        for (const slot of this.slots.values())
          if (slot.inFlight !== null) work.push(slot.inFlight);
        const left = deadline - Date.now();
        if (work.length === 0 || left <= 0) return;
        await withTimeout(Promise.allSettled(work), left);
      }
    } finally {
      this.quitting = false;
    }
  }

  private slot(note: NoteRef, title: string, copyTitle: string): Slot {
    const key = noteKey(note);
    let slot = this.slots.get(key);
    if (slot === undefined) {
      slot = {
        note,
        title,
        copyTitle,
        waiting: null,
        sending: null,
        base: null,
        onDisk: undefined,
        inFlight: null,
        attempt: 0,
        timer: null,
        conflict: null,
        resolving: false,
        alone: false,
        made: null,
        failure: null,
        final: false,
      };
      this.slots.set(key, slot);
    }
    return slot;
  }

  /** The slot is still the note's (not dropped or ended): only then may it report or go on. */
  private live(slot: Slot): boolean {
    return this.slots.get(noteKey(slot.note)) === slot;
  }

  private busy(slot: Slot): boolean {
    return slot.waiting !== null || slot.inFlight !== null || slot.conflict !== null;
  }

  private clearTimer(slot: Slot): void {
    if (slot.timer !== null) clearTimeout(slot.timer);
    slot.timer = null;
  }

  private emit(event: SaveEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  /** The next step of a slot that is free: write, copy a conflict when alone, or finish. */
  private run(slot: Slot): void {
    if (slot.inFlight !== null || slot.resolving || slot.timer !== null) return;
    if (slot.final) {
      this.toGeneral(slot);
      return;
    }
    if (slot.conflict !== null) {
      if (slot.alone || this.quitting) this.copyOut(slot);
      return;
    }
    if (slot.waiting === null) {
      if (slot.alone) this.slots.delete(noteKey(slot.note));
      return;
    }
    const text = slot.waiting;
    slot.waiting = null;
    slot.sending = text;
    slot.inFlight = (async () => {
      try {
        const answer = parseNoteWrite(
          await this.backend.write(slot.note.folder, slot.note.id, text, slot.base),
        );
        if (!this.live(slot)) return;
        if (answer?.kind === "changed") {
          slot.waiting ??= text;
          slot.conflict = { version: answer.version };
          this.emit({
            kind: "conflict",
            note: slot.note,
            text: slot.waiting,
            version: answer.version,
          });
        } else if (answer?.kind === "copied") {
          this.movedToCopy(slot, answer, text);
        } else {
          this.saved(slot, text, answer?.version ?? slot.base);
        }
      } catch (error) {
        if (!this.live(slot)) return;
        // Newer input wins; without it the failed text waits again. Never dropped.
        slot.waiting ??= text;
        this.failed(slot, error);
      } finally {
        slot.inFlight = null;
        slot.sending = null;
      }
      this.next(slot);
    })();
  }

  /** After an attempt: newer text, a conflict of a slot alone, or the end of a slot alone. */
  private next(slot: Slot): void {
    if (this.slots.get(noteKey(slot.note)) !== slot) return;
    if (slot.timer !== null) return;
    // After a failure only the last step may follow at once; trying again waits for its pause
    // (or for new input), so a refusal never runs in a loop.
    const afterSuccess = slot.failure === null;
    if (
      slot.final ||
      (slot.conflict !== null && (slot.alone || this.quitting)) ||
      (afterSuccess && (slot.waiting !== null || slot.alone))
    ) {
      this.run(slot);
    }
  }

  private saved(slot: Slot, text: string, version: string | null): void {
    slot.base = version;
    slot.onDisk = text;
    slot.attempt = 0;
    slot.failure = null;
    this.emit({ kind: "saved", note: slot.note, text, version });
  }

  /**
   * A failed attempt: tried again after a pause while it passes, else the last step for a slot
   * alone. Only decides; the step itself starts in `next`, once the attempt has ended.
   */
  private failed(slot: Slot, error: unknown): void {
    if (!this.live(slot)) return;
    slot.failure ??= error;
    this.emit({ kind: "failed", note: slot.note, error });
    if (this.quitting) {
      slot.final = true;
      return;
    }
    if (retriesSave(error) && slot.attempt < SAVE_RETRIES) {
      const delay = saveRetryDelay(slot.attempt);
      slot.attempt += 1;
      slot.timer = setTimeout(() => {
        slot.timer = null;
        this.run(slot);
      }, delay);
      return;
    }
    // Attached, the text waits in the editor for the next input or for leaving the note.
    if (slot.alone) slot.final = true;
  }

  /** Makes the note for a slot's text once; later tries reuse it. */
  private async make(slot: Slot, purpose: Made["purpose"], title: string): Promise<Made> {
    if (slot.made !== null) return slot.made;
    const made = await createEmpty(this.backend, slot.note.folder, title);
    slot.made = { ...made, purpose };
    return slot.made;
  }

  /**
   * Writes `text` into the note made for the slot (made now if needed), never over text another
   * writer put there; such a note is left to it and the slot makes another (`writeMade`).
   */
  private async writeIntoMade(
    slot: Slot,
    purpose: Made["purpose"],
    title: string,
    text: string,
  ): Promise<Made> {
    const first = await this.make(slot, purpose, title);
    return writeMade(this.backend.write, slot.note.folder, first, text, async () => {
      slot.made = null;
      return this.make(slot, purpose, title);
    });
  }

  /** A conflict with nobody to ask: the text is kept as "my version" next to the other one. */
  private copyOut(slot: Slot): void {
    const text = slot.waiting ?? slot.onDisk ?? "";
    slot.inFlight = (async () => {
      try {
        const made = await this.writeIntoMade(slot, "copy", slot.copyTitle, text);
        if (!this.live(slot)) return;
        if (slot.waiting === text) slot.waiting = null;
        slot.conflict = null;
        this.settle(slot);
        this.emit({
          kind: "copied",
          note: slot.note,
          copy: { folder: slot.note.folder, id: made.id },
          title: slot.copyTitle,
        });
      } catch (error) {
        this.failed(slot, error);
      } finally {
        slot.inFlight = null;
      }
      this.next(slot);
    })();
  }

  /**
   * The last step of a slot alone: the note already made for the text first, else a new note in
   * the General area; an empty "my version" note left over goes to the trash. When that fails
   * too, the text is given up and the backend logs a fixed reason, never the text.
   */
  private toGeneral(slot: Slot): void {
    const text = slot.waiting ?? slot.onDisk ?? "";
    this.clearTimer(slot);
    slot.final = false;
    slot.inFlight = (async () => {
      const made = slot.made;
      try {
        if (made !== null) {
          try {
            const answer = parseNoteWrite(
              await this.backend.write(slot.note.folder, made.id, text, made.version),
            );
            // Changed elsewhere: that note is the other writer's now; the General area next.
            if (answer?.kind !== "changed") {
              if (answer?.kind === "copied") made.id = answer.id;
              made.version = answer?.version ?? null;
              made.written = true;
              if (!this.live(slot)) return;
              this.finish(slot, text, { folder: slot.note.folder, id: made.id });
              return;
            }
          } catch {
            // The General area next.
          }
        }
        if (!this.live(slot)) return;
        const general = () => createEmpty(this.backend, GENERAL_FOLDER, slot.copyTitle);
        const { id } = await writeMade(
          this.backend.write,
          GENERAL_FOLDER,
          await general(),
          text,
          general,
        );
        if (made !== null && !made.written) {
          // Only while still empty: a copy the other app wrote into stays.
          await this.backend
            .remove(slot.note.folder, made.id, EMPTY_VERSION)
            .catch(() => undefined);
        }
        if (!this.live(slot)) return;
        this.finish(slot, text, { folder: GENERAL_FOLDER, id });
      } catch {
        if (!this.live(slot)) return;
        this.slots.delete(noteKey(slot.note));
        this.emit({ kind: "givenUp", note: slot.note });
        await this.backend.givenUp(givenUpReason(slot.failure)).catch(() => undefined);
      } finally {
        slot.inFlight = null;
      }
    })();
  }

  private finish(slot: Slot, text: string, copy: NoteRef): void {
    if (slot.waiting === text) slot.waiting = null;
    slot.conflict = null;
    this.settle(slot);
    this.emit({ kind: "copied", note: slot.note, copy, title: slot.copyTitle });
  }

  /**
   * After a copy: a slot alone ends. One an editor opened again meanwhile lives on with the
   * version it expected, so the next write of the editor's text meets the other app's version
   * as a conflict instead of overwriting it unchecked (a fresh slot would know no version).
   */
  private settle(slot: Slot): void {
    slot.made = null;
    if (slot.alone || this.quitting) this.slots.delete(noteKey(slot.note));
  }

  /**
   * "Keep my version" of a deleted note went into `id`, or the backend kept the text as note `id`
   * titled `title`: the slot lives on under that note.
   */
  private moveTo(
    slot: Slot,
    id: string,
    text: string,
    version: string | null,
    title?: string,
  ): void {
    const by: NoteRef = { folder: slot.note.folder, id };
    this.slots.delete(noteKey(slot.note));
    const moved = this.slot(by, title ?? slot.title, slot.copyTitle);
    moved.alone = slot.alone;
    moved.waiting = slot.waiting;
    moved.base = version;
    moved.onDisk = text;
    slot.waiting = null;
    slot.conflict = null;
    this.emit(
      title === undefined
        ? { kind: "replaced", note: slot.note, by, version }
        : { kind: "replaced", note: slot.note, by, version, title },
    );
    this.next(moved);
  }

  /**
   * The note's file changed elsewhere and the backend kept the text as a note of its own next to
   * that version (shared project notes, ADR 0036): the editor follows it, and the person is told.
   */
  private movedToCopy(
    slot: Slot,
    copy: { id: string; title: string; version: string | null },
    text: string,
  ): void {
    const by: NoteRef = { folder: slot.note.folder, id: copy.id };
    this.moveTo(slot, copy.id, text, copy.version, copy.title);
    this.emit({ kind: "copied", note: slot.note, copy: by, title: copy.title });
  }

  /** A rename moved the note's file from version `from` to `to`: the next write expects `to`. */
  rebase(note: NoteRef, from: string | null, to: string | null): void {
    const slot = this.slots.get(noteKey(note));
    if (slot === undefined || to === null || slot.base !== from) return;
    slot.base = to;
  }
}

/** The fixed word the backend logs for a text given up. */
function givenUpReason(failure: unknown): "busy" | "refused" | "failed" {
  if (typeof failure !== "string") return "failed";
  if (failure.startsWith("[notes_busy] ")) return "busy";
  return retriesSave(failure) ? "failed" : "refused";
}

function withTimeout(work: Promise<unknown>, ms: number): Promise<unknown> {
  return Promise.race([
    work.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
  ]);
}
