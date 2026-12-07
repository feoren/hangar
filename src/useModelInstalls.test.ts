import { describe, expect, it, vi } from "vitest";

import { InstallStore } from "./useModelInstalls";

function view(job: number, phase: string, done = 0) {
  return { job, server: "ollama", repo: "a/b", quant: "Q4_K_M", phase, done, total: 100 };
}

describe("InstallStore", () => {
  it("keeps the newest view of each job and tells listeners only about changes", () => {
    const store = new InstallStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.accept(view(1, "downloading", 10));
    store.accept(view(1, "downloading", 10));
    store.accept(view(1, "downloading", 20));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.state().map((v) => [v.job, v.done])).toEqual([[1, 20]]);
  });

  it("never replaces a final state with a late progress event", () => {
    const store = new InstallStore();
    store.accept(view(1, "done", 100));
    store.accept(view(1, "downloading", 50));
    expect(store.state()[0]?.phase).toBe("done");
  });

  it("ignores values that are no installation and takes a whole list", () => {
    const store = new InstallStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.accept({ nonsense: true });
    store.accept(null);
    expect(listener).not.toHaveBeenCalled();
    store.acceptAll([view(2, "starting"), view(1, "failed"), "junk"]);
    expect(store.state().map((v) => v.job)).toEqual([1, 2]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("stops listening when asked", () => {
    const store = new InstallStore();
    const listener = vi.fn();
    store.subscribe(listener)();
    store.accept(view(1, "starting"));
    expect(listener).not.toHaveBeenCalled();
  });
});
