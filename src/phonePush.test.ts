import { describe, expect, it } from "vitest";

import {
  choiceChecked,
  DEFAULT_PUSH_VIEW,
  isNtfyUrl,
  isWeakTopic,
  keepsStoredUrl,
  needsTokenAgain,
  ntfyTopic,
  parsePushView,
  pushErrorKey,
  pushEventFor,
  pushEventsFor,
  pushFactsFor,
  pushHeldBack,
  PUSH_CHOICES,
  withChoice,
  PushScheduler,
  randomTopic,
  urlOrigin,
  withTopic,
  type PushEvent,
  type PushFacts,
} from "./phonePush";

describe("token and topic rules", () => {
  const stored = { ntfyUrl: "https://ntfy.sh/topic", ntfyToken: true };

  it("asks for the token again on another scheme, host or port", () => {
    expect(needsTokenAgain(stored, "https://ntfy.sh/other", false, false)).toBe(false);
    expect(needsTokenAgain(stored, "https://evil.example/topic", false, false)).toBe(true);
    expect(needsTokenAgain(stored, "https://ntfy.sh:8443/topic", false, false)).toBe(true);
    // Typed again, removed, no token stored or no address: nothing to ask.
    expect(needsTokenAgain(stored, "https://evil.example/topic", true, false)).toBe(false);
    expect(needsTokenAgain(stored, "https://evil.example/topic", false, true)).toBe(false);
    expect(
      needsTokenAgain({ ...stored, ntfyToken: false }, "https://evil.example/t", false, false),
    ).toBe(false);
    expect(needsTokenAgain(stored, "", false, false)).toBe(false);
    expect(urlOrigin("https://ntfy.sh:443/x")).toBe("https://ntfy.sh");
    expect(urlOrigin("nonsense")).toBeNull();
  });

  it("keeps the stored address while the field shows it masked", () => {
    const masked = { ntfyUrl: "https://ntfy.sh/hang\u2022\u2022\u2022\u2022" };
    expect(keepsStoredUrl(masked, ` ${masked.ntfyUrl} `)).toBe(true);
    expect(keepsStoredUrl(masked, "https://ntfy.sh/hangar-new-topic-1234")).toBe(false);
    expect(keepsStoredUrl({ ntfyUrl: "" }, "")).toBe(false);
    // The masked address is no valid ntfy address: only the kept one may be saved like this.
    expect(isNtfyUrl(masked.ntfyUrl)).toBe(false);
  });

  it("wants a long topic without a token", () => {
    expect(isWeakTopic("https://ntfy.sh/short", false)).toBe(true);
    expect(isWeakTopic("https://ntfy.sh/short", true)).toBe(false);
    expect(isWeakTopic("https://ntfy.sh/0123456789abcdef", false)).toBe(false);
    // An invalid address has its own message.
    expect(isWeakTopic("http://ntfy.sh/short", false)).toBe(false);
  });

  it("generates 128-bit base64url topics", () => {
    expect(randomTopic(new Uint8Array(16).fill(255))).toBe("_____________________w");
    const topic = randomTopic();
    expect(topic).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(randomTopic()).not.toBe(topic);
  });

  it("puts a topic into the address", () => {
    expect(withTopic("https://push.example.org/ntfy/old", "new")).toBe(
      "https://push.example.org/ntfy/new",
    );
    expect(withTopic("", "new")).toBe("https://ntfy.sh/new");
    expect(withTopic("http://x/old", "new")).toBe("https://ntfy.sh/new");
    expect(ntfyTopic(withTopic("https://ntfy.sh/", "abc"))).toBe("abc");
  });
});

describe("parsePushView", () => {
  it("is off for anything that is not an object", () => {
    expect(parsePushView(null)).toEqual(DEFAULT_PUSH_VIEW);
    expect(parsePushView("ntfy")).toEqual(DEFAULT_PUSH_VIEW);
    expect(parsePushView([])).toEqual(DEFAULT_PUSH_VIEW);
  });

  it("takes valid values", () => {
    const view = {
      provider: "pushover",
      ntfyUrl: "https://ntfy.sh/topic",
      includeTitle: true,
      events: { asks: false, waiting: true, done: true, failed: false },
      ntfyToken: false,
      pushoverUser: true,
      pushoverToken: true,
    };
    expect(parsePushView(view)).toEqual(view);
  });

  it("replaces wrong values field by field", () => {
    expect(
      parsePushView({
        provider: "email",
        ntfyUrl: 42,
        events: { waiting: "yes", done: true },
        ntfyToken: "tk_secret",
      }),
    ).toEqual({
      ...DEFAULT_PUSH_VIEW,
      // "Finished" is one switch: either of the two turns both on.
      events: { asks: true, waiting: true, done: true, failed: true },
    });
  });
});

describe("isNtfyUrl", () => {
  it("wants https and a topic at the end", () => {
    expect(isNtfyUrl("https://ntfy.sh/hangar_alerts-1")).toBe(true);
    expect(isNtfyUrl(" https://push.example.org/ntfy/topic ")).toBe(true);
    for (const bad of [
      "",
      "ntfy.sh/topic",
      "http://ntfy.sh/topic",
      "https://ntfy.sh/",
      "https://ntfy.sh/topic/",
      "https://ntfy.sh/topic?x=1",
      "https://ntfy.sh/topic#x",
      "https://me:pw@ntfy.sh/topic",
      "https://ntfy.sh/t%C3%B6pic",
    ]) {
      expect(isNtfyUrl(bad), bad).toBe(false);
    }
  });
});

describe("pushEventFor", () => {
  it("names the state a push tells about", () => {
    expect(pushEventFor("attention", undefined)).toBe("waiting");
    expect(pushEventFor("attention", undefined, "quiet")).toBe("waiting");
    expect(pushEventFor("attention", undefined, null)).toBe("waiting");
    expect(pushEventFor("attention", undefined, "bell")).toBe("asks");
    expect(pushEventFor("attention", undefined, "permission")).toBe("asks");
    expect(pushEventFor("attention", undefined, "gate")).toBe("asks");
    // A program that ended is not a question, whatever the last reason was.
    expect(pushEventFor("attention", 0, "bell")).toBe("done");
    expect(pushEventFor("attention", 0)).toBe("done");
    expect(pushEventFor("attention", 2)).toBe("failed");
    expect(pushEventFor("attention", null)).toBe("failed");
    expect(pushEventFor("working", undefined)).toBeNull();
    expect(pushEventFor("idle", 0)).toBeNull();
  });
});

describe("pushErrorKey", () => {
  it("maps known kinds and falls back otherwise", () => {
    expect(pushErrorKey("unauthorized")).toBe("push.error.unauthorized");
    expect(pushErrorKey("something")).toBe("push.error.unknown");
    expect(pushErrorKey(new Error("x"))).toBe("push.error.unknown");
  });
});

/** Timers driven by hand: `advance` runs what is due. */
function manualTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; callback: () => void }>();
  return {
    setTimeout(callback: () => void, ms: number) {
      const handle = next++;
      due.set(handle, { at: now + ms, callback });
      return handle;
    },
    clearTimeout(handle: number) {
      due.delete(handle);
    },
    advance(ms: number) {
      now += ms;
      for (const [handle, timer] of [...due]) {
        if (timer.at <= now) {
          due.delete(handle);
          timer.callback();
        }
      }
    },
  };
}

describe("PushScheduler", () => {
  function setup() {
    const timers = manualTimers();
    const sent: [number, PushEvent][] = [];
    const scheduler = new PushScheduler(1000, timers);
    scheduler.setSender((id, event) => {
      sent.push([id, event]);
    });
    return { timers, sent, scheduler };
  }

  it("sends once a state has lasted the delay", () => {
    const { timers, sent, scheduler } = setup();
    scheduler.change(1, "waiting");
    timers.advance(999);
    expect(sent).toEqual([]);
    timers.advance(1);
    expect(sent).toEqual([[1, "waiting"]]);
  });

  it("drops a state that ends before the delay", () => {
    const { timers, sent, scheduler } = setup();
    scheduler.change(1, "waiting");
    timers.advance(500);
    scheduler.change(1, null);
    timers.advance(5000);
    expect(sent).toEqual([]);
  });

  it("sends one push per stretch of the same state", () => {
    const { timers, sent, scheduler } = setup();
    scheduler.change(1, "waiting");
    timers.advance(1000);
    scheduler.change(1, "waiting");
    timers.advance(5000);
    expect(sent).toEqual([[1, "waiting"]]);
    // Waiting ends when the process exits: that is a new state.
    scheduler.change(1, "done");
    timers.advance(1000);
    expect(sent).toEqual([
      [1, "waiting"],
      [1, "done"],
    ]);
  });

  it("restarts the delay for a new state and forgets closed sessions", () => {
    const { timers, sent, scheduler } = setup();
    scheduler.change(1, "waiting");
    scheduler.change(2, "waiting");
    timers.advance(600);
    scheduler.change(1, "failed");
    scheduler.forget(2);
    timers.advance(600);
    expect(sent).toEqual([]);
    timers.advance(400);
    expect(sent).toEqual([[1, "failed"]]);
  });
});

describe("the default choices", () => {
  it("send only what needs the person", () => {
    expect(DEFAULT_PUSH_VIEW.events).toEqual({
      asks: true,
      waiting: false,
      done: false,
      failed: true,
    });
    expect(
      PUSH_CHOICES.filter((choice) => choiceChecked(DEFAULT_PUSH_VIEW.events, choice)),
    ).toEqual(["asks", "failed"]);
  });

  it("switch a finished turn and a finished program together", () => {
    const on = withChoice(DEFAULT_PUSH_VIEW.events, "finished", true);
    expect(on).toEqual({ asks: true, waiting: true, done: true, failed: true });
    expect(choiceChecked(on, "finished")).toBe(true);
    const off = withChoice(on, "finished", false);
    expect(choiceChecked(off, "finished")).toBe(false);
    expect(withChoice(off, "asks", false).asks).toBe(false);
  });
});

describe("pushEventsFor", () => {
  const waiting: PushFacts = {
    state: "attention",
    reason: "quiet",
    exitCode: undefined,
    silent: false,
  };

  it("makes a pending gate decision and an agent's dialog a question", () => {
    const events = pushEventsFor(
      new Map([
        [1, { ...waiting, reason: "gate" }],
        [2, { ...waiting, reason: "permission" }],
        [3, waiting],
      ]),
    );
    expect(events.get(1)).toBe("asks");
    expect(events.get(2)).toBe("asks");
    expect(events.get(3)).toBe("waiting");
  });

  it("goes back to what the tracker saw once the dialog is over", () => {
    expect(pushEventsFor(new Map([[1, { ...waiting, reason: "permission" }]])).get(1)).toBe("asks");
    expect(pushEventsFor(new Map([[1, waiting]])).get(1)).toBe("waiting");
    expect(
      pushEventsFor(new Map([[1, { ...waiting, state: "working", reason: null }]])).get(1),
    ).toBeNull();
  });

  it("sends nothing for placeholders, updates and a session that goes on", () => {
    expect(
      pushEventsFor(new Map([[1, { ...waiting, reason: "gate", silent: true }]])).get(1),
    ).toBeNull();
  });

  it("lets a repeated question send one message", () => {
    const timers = manualTimers();
    const sent: [number, PushEvent][] = [];
    const scheduler = new PushScheduler(1000, timers);
    scheduler.setSender((id, event) => {
      sent.push([id, event]);
    });
    const facts = new Map([[1, { ...waiting, reason: "gate" as const }]]);
    for (let round = 0; round < 3; round += 1) {
      for (const [id, event] of pushEventsFor(facts)) scheduler.change(id, event);
      timers.advance(400);
    }
    timers.advance(2000);
    expect(sent).toEqual([[1, "asks"]]);
  });
});

describe("pushFactsFor", () => {
  const session = (id: number, extra: Partial<{ kind: string; status: string }> = {}) => ({
    id,
    status: "running",
    exitCode: null,
    ...extra,
  });
  const base = {
    sessions: [
      session(1),
      session(2),
      session(3),
      session(4),
      session(-1),
      session(5, { kind: "update" }),
    ],
    trackedAttention: new Map<number, "attention">(),
    trackedReasons: new Map<number, "quiet">(),
    gateWaiting: new Set<number>(),
    permissionWaiting: new Set<number>(),
    continuing: new Set<number>(),
  };

  it("sees a gate decision and a dialog that the output tracker never reports", () => {
    const facts = pushFactsFor({
      ...base,
      gateWaiting: new Set([1]),
      permissionWaiting: new Set([2]),
    });
    expect(pushEventsFor(facts).get(1)).toBe("asks");
    expect(pushEventsFor(facts).get(2)).toBe("asks");
    expect(pushEventsFor(facts).get(3)).toBeNull();
  });

  it("keeps the tracker's waiting, and a gate decision wins over a dialog", () => {
    const facts = pushFactsFor({
      ...base,
      trackedAttention: new Map([[3, "attention"]]),
      trackedReasons: new Map([[3, "quiet"]]),
      gateWaiting: new Set([4]),
      permissionWaiting: new Set([4]),
    });
    expect(pushEventsFor(facts).get(3)).toBe("waiting");
    expect(facts.get(4)?.reason).toBe("gate");
  });

  it("is silent for placeholders, update sessions and a session that goes on", () => {
    const facts = pushFactsFor({
      ...base,
      gateWaiting: new Set([-1, 5, 1]),
      continuing: new Set([1]),
    });
    const events = pushEventsFor(facts);
    expect(events.get(-1)).toBeNull();
    expect(events.get(5)).toBeNull();
    expect(events.get(1)).toBeNull();
  });

  it("reads the exit code of an ended program", () => {
    const facts = pushFactsFor({
      ...base,
      sessions: [{ id: 1, status: "exited", exitCode: 2 }],
      trackedAttention: new Map([[1, "attention"]]),
      trackedReasons: new Map([[1, "exit"]]),
    });
    expect(pushEventsFor(facts).get(1)).toBe("failed");
  });
});

describe("pushHeldBack", () => {
  it("holds a push back only for a session the person looks at right now", () => {
    expect(pushHeldBack(true, true)).toBe(true);
    expect(pushHeldBack(true, false)).toBe(false);
    expect(pushHeldBack(false, true)).toBe(false);
    expect(pushHeldBack(false, false)).toBe(false);
  });
});
