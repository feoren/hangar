import { describe, expect, it } from "vitest";

import { pictureQueue } from "./brainPictures";

function* painting(name: string, steps: number): Generator<undefined, string, undefined> {
  for (let step = 0; step < steps; step += 1) yield;
  return `picture of ${name}`;
}

/** A queue on a clock that each step moves on by `cost`; `log` tells what happened in order. */
function queueOf(options: { limit?: number; steps?: number; cost?: number; fails?: number } = {}) {
  const { limit = 10, steps = 3, cost = 1 } = options;
  let fails = options.fails ?? 0;
  let clock = 0;
  const log: string[] = [];
  const ask = pictureQueue<string, string>({
    key: (wish) => wish,
    start: (wish) => {
      log.push(wish);
      if (fails > 0) {
        fails -= 1;
        return Promise.reject(new Error("chunk not found"));
      }
      return Promise.resolve(painting(wish, steps));
    },
    limit,
    now: () => (clock += cost),
    pause: () => {
      log.push("pause");
      return Promise.resolve();
    },
  });
  return { ask, log };
}

const always = () => true;

describe("the queue of the shapes' pictures", () => {
  it("paints one after the other and hands out a known picture at once", async () => {
    const { ask, log } = queueOf();
    expect(await Promise.all([ask("a", always), ask("b", always)])).toEqual([
      "picture of a",
      "picture of b",
    ]);
    expect(await ask("a", always)).toBe("picture of a");
    expect(log).toEqual(["a", "pause", "b", "pause"]);
  });

  it("pauses again and again while a picture takes long", async () => {
    const { ask, log } = queueOf({ steps: 6, cost: 10 });
    await ask("a", always);
    expect(log.filter((entry) => entry === "pause")).toHaveLength(7);
  });

  it("keeps the last pictures only, and those asked for again the longest", async () => {
    const { ask, log } = queueOf({ limit: 2 });
    for (const wish of ["a", "b", "a", "c", "a", "b"]) await ask(wish, always);
    // "b" had to go for "c"; "a" was asked for in between and stayed.
    expect(log.filter((entry) => entry !== "pause")).toEqual(["a", "b", "c", "b"]);
  });

  it("gives up a picture nobody wants any more, also halfway", async () => {
    const { ask, log } = queueOf({ steps: 50 });
    let left = 5;
    expect(await ask("a", () => (left -= 1) > 0)).toBeNull();
    expect(await ask("b", () => false)).toBeNull();
    expect(log.filter((entry) => entry !== "pause")).toEqual(["a"]);
  });

  it("answers with no picture when the painter does not load, and tries again next time", async () => {
    const { ask } = queueOf({ fails: 1 });
    const [first, second] = await Promise.all([ask("a", always), ask("b", always)]);
    expect(first).toBeNull();
    expect(second).toBe("picture of b");
    expect(await ask("a", always)).toBe("picture of a");
  });
});
