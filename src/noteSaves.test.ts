// The save coordinator next to Hangar Note (ADR 0022): one slot per note, its own retries, the
// copy of a conflict nobody can answer, the General copy as the last step, and quitting.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GENERAL_FOLDER } from "./notes";
import {
  EMPTY_VERSION,
  QUIT_WAIT_MS,
  SaveCoordinator,
  type NoteRef,
  type SaveEvent,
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
