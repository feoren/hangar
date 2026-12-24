// Detects when a session needs attention: an agent has been working (output) and has been quiet
// for `quietMs`, has rung the bell (BEL), or its process has exited. It is only reported while
// the user is not looking. Pure logic with an injected clock, so it can be tested.
//
// A quiet end only counts as done after a task: something was submitted (Enter, "Send to
// several", an agent command) or the output ran for `sustainedWorkMs`. Agent CLIs redraw their
// prompt or status line without working, and such a redraw easily passes `minBurstBytes`; without
// this rule every background tab with a ticking status line turned "done".
//
// Performance: `output` runs for every chunk and is therefore cheap. There is at most one timer per
// session; instead of resetting it on every chunk, it recomputes the remaining time when it fires.
// Only state changes are reported, never individual chunks.

export type AttentionState = "idle" | "working" | "attention";

/**
 * Why a session waits: it went quiet after working, the program rang the bell (BEL, often a
 * question), or its process exited. Only set while the state is "attention". "gate" and
 * "permission" never come from the tracker: the app sets "gate" while the agent waits for a
 * pending decision (gate.ts) and "permission" while the agent's own hooks report a permission or
 * input dialog (permissionWaits.ts, ADR 0016).
 */
export type AttentionReason = "quiet" | "bell" | "exit" | "gate" | "permission";

export interface AttentionConfig {
  enabled: boolean;
  quietMs: number;
}

export const ATTENTION_TIMING = {
  /** A single prompt redraw stays below this and triggers nothing. */
  minBurstBytes: 256,
  /** ConPTY redraws after a resize; that is not the agent's work. */
  resizeGraceMs: 600,
  /** Echo of the user's own input and redraws after a focus change (focus reports, DECSET 1004). */
  echoGraceMs: 400,
  /** Output this long counts as work without a submitted task (an agent going on by itself). */
  sustainedWorkMs: 10_000,
} as const;

/** What a tracker knows about the program itself, also while the notices are off. */
export interface ObservedWork {
  state: AttentionState;
  reason: AttentionReason | null;
  endedBy: AttentionReason | null;
}

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

export const systemClock: Clock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (handle) => {
    window.clearTimeout(handle);
  },
};

export class AttentionTracker {
  private current: AttentionState = "idle";
  private why: AttentionReason | null = null;
  /** Why the newest change happened; see `endedBy`. */
  private ending: AttentionReason | null = null;
  /** The user interrupted this working phase (Ctrl+C, Escape): its quiet end is no "quiet". */
  private interrupting = false;
  private burstBytes = 0;
  private lastOutput = 0;
  private ignoreUntil = Number.NEGATIVE_INFINITY;
  private timer: number | null = null;
  /** The user ended the process themselves: the exit that follows is no news to them. */
  private stopping = false;
  /** Something was submitted since the last working phase ended; see `submitted`. */
  private task = false;
  /** When the current working phase started. */
  private workingSince = 0;
  /** A working phase of this process ended quiet once; see `finishedTask`. */
  private finished = false;
  /** The user interrupted this process or it rang the bell; see `undisturbed`. */
  private disturbed = false;

  constructor(
    private readonly clock: Clock,
    private config: AttentionConfig,
    /** Active session in a focused window. Only queried at the moment of reporting. */
    private readonly isWatched: () => boolean,
    /** State or reason changed; the reason is `null` unless the state is "attention". */
    private readonly onChange: (state: AttentionState, reason: AttentionReason | null) => void,
  ) {}

  /** The state to show; always "idle" while the notices are off. */
  get state(): AttentionState {
    return this.config.enabled ? this.current : "idle";
  }

  get reason(): AttentionReason | null {
    return this.why;
  }

  /**
   * Why the program stopped working, read inside the change listener: "quiet", "bell" or "exit"
   * also while the session is watched, where the state only turns "idle" and carries no reason.
   * `null` when the user stopped or interrupted it, on a reset and while working.
   */
  get endedBy(): AttentionReason | null {
    return this.config.enabled ? this.ending : null;
  }

  /**
   * The program's work as tracked, whatever the setting says: turning the notices off hides them,
   * but a message for the session still has to wait until its program is done. While they are off
   * a session counts as watched, so this never says "attention" then.
   */
  get observed(): ObservedWork {
    return { state: this.current, reason: this.why, endedBy: this.ending };
  }

  /**
   * The program finished a task since it started (a working phase ended quiet), and so got past
   * whatever it shows at its start, such as a trust dialog. Stays true until a restart (`reset`).
   */
  get finishedTask(): boolean {
    return this.finished;
  }

  /**
   * Since its start the program neither finished a task nor was interrupted nor rang the bell: it
   * rests because nobody gave it anything to do yet, not because the user stopped it.
   */
  get undisturbed(): boolean {
    return !this.finished && !this.disturbed;
  }

  output(bytes: number): void {
    // An open notice stays until the user looks.
    if (this.current === "attention" || this.stopping) return;
    const now = this.clock.now();
    if (now < this.ignoreUntil) return;
    this.burstBytes += bytes;
    this.lastOutput = now;
    if (this.burstBytes >= ATTENTION_TIMING.minBurstBytes) {
      if (this.current !== "working") {
        this.interrupting = false;
        this.workingSince = now;
      }
      this.ending = null;
      this.set("working");
    }
    this.arm(this.config.quietMs);
  }

  /** PTY resize: the redraw that follows does not count. */
  resized(): void {
    this.ignoreFor(ATTENTION_TIMING.resizeGraceMs);
  }

  /** The terminal gained or lost focus: programs then often redraw. */
  focusChanged(): void {
    this.ignoreFor(ATTENTION_TIMING.echoGraceMs);
  }

  /** The user is typing in the session: notice gone, the echo does not count as work. */
  typed(): void {
    this.ignoreFor(ATTENTION_TIMING.echoGraceMs);
    this.seen();
  }

  /**
   * The user sent Ctrl+C or Escape while the program works: the quiet that follows ends the phase
   * with `endedBy` null, so nothing takes the interruption for finished work (messageQueue.ts).
   */
  interrupted(): void {
    this.disturbed = true;
    if (this.current === "working") this.interrupting = true;
  }

  /**
   * Something was submitted to the program (Enter, a paste followed by Enter): the next working
   * phase is a task, and its quiet end counts as done.
   */
  submitted(): void {
    this.task = true;
  }

  /** The session was shown. */
  seen(): void {
    if (this.current === "attention") this.set("idle");
  }

  bell(): void {
    // An exit says more than a bell that follows it.
    if (this.why === "exit") return;
    this.alert("bell");
  }

  exited(): void {
    if (this.stopping) {
      this.stopping = false;
      this.ending = null;
      this.set("idle");
      return;
    }
    this.alert("exit");
  }

  /**
   * The user ends the process themselves (stop button, menu): output during shutdown and the
   * process exit report nothing, and an open notice counts as seen.
   */
  stopRequested(): void {
    this.stopping = true;
    this.task = false;
    this.cancel();
    this.ending = null;
    this.set("idle");
  }

  /** Ending failed and the process keeps running: notices work as usual again. */
  stopFailed(): void {
    this.stopping = false;
  }

  /** Restart: everything back to the start. */
  reset(): void {
    this.cancel();
    this.stopping = false;
    this.ignoreUntil = Number.NEGATIVE_INFINITY;
    this.ending = null;
    this.interrupting = false;
    this.task = false;
    this.finished = false;
    this.disturbed = false;
    this.set("idle");
  }

  setConfig(config: AttentionConfig): void {
    const shown = this.state;
    this.config = config;
    if (!config.enabled && this.current === "attention") {
      this.current = "idle";
      this.why = null;
    }
    // Off takes the shown state away, on shows work that is under way.
    if (this.state !== shown) this.onChange(this.state, this.why);
  }

  dispose(): void {
    this.cancel();
  }

  private alert(reason: AttentionReason): void {
    this.cancel();
    this.task = false;
    this.disturbed = true;
    this.ending = reason;
    if (this.unnoticed()) this.set("idle");
    else this.set("attention", reason);
  }

  private ignoreFor(ms: number): void {
    this.ignoreUntil = Math.max(this.ignoreUntil, this.clock.now() + ms);
  }

  private arm(ms: number): void {
    if (this.timer !== null) return;
    this.timer = this.clock.setTimeout(() => {
      this.quiet();
    }, ms);
  }

  private quiet(): void {
    this.timer = null;
    const remaining = this.lastOutput + this.config.quietMs - this.clock.now();
    if (remaining > 0) {
      this.arm(remaining);
      return;
    }
    this.burstBytes = 0;
    if (this.current !== "working") return;
    const task =
      this.task || this.lastOutput - this.workingSince >= ATTENTION_TIMING.sustainedWorkMs;
    this.task = false;
    // A redraw without a task ends like an interruption: resting, nothing finished.
    this.ending = this.interrupting || !task ? null : "quiet";
    if (this.ending === "quiet") this.finished = true;
    this.interrupting = false;
    if (this.unnoticed() || !task) this.set("idle");
    else this.set("attention", "quiet");
  }

  /** Nothing to report: the notices are off, or the user is looking. */
  private unnoticed(): boolean {
    return !this.config.enabled || this.isWatched();
  }

  private cancel(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.burstBytes = 0;
  }

  private set(state: AttentionState, reason: AttentionReason | null = null): void {
    const why = state === "attention" ? reason : null;
    if (state === this.current && why === this.why) return;
    this.current = state;
    this.why = why;
    if (this.config.enabled) this.onChange(state, why);
  }
}
