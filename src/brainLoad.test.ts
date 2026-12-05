import { describe, expect, it } from "vitest";

import {
  BUSY_MESSAGE,
  BUSY_RETRY_MS,
  endRead,
  failure,
  initialLoad,
  loadView,
  readOnceMore,
  startRead,
  type Outcome,
} from "./brainLoad";

describe("reading once more", () => {
  it("asks again after a pause when the folder was being read, then takes the graph", async () => {
    const answers: Outcome<string>[] = [{ kind: "busy" }, { kind: "ready", value: "graph" }];
    const waits: number[] = [];
    let reads = 0;
    const outcome = await readOnceMore(
      () => {
        reads += 1;
        return Promise.resolve(answers.shift() ?? { kind: "busy" });
      },
      (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    );
    expect(outcome).toEqual({ kind: "ready", value: "graph" });
    expect(reads).toBe(2);
    expect(waits).toEqual([BUSY_RETRY_MS]);
  });

  it("asks only once more, and not at all after a real answer", async () => {
    let reads = 0;
    const busy = await readOnceMore<string>(
      () => {
        reads += 1;
        return Promise.resolve({ kind: "busy" });
      },
      () => Promise.resolve(),
    );
    expect(busy).toEqual({ kind: "busy" });
    expect(reads).toBe(2);
    reads = 0;
    await readOnceMore<string>(
      () => {
        reads += 1;
        return Promise.resolve({ kind: "failed", message: "Not a folder" });
      },
      () => Promise.resolve(),
    );
    expect(reads).toBe(1);
  });

  it('tells "still being read" apart from other errors', () => {
    // The backend's words (`BrainError::Busy`, pinned there too by a test in brain.rs).
    expect(BUSY_MESSAGE).toBe("The brain of this folder is still being read");
    expect(failure(`${BUSY_MESSAGE}.`)).toEqual({ kind: "busy" });
    expect(failure("Not a folder on this computer")).toEqual({
      kind: "failed",
      message: "Not a folder on this computer",
    });
    expect(failure(null)).toEqual({ kind: "failed", message: null });
  });
});

describe("the graph while a folder is read again", () => {
  it("keeps the last graph on screen while reading and when the read fails", () => {
    let state = initialLoad<string>("/p");
    expect(loadView(state)).toEqual({ kind: "loading" });
    state = endRead(state, "/p", { kind: "ready", value: "first" });
    state = startRead(state, "/p");
    expect(loadView(state)).toEqual({ kind: "ready", value: "first" });
    state = endRead(state, "/p", { kind: "busy" });
    expect(loadView(state)).toEqual({ kind: "ready", value: "first" });
    state = endRead(state, "/p", { kind: "failed", message: "gone" });
    expect(loadView(state)).toEqual({ kind: "ready", value: "first" });
    state = endRead(state, "/p", { kind: "ready", value: "second" });
    expect(loadView(state)).toEqual({ kind: "ready", value: "second" });
  });

  it("shows a failure only while there is no graph", () => {
    let state = initialLoad<string>("/p");
    state = endRead(state, "/p", { kind: "failed", message: "Not a folder" });
    expect(loadView(state)).toEqual({ kind: "failed", message: "Not a folder" });
    state = startRead(state, "/p");
    expect(loadView(state)).toEqual({ kind: "loading" });
    state = endRead(state, "/p", { kind: "busy" });
    expect(loadView(state)).toEqual({ kind: "failed", message: BUSY_MESSAGE });
  });

  it("starts empty for another folder and ignores late answers for the old one", () => {
    let state = endRead(initialLoad<string>("/a"), "/a", { kind: "ready", value: "a" });
    state = startRead(state, "/b");
    expect(loadView(state)).toEqual({ kind: "loading" });
    state = endRead(state, "/a", { kind: "ready", value: "late" });
    expect(loadView(state)).toEqual({ kind: "loading" });
  });
});
