// Routing a capture and the daily review to Hangar Note (ADR 0027): the window takes Hangar's own
// way only when the backend says so or nothing was sent, and after an unconfirmed answer the
// person's one click writes exactly once.

import { describe, expect, it, vi } from "vitest";

import {
  HANDOVER_HINT_MS,
  handOff,
  once,
  parseRouted,
  routeCapture,
  routeReview,
  type CaptureSteps,
} from "./hangarNoteRouting";
import { t } from "./i18n";

const ID = "00000000-0000-4000-8000-000000000007";

/** A call the backend refuses with `message`, as `invoke` rejects: with the error's text. */
function refused(message: string): () => Promise<unknown> {
  return vi.fn<() => Promise<unknown>>().mockRejectedValue(message);
}

describe("parseRouted", () => {
  it("reads the three answers of the backend", () => {
    expect(parseRouted({ kind: "saved", id: ID })).toEqual({ kind: "saved", id: ID });
    expect(parseRouted({ kind: "saved", id: null })).toEqual({ kind: "saved", id: null });
    expect(parseRouted({ kind: "started" })).toEqual({ kind: "started" });
    expect(parseRouted({ kind: "own" })).toEqual({ kind: "own" });
  });

  it("reads nothing else, so an unreadable answer is never taken as own", () => {
    for (const value of [
      null,
      undefined,
      "saved",
      [],
      {},
      { kind: "saved" },
      { kind: "saved", id: "not-a-uuid" },
      { kind: "saved", id: "0B7F6A0E-3C1D-4C5E-9A8B-1F2E3D4C5B6A" },
      { kind: "saved", id: ID, extra: 1 },
      { kind: "started", id: ID },
      { kind: "later" },
    ]) {
      expect(parseRouted(value)).toBeNull();
    }
  });
});

describe("handOff", () => {
  it("tells unconfirmed from refusals and from checks before sending", async () => {
    await expect(handOff(() => Promise.resolve({ kind: "saved", id: ID }))).resolves.toEqual({
      kind: "saved",
      id: ID,
    });
    await expect(
      handOff(refused("[hangar_note_unconfirmed] Hangar Note did not confirm")),
    ).resolves.toEqual({ kind: "unconfirmed" });
    await expect(
      handOff(refused("[hangar_note_storage] Hangar Note could not save the note")),
    ).resolves.toEqual({ kind: "failed", message: t("hangarNote.storage") });
    // No code: refused before anything went out (window, focus).
    await expect(handOff(refused("The window is not focused"))).resolves.toEqual({
      kind: "own",
    });
    await expect(handOff(() => Promise.reject(new Error("ipc")))).resolves.toEqual({
      kind: "own",
    });
    // An answer that came back but cannot be read may follow a handover: the person decides.
    await expect(handOff(() => Promise.resolve({ kind: "later" }))).resolves.toEqual({
      kind: "unconfirmed",
    });
  });
});

describe("once", () => {
  it("runs on the first call only", async () => {
    const run = vi.fn(() => Promise.resolve());
    const saveHere = once(run);
    await saveHere();
    await saveHere();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

function steps(answer: () => Promise<unknown>, noteOpen = false) {
  const own = vi.fn(() => Promise.resolve());
  const send = vi.fn(answer);
  const offers: (() => Promise<void>)[] = [];
  const route: CaptureSteps = {
    noteOpen,
    send,
    own,
    hint: vi.fn(),
    progress: vi.fn(),
    offerSaveHere: (saveHere) => {
      offers.push(saveHere);
    },
    fail: vi.fn(),
  };
  return { route, own, send, offers };
}

describe("routeCapture", () => {
  it("says it is handing over only while the handover takes longer than a moment", async () => {
    vi.useFakeTimers();
    try {
      const quick = steps(() => Promise.resolve({ kind: "own" }));
      await routeCapture(quick.route);
      expect(quick.route.progress).not.toHaveBeenCalled();

      let answer: (value: unknown) => void = () => undefined;
      const slow = steps(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      const done = routeCapture(slow.route);
      await vi.advanceTimersByTimeAsync(HANDOVER_HINT_MS + 10);
      expect(slow.route.progress).toHaveBeenLastCalledWith(t("hangarNote.handingOver"));
      answer({ kind: "started" });
      await done;
      expect(slow.route.progress).toHaveBeenLastCalledWith(null);
      expect(slow.route.hint).toHaveBeenCalledWith(t("hangarNote.captureStarting"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("saved: a hint, no notes panel", async () => {
    const { route, own } = steps(() => Promise.resolve({ kind: "saved", id: ID }));
    await routeCapture(route);
    expect(own).not.toHaveBeenCalled();
    expect(route.hint).toHaveBeenCalledWith(t("hangarNote.saved"));
  });

  it("started: Hangar Note holds the text, Hangar writes nothing", async () => {
    const { route, own } = steps(() => Promise.resolve({ kind: "started" }));
    await routeCapture(route);
    expect(own).not.toHaveBeenCalled();
    expect(route.hint).toHaveBeenCalledWith(t("hangarNote.captureStarting"));
  });

  it("own: the way it went before, once", async () => {
    const { route, own } = steps(() => Promise.resolve({ kind: "own" }));
    await routeCapture(route);
    expect(own).toHaveBeenCalledTimes(1);
    expect(route.hint).not.toHaveBeenCalled();
  });

  it("unconfirmed: nothing on its own, then one click writes exactly once", async () => {
    const { route, own, offers } = steps(refused("[hangar_note_unconfirmed] x"));
    await routeCapture(route);
    expect(own).not.toHaveBeenCalled();
    expect(offers).toHaveLength(1);
    const [saveHere] = offers;
    await saveHere?.();
    await saveHere?.();
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("refused: the error, no own way", async () => {
    const { route, own } = steps(refused("[hangar_note_too_large] x"));
    await routeCapture(route);
    expect(own).not.toHaveBeenCalled();
    expect(route.fail).toHaveBeenCalledWith(t("hangarNote.tooLarge"));
  });

  it("an open note keeps the capture in Hangar without asking Hangar Note", async () => {
    const { route, own, send } = steps(() => Promise.resolve({ kind: "saved", id: ID }), true);
    await routeCapture(route);
    expect(send).not.toHaveBeenCalled();
    expect(own).toHaveBeenCalledTimes(1);
  });
});

describe("routeReview", () => {
  it("saved in Hangar Note, or here when the backend says own", async () => {
    const own = vi.fn(() => Promise.resolve());
    await expect(
      routeReview(() => Promise.resolve({ kind: "saved", id: ID }), own),
    ).resolves.toEqual({ kind: "hangarNote" });
    expect(own).not.toHaveBeenCalled();
    await expect(routeReview(() => Promise.resolve({ kind: "own" }), own)).resolves.toEqual({
      kind: "here",
    });
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("unconfirmed: saved here only on request, once", async () => {
    const own = vi.fn(() => Promise.resolve());
    const saved = await routeReview(refused("[hangar_note_unconfirmed] x"), own);
    expect(own).not.toHaveBeenCalled();
    if (saved.kind !== "unconfirmed") throw new Error(saved.kind);
    await saved.saveHere();
    await saved.saveHere();
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("refused: thrown with the window's words", async () => {
    const own = vi.fn(() => Promise.resolve());
    await expect(routeReview(refused("[hangar_note_storage] x"), own)).rejects.toThrow(
      t("hangarNote.storage"),
    );
    expect(own).not.toHaveBeenCalled();
  });
});
