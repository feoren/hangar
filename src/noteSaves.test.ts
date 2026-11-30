// The save coordinator next to Hangar Note (ADR 0025): one slot per note, its own retries, the
// copy of a conflict nobody can answer, the General copy as the last step, and quitting.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GENERAL_FOLDER } from "./notes";
import {
  EMPTY_VERSION,
  MAX_FRESH_NOTES,
  QUIT_WAIT_MS,
  SaveCoordinator,
  type NoteRef,
  type SaveEvent,
  writeNewNote,
} from "./noteSaves";

const folder = { path: "C:\\work" };
const a: NoteRef = { folder, id: "00000000-0000-4000-8000-00000000000a" };
const b: NoteRef = { folder, id: "00000000-0000-4000-8000-00000000000b" };
const BUSY = "[notes_busy] The notes are busy in another program";
const v = (char: string) => char.repeat(64);

type Write = (f: unknown, id: string, text: string, expected: string | null) => Promise<unknown>;
const write = vi.fn<Write>();
const create = vi.fn<(f: unknown, title: string) => Promise<unknown>>();
const remove = vi.fn<(f: unknown, id: string, expected: string) => Promise<unknown>>();
const givenUp = vi.fn<(reason: string) => Promise<unknown>>();
let saves: SaveCoordinator;
let events: SaveEvent[];

/** A backend answer after `ms`, as a write that waits for the scope lock. */
function later<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve(value);
    }, ms);
  });
}
/** The backend rejects with its message text, not an Error. */
function refusal(reason: string): Promise<never> {
  return vi.fn<() => Promise<never>>().mockRejectedValue(reason)();
}
function refusedAfter(ms: number, reason: string): Promise<never> {
  return later(ms, null).then(() => refusal(reason));
}

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

function open(note: NoteRef, version: string, text = "on disk") {
  saves.open(note, { version, text, title: "Plan", copyTitle: "Plan (my version)" });
}

beforeEach(() => {
  vi.useFakeTimers();
  write.mockReset();
  create.mockReset();
  remove.mockReset().mockResolvedValue(null);
  givenUp.mockReset().mockResolvedValue(null);
  saves = new SaveCoordinator({ write, create, remove, givenUp });
  events = [];
  saves.subscribe((event) => {
    events.push(event);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const writesTo = (note: NoteRef) => write.mock.calls.filter((call) => call[1] === note.id);

describe("SaveCoordinator", () => {
  it("follows the note a shared note's text was kept in when its file changed elsewhere", async () => {
    open(a, v("1"));
    const copy = "00000000-0000-4000-8000-0000000000c1";
    const title = "Plan (other version)";
    write
      .mockResolvedValueOnce({ kind: "copied", id: copy, title, version: v("c") })
      .mockResolvedValue({ kind: "saved", version: v("d") });
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    const moved: NoteRef = { folder, id: copy };
    expect(events.map((event) => event.kind)).toEqual(["replaced", "copied"]);
    expect(events[0]).toMatchObject({ kind: "replaced", by: moved, version: v("c"), title });
    expect(events[1]).toMatchObject({ kind: "copied", copy: moved, title });
    expect(saves.pending(a)).toBe(false);
    expect(saves.version(moved)).toBe(v("c"));
    // The next input goes into the copy, at the version answered.
    saves.put(moved, "mine, more");
    saves.flush(moved);
    await advance(0);
    expect(write).toHaveBeenLastCalledWith(folder, copy, "mine, more", v("c"));
  });

  it("moves the expected version along after a rename, only from the version it had", () => {
    open(a, v("1"));
    saves.rebase(a, v("1"), v("2"));
    expect(saves.version(a)).toBe(v("2"));
    saves.rebase(a, v("1"), v("3"));
    expect(saves.version(a)).toBe(v("2"));
    saves.rebase(a, v("2"), null);
    expect(saves.version(a)).toBe(v("2"));
  });

  it("saves after the other app was busy, at the version it read", async () => {
    open(a, v("a"));
    write.mockRejectedValueOnce(BUSY).mockResolvedValue({ kind: "saved", version: v("1") });
    saves.put(a, "typed");
    saves.flush(a);
    await advance(0);
    expect(saves.pending(a)).toBe(true);
    await advance(500);
    expect(writesTo(a).map((call) => [call[2], call[3]])).toEqual([
      ["typed", v("a")],
      ["typed", v("a")],
    ]);
    expect(saves.pending(a)).toBe(false);
    expect(saves.onDisk(a)).toBe("typed");
    expect(saves.version(a)).toBe(v("1"));
    expect(events.map((event) => event.kind)).toEqual(["failed", "saved"]);
  });

  it("keeps a note's save when another note is typed in while it is on its way (N4)", async () => {
    open(a, v("a"));
    open(b, v("b"));
    write.mockImplementation((_f, id) =>
      id === a.id && writesTo(a).length === 1
        ? refusedAfter(2000, BUSY)
        : Promise.resolve({ kind: "saved", version: v("2") }),
    );
    saves.put(a, "A typed");
    saves.flush(a);
    // The person opens B: one attempt of A is awaited only briefly, then A goes on alone.
    expect(await Promise.race([saves.drain(a, 100), advance(100).then(() => "late")])).not.toBe(
      true,
    );
    saves.release(a);
    saves.put(b, "B typed");
    saves.flush(b);
    await advance(2000 + 500);
    expect(writesTo(b).at(-1)?.[2]).toBe("B typed");
    expect(writesTo(a).map((call) => call[2])).toEqual(["A typed", "A typed"]);
    expect(writesTo(a).at(-1)?.[3]).toBe(v("a"));
    expect(saves.pending(a)).toBe(false);
  });

  it("quits within its wait although the note's scope stays locked (N5)", async () => {
    open(a, v("a"));
    write.mockImplementation((f) =>
      f === GENERAL_FOLDER
        ? Promise.resolve({ kind: "saved", version: v("g") })
        : refusedAfter(2000, BUSY),
    );
    create.mockResolvedValue("00000000-0000-4000-8000-0000000000c1");
    saves.put(a, "A typed");
    saves.flush(a);
    let done = false;
    void saves.drainAll().then(() => {
      done = true;
    });
    await advance(QUIT_WAIT_MS);
    expect(done).toBe(true);
    // One attempt on the note, then the General copy at once, not the long ladder.
    expect(writesTo(a)).toHaveLength(1);
    expect(create).toHaveBeenCalledWith(GENERAL_FOLDER, "Plan (my version)");
    expect(write.mock.calls.at(-1)?.slice(1, 3)).toEqual([
      "00000000-0000-4000-8000-0000000000c1",
      "A typed",
    ]);
    expect(givenUp).not.toHaveBeenCalled();
  });

  it("copies a conflict nobody can answer once, reusing the copy on a retry (N6)", async () => {
    open(a, v("a"));
    const copy = "00000000-0000-4000-8000-0000000000c2";
    write
      .mockResolvedValueOnce({ kind: "changed", version: v("x") })
      .mockRejectedValueOnce(BUSY)
      .mockResolvedValue({ kind: "saved", version: v("c") });
    create.mockResolvedValue(copy);
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    expect(saves.held(a)).toBe(true);
    saves.release(a);
    await advance(600);
    expect(create).toHaveBeenCalledTimes(1);
    expect(write.mock.calls.at(-1)?.slice(1, 3)).toEqual([copy, "mine"]);
    expect(events.at(-1)).toMatchObject({ kind: "copied", copy: { id: copy } });
  });

  it("never overwrites the other version when the note is opened again during its copy", async () => {
    open(a, v("a"));
    const copy = "00000000-0000-4000-8000-0000000000c5";
    write.mockImplementation((_f, id) =>
      id === copy
        ? later(1000, { kind: "saved", version: v("c") })
        : Promise.resolve({ kind: "changed", version: v("x") }),
    );
    create.mockResolvedValue(copy);
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    saves.release(a);
    await advance(10);
    // Opened again while the copy is on its way: the person's text and the question come back.
    saves.open(a, {
      version: v("x"),
      text: "theirs",
      title: "Plan",
      copyTitle: "Plan (my version)",
    });
    expect(saves.conflictOf(a)).toBe(v("x"));
    await advance(1000);
    expect(events.at(-1)).toMatchObject({ kind: "copied", copy: { id: copy } });
    // Typing on: checked against the version the text was based on, so it meets theirs as a
    // conflict, never as an unchecked write.
    saves.put(a, "mine, more");
    saves.flush(a);
    await advance(0);
    expect(writesTo(a).at(-1)?.slice(2, 4)).toEqual(["mine, more", v("a")]);
    expect(saves.held(a)).toBe(true);
  });

  it("never leaves an empty copy behind when only the General area works (N6)", async () => {
    open(a, v("a"));
    const copy = "00000000-0000-4000-8000-0000000000c3";
    const general = "00000000-0000-4000-8000-0000000000c4";
    write.mockImplementation((f, id) => {
      if (f === GENERAL_FOLDER) return Promise.resolve({ kind: "saved", version: v("g") });
      if (id === a.id) return Promise.resolve({ kind: "changed", version: v("x") });
      return refusal(BUSY);
    });
    create.mockImplementation((f) => Promise.resolve(f === GENERAL_FOLDER ? general : copy));
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    saves.release(a);
    await advance(60_000);
    // The copy was made once and tried again, then General took the text; the empty copy left.
    expect(create.mock.calls.map((call) => call[0])).toEqual([folder, GENERAL_FOLDER]);
    // Only while still empty: a copy the other app wrote into would stay.
    expect(remove).toHaveBeenCalledWith(folder, copy, EMPTY_VERSION);
    expect(write.mock.calls.at(-1)?.slice(1, 3)).toEqual([general, "mine"]);
    expect(givenUp).not.toHaveBeenCalled();
  });

  it("keeps two notes failing in turn apart", async () => {
    open(a, v("a"));
    open(b, v("b"));
    let turn = 0;
    write.mockImplementation((_f, id) => {
      turn += 1;
      // A fails on odd turns, B on even ones, until both went through twice.
      const fail = turn <= 4 && (id === a.id ? turn % 2 === 1 : turn % 2 === 0);
      return fail ? refusal(BUSY) : Promise.resolve({ kind: "saved", version: v("s") });
    });
    saves.put(a, "A text");
    saves.flush(a);
    saves.put(b, "B text");
    saves.flush(b);
    await advance(5000);
    expect(new Set(writesTo(a).map((call) => call[2]))).toEqual(new Set(["A text"]));
    expect(new Set(writesTo(b).map((call) => call[2]))).toEqual(new Set(["B text"]));
    expect(saves.onDisk(a)).toBe("A text");
    expect(saves.onDisk(b)).toBe("B text");
  });

  it("writes newer input typed while a save is on its way right after it", async () => {
    open(a, v("a"));
    write
      .mockImplementationOnce(() => later(300, { kind: "saved", version: v("1") }))
      .mockResolvedValue({ kind: "saved", version: v("2") });
    saves.put(a, "first");
    saves.flush(a);
    saves.put(a, "second");
    saves.flush(a);
    await advance(300);
    expect(writesTo(a).map((call) => [call[2], call[3]])).toEqual([
      ["first", v("a")],
      ["second", v("1")],
    ]);
  });

  it("keeps a version deleted elsewhere in one new note across tries", async () => {
    open(a, v("a"));
    const made = "00000000-0000-4000-8000-0000000000c5";
    write
      .mockResolvedValueOnce({ kind: "changed", version: null })
      .mockRejectedValueOnce(BUSY)
      .mockResolvedValue({ kind: "saved", version: v("m") });
    create.mockResolvedValue(made);
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    await saves.keepMine(a);
    expect(saves.held(a)).toBe(true);
    await saves.keepMine(a);
    expect(create).toHaveBeenCalledTimes(1);
    expect(write.mock.calls.at(-1)?.slice(1, 3)).toEqual([made, "mine"]);
    expect(events.at(-1)).toMatchObject({ kind: "replaced", by: { id: made } });
  });

  it("keeps the text of a refusal that does not pass in General, tried once", async () => {
    open(a, v("a"));
    const general = "00000000-0000-4000-8000-0000000000c6";
    write.mockImplementation((f) =>
      f === GENERAL_FOLDER
        ? Promise.resolve({ kind: "saved", version: v("g") })
        : refusal("[notes_index_unusable] left as it is"),
    );
    create.mockResolvedValue(general);
    saves.put(a, "kept text");
    saves.flush(a);
    await advance(0);
    saves.release(a);
    await advance(0);
    expect(writesTo(a)).toHaveLength(1);
    expect(create).toHaveBeenCalledWith(GENERAL_FOLDER, "Plan (my version)");
    expect(write.mock.calls.at(-1)?.slice(1, 3)).toEqual([general, "kept text"]);
    expect(givenUp).not.toHaveBeenCalled();
  });

  it("gives up only after the General copy failed, telling the backend without the text", async () => {
    open(a, v("a"));
    write.mockRejectedValue("[notes_index_unusable] left as it is");
    create.mockRejectedValue(BUSY);
    saves.put(a, "secret text");
    saves.flush(a);
    await advance(0);
    saves.release(a);
    await advance(0);
    await advance(0);
    // A refusal that does not pass is tried once, not along the ladder.
    expect(writesTo(a)).toHaveLength(1);
    expect(givenUp).toHaveBeenCalledWith("refused");
    expect(JSON.stringify(givenUp.mock.calls)).not.toContain("secret");
    expect(events.at(-1)?.kind).toBe("givenUp");
  });

  it("shows a reopened note's text still on its way, so the next input keeps it (N7)", async () => {
    open(a, v("a"));
    write
      .mockImplementationOnce(() => later(1000, { kind: "saved", version: v("1") }))
      .mockResolvedValue({ kind: "saved", version: v("2") });
    saves.put(a, "first");
    saves.flush(a);
    saves.release(a);
    // Reopened while the write is on its way: the disk still has the older text.
    const shown = saves.open(a, {
      version: v("a"),
      text: "on disk",
      title: "Plan",
      copyTitle: "Plan (my version)",
    });
    expect(shown).toBe("first");
    await advance(1000);
    saves.put(a, `${shown ?? ""} and more`);
    saves.flush(a);
    await advance(0);
    expect(writesTo(a).map((call) => [call[2], call[3]])).toEqual([
      ["first", v("a")],
      ["first and more", v("1")],
    ]);
  });

  it("reports nothing and goes on with nothing after a note was dropped (N9)", async () => {
    open(a, v("a"));
    open(b, v("b"));
    write.mockImplementation((_f, id) =>
      id === a.id ? later(500, { kind: "changed", version: v("x") }) : refusedAfter(500, BUSY),
    );
    saves.put(a, "deleted anyway");
    saves.flush(a);
    saves.put(b, "deleted too");
    saves.flush(b);
    saves.drop(a);
    saves.drop(b);
    await advance(60_000);
    expect(events).toEqual([]);
    expect(write).toHaveBeenCalledTimes(2);
    expect(saves.held(a)).toBe(false);
    expect(saves.pending(b)).toBe(false);
  });
});

// Security review N2: a note made for a text is written only while it is still empty. Between
// making it and the first write Hangar Note (its watcher) or a sync may write into it; that text
// is never overwritten, and the own text goes into another new note instead of being lost.
describe("notes made for a text", () => {
  const made = (n: number) => `00000000-0000-4000-8000-0000000000d${String(n)}`;
  const changed = { kind: "changed", version: v("o") };
  const saved = { kind: "saved", version: v("s") };
  /** Every write into a note this test made, as [id, text, expected]. */
  const madeWrites = () =>
    write.mock.calls
      .filter((call) => call[1].startsWith("00000000-0000-4000-8000-0000000000d"))
      .map((call) => [call[1], call[2], call[3]]);

  it("copies a conflict into a new note only while it is empty, else into another", async () => {
    open(a, v("a"));
    let n = 0;
    create.mockImplementation(() => Promise.resolve(made(++n)));
    write.mockImplementation((_f, id) =>
      Promise.resolve(id === a.id || id === made(1) ? changed : saved),
    );
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    saves.release(a);
    await advance(0);
    expect(madeWrites()).toEqual([
      [made(1), "mine", EMPTY_VERSION],
      [made(2), "mine", EMPTY_VERSION],
    ]);
    expect(events.at(-1)).toMatchObject({ kind: "copied", copy: { id: made(2) } });
  });

  it("keeps a version deleted elsewhere in a new note only while it is empty", async () => {
    open(a, v("a"));
    let n = 0;
    create.mockImplementation(() => Promise.resolve(made(++n)));
    write
      .mockResolvedValueOnce({ kind: "changed", version: null })
      .mockResolvedValueOnce(changed)
      .mockResolvedValue(saved);
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    await saves.keepMine(a);
    expect(madeWrites()).toEqual([
      [made(1), "mine", EMPTY_VERSION],
      [made(2), "mine", EMPTY_VERSION],
    ]);
    expect(events.at(-1)).toMatchObject({ kind: "replaced", by: { id: made(2) } });
    // The slot lives on under the new note with the version its write answered.
    expect(saves.version({ folder, id: made(2) })).toBe(v("s"));
  });

  it("writes the General copy only while it is empty, else into another", async () => {
    open(a, v("a"));
    let n = 0;
    create.mockImplementation(() => Promise.resolve(made(++n)));
    write.mockImplementation((f, id) => {
      if (f !== GENERAL_FOLDER) return refusal("[notes_index_unusable] left as it is");
      return Promise.resolve(id === made(1) ? changed : saved);
    });
    saves.put(a, "kept text");
    saves.flush(a);
    await advance(0);
    saves.release(a);
    await advance(0);
    expect(madeWrites()).toEqual([
      [made(1), "kept text", EMPTY_VERSION],
      [made(2), "kept text", EMPTY_VERSION],
    ]);
    expect(events.at(-1)).toMatchObject({ kind: "copied", copy: { id: made(2) } });
    expect(givenUp).not.toHaveBeenCalled();
  });

  it("writes a note made for another app's text only while it is empty", async () => {
    let n = 0;
    create.mockImplementation(() => Promise.resolve(made(++n)));
    write.mockResolvedValueOnce(changed).mockResolvedValue(saved);
    const id = await writeNewNote({ write, create }, folder, "Review", "the day");
    expect(id).toBe(made(2));
    expect(madeWrites()).toEqual([
      [made(1), "the day", EMPTY_VERSION],
      [made(2), "the day", EMPTY_VERSION],
    ]);
  });

  it("keeps the text and the question when every note made for it changed elsewhere", async () => {
    open(a, v("a"));
    let n = 0;
    create.mockImplementation(() => Promise.resolve(made(++n)));
    write.mockResolvedValueOnce({ kind: "changed", version: null }).mockResolvedValue(changed);
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    await saves.keepMine(a);
    expect(create).toHaveBeenCalledTimes(MAX_FRESH_NOTES);
    expect(madeWrites().every((call) => call[1] === "mine" && call[2] === EMPTY_VERSION)).toBe(
      true,
    );
    // Nothing was written over, and the text still waits with its question.
    expect(saves.pending(a)).toBe(true);
    expect(saves.conflictOf(a)).toBeNull();
    expect(events.at(-1)).toMatchObject({ kind: "conflict", text: "mine", version: null });
  });

  it("ends a copy whose new notes all changed elsewhere in the General area", async () => {
    open(a, v("a"));
    let n = 0;
    create.mockImplementation(() => Promise.resolve(made(++n)));
    write.mockImplementation((f, id) =>
      Promise.resolve(f === GENERAL_FOLDER || id === made(4) ? saved : changed),
    );
    saves.put(a, "mine");
    saves.flush(a);
    await advance(0);
    saves.release(a);
    await advance(0);
    // Three copies changed elsewhere, the third tried once more, then the General copy.
    expect(madeWrites()).toEqual([
      [made(1), "mine", EMPTY_VERSION],
      [made(2), "mine", EMPTY_VERSION],
      [made(3), "mine", EMPTY_VERSION],
      [made(3), "mine", EMPTY_VERSION],
      [made(4), "mine", EMPTY_VERSION],
    ]);
    expect(events.at(-1)).toMatchObject({
      kind: "copied",
      copy: { folder: GENERAL_FOLDER, id: made(4) },
    });
    // Only an empty note may go to the trash; the backend keeps one the other app wrote into.
    expect(remove).toHaveBeenCalledWith(folder, made(3), EMPTY_VERSION);
    expect(givenUp).not.toHaveBeenCalled();
    expect(saves.pending(a)).toBe(false);
  });

  it("gives up making new notes after a bound, never writing unchecked", async () => {
    let n = 0;
    create.mockImplementation(() => Promise.resolve(made(++n)));
    write.mockResolvedValue(changed);
    await expect(writeNewNote({ write, create }, folder, "Review", "the day")).rejects.toThrow();
    expect(create).toHaveBeenCalledTimes(MAX_FRESH_NOTES);
    expect(madeWrites().every((call) => call[2] === EMPTY_VERSION)).toBe(true);
  });
});
