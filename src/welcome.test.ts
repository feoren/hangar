// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from "vitest";

import type { Profile } from "./api";
import {
  chosenAgent,
  loadWelcomeDone,
  MAX_INSTALLABLE,
  needsWelcome,
  saveWelcomeDone,
  WELCOME_STORAGE_KEY,
  welcomeAgents,
} from "./welcome";

function profile(id: string, extra: Partial<Profile> = {}): Profile {
  return {
    id,
    name: id,
    command: id,
    args: [],
    cwd: null,
    icon: null,
    source: "catalog",
    installed: false,
    homepage: null,
    installHint: null,
    ...extra,
  };
}

describe("needsWelcome", () => {
  it("asks only a new installation that has not seen it", () => {
    expect(needsWelcome(false, false)).toBe(true);
    expect(needsWelcome(true, false)).toBe(false);
    expect(needsWelcome(false, true)).toBe(false);
    expect(needsWelcome(true, true)).toBe(false);
  });
});

describe("the done mark", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("is not set at first and stays once saved", () => {
    expect(loadWelcomeDone()).toBe(false);
    saveWelcomeDone();
    expect(localStorage.getItem(WELCOME_STORAGE_KEY)).not.toBeNull();
    expect(loadWelcomeDone()).toBe(true);
  });
});

describe("welcomeAgents", () => {
  it("splits installed agents from the ones one click can install", () => {
    const found = welcomeAgents([
      profile("claude", { installed: true }),
      profile("codex", { installable: true }),
      profile("aider", { installable: false }),
      profile("pwsh", { installed: true, command: "pwsh" }),
      profile("mine", { source: "user", installable: true }),
    ]);
    expect(found.ready.map((p) => p.id)).toEqual(["claude"]);
    expect(found.installable.map((p) => p.id)).toEqual(["codex"]);
  });

  it("offers only the first few installs, in list order", () => {
    const many = ["a", "b", "c", "d", "e", "f"].map((id) => profile(id, { installable: true }));
    expect(welcomeAgents(many).installable.map((p) => p.id)).toEqual(
      ["a", "b", "c", "d", "e", "f"].slice(0, MAX_INSTALLABLE),
    );
  });
});

describe("chosenAgent", () => {
  const ready = [profile("claude", { installed: true }), profile("codex", { installed: true })];

  it("keeps the choice while it is installed, otherwise takes the first", () => {
    expect(chosenAgent(ready, "codex")?.id).toBe("codex");
    expect(chosenAgent(ready, "gone")?.id).toBe("claude");
    expect(chosenAgent(ready, null)?.id).toBe("claude");
    expect(chosenAgent([], "codex")).toBeNull();
  });
});
