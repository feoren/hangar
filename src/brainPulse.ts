// The life of the second brain (ADR 0040): neurons that fire, impulses of light that run along the
// synapses to the neighbors, the quiet impulses that come on their own now and then, and when the
// brain may move at all. Pure (time and randomness come in from outside), tested in
// brainPulse.test.ts.

import type { BrainShape } from "./brainShape";

/** How long a fired neuron takes to fade to a third of its glow, in seconds. */
export const DECAY_SECONDS = 1.6;
/** Impulses alive at most; a busy agent never floods the brain. */
export const MAX_PULSES = 160;
/** Speed of an impulse in brain units per second (the brain is about 2 units long). */
export const PULSE_SPEED = 2.4;
/** An impulse below this strength stops instead of passing on. */
const MIN_STRENGTH = 0.18;
/** Share of the strength an impulse keeps at each neuron it passes. */
const PASS_ON = 0.68;
/** Neighbors an impulse passes on to at most; a fired neuron starts at most this many more. */
const BRANCHES = 2;
const FIRE_BRANCHES = 4;

/**
 * Colors of the impulses (indices into the renderer's palette): the quiet ambient light, then the
 * session states of stateLook.ts, the agent's color for what it works on.
 */
export const TINTS = ["ambient", "working", "done", "asks", "idle", "failed"] as const;
export type Tint = (typeof TINTS)[number];

export function tintIndex(tint: Tint): number {
  return TINTS.indexOf(tint);
}

/** One impulse on its way along a synapse. */
export interface Pulse {
  synapse: number;
  /** From the synapse's `from` to its `to`; else the other way. */
  forward: boolean;
  /** Progress along the synapse, 0 to 1. */
  t: number;
  strength: number;
  /** Neurons it may still pass on through. */
  hops: number;
  tint: number;
}

export interface PulseState {
  /** Glow of each neuron, 0 to 1. */
  activation: Float32Array;
  /** The tint of each neuron's last firing. */
  tints: Uint8Array;
  pulses: Pulse[];
  /** Seconds until the next impulse that comes on its own. */
  untilSpontaneous: number;
}

/** The ends of each synapse and its drawn length. */
export interface Wiring {
  from: Int32Array;
  to: Int32Array;
  length: Float32Array;
  /** For each neuron the synapses it takes part in. */
  byNeuron: readonly (readonly number[])[];
}

export function createPulseState(neurons: number, random: () => number): PulseState {
  return {
    activation: new Float32Array(neurons),
    tints: new Uint8Array(neurons),
    pulses: [],
    untilSpontaneous: spontaneousGap(random),
  };
}

/** Seconds between two impulses that come on their own: calm, never in a beat. */
export function spontaneousGap(random: () => number): number {
  return 1.4 + random() * 3.2;
}

function other(wiring: Wiring, synapse: number, neuron: number): number {
  const from = wiring.from[synapse] ?? -1;
  return from === neuron ? (wiring.to[synapse] ?? -1) : from;
}

/** Up to `limit` synapses of `neuron` chosen at random, without `except`. */
function pickSynapses(
  wiring: Wiring,
  neuron: number,
  limit: number,
  except: number,
  random: () => number,
): number[] {
  const all = (wiring.byNeuron[neuron] ?? []).filter((synapse) => synapse !== except);
  if (all.length <= limit) return [...all];
  const picked: number[] = [];
  const pool = [...all];
  while (picked.length < limit && pool.length > 0) {
    const at = Math.floor(random() * pool.length);
    const [synapse] = pool.splice(at, 1);
    if (synapse !== undefined) picked.push(synapse);
  }
  return picked;
}

function launch(
  state: PulseState,
  wiring: Wiring,
  neuron: number,
  synapse: number,
  strength: number,
  hops: number,
  tint: number,
): void {
  if (state.pulses.length >= MAX_PULSES) return;
  state.pulses.push({
    synapse,
    forward: (wiring.from[synapse] ?? -1) === neuron,
    t: 0,
    strength,
    hops,
    tint,
  });
}

/**
 * A neuron fires: it lights up at `strength` (never dimmer than it already is) and sends
 * impulses along up to four of its synapses, which pass on `hops` times.
 */
export function fire(
  state: PulseState,
  wiring: Wiring,
  neuron: number,
  options: { strength: number; hops: number; tint: number },
  random: () => number,
): void {
  if (neuron < 0 || neuron >= state.activation.length) return;
  state.activation[neuron] = Math.max(state.activation[neuron] ?? 0, options.strength);
  state.tints[neuron] = options.tint;
  if (options.hops <= 0) return;
  for (const synapse of pickSynapses(wiring, neuron, FIRE_BRANCHES, -1, random)) {
    launch(state, wiring, neuron, synapse, options.strength, options.hops, options.tint);
  }
}

/** Sends one impulse along `synapse`, starting at `neuron` (an agent's thought to a file). */
export function send(
  state: PulseState,
  wiring: Wiring,
  neuron: number,
  synapse: number,
  options: { strength: number; hops: number; tint: number },
): void {
  launch(state, wiring, neuron, synapse, options.strength, options.hops, options.tint);
}

/**
 * Advances the brain by `dt` seconds: glows fade, impulses travel, and one that arrives lights
 * its neuron and passes on to up to two neighbors, weaker each time. Now and then a neuron
 * fires on its own (`spontaneous` picks which; `null` for none). Returns whether anything still
 * moves, so the caller can slow its frames when the brain is at rest.
 */
export function step(
  state: PulseState,
  wiring: Wiring,
  dt: number,
  random: () => number,
  spontaneous: (() => number | null) | null,
): boolean {
  const fade = Math.exp(-dt / DECAY_SECONDS);
  let glowing = false;
  for (let index = 0; index < state.activation.length; index += 1) {
    const value = (state.activation[index] ?? 0) * fade;
    state.activation[index] = value < 0.004 ? 0 : value;
    if (value >= 0.004) glowing = true;
  }
  const arrived: Pulse[] = [];
  const moving: Pulse[] = [];
  for (const pulse of state.pulses) {
    const length = Math.max(0.02, wiring.length[pulse.synapse] ?? 0.02);
    const t = pulse.t + (dt * PULSE_SPEED) / length;
    if (t >= 1) arrived.push(pulse);
    else moving.push({ ...pulse, t });
  }
  state.pulses = moving;
  for (const pulse of arrived) {
    const target = pulse.forward
      ? (wiring.to[pulse.synapse] ?? -1)
      : (wiring.from[pulse.synapse] ?? -1);
    if (target < 0 || target >= state.activation.length) continue;
    state.activation[target] = Math.max(state.activation[target] ?? 0, pulse.strength);
    state.tints[target] = pulse.tint;
    const strength = pulse.strength * PASS_ON;
    if (pulse.hops <= 1 || strength < MIN_STRENGTH) continue;
    for (const synapse of pickSynapses(wiring, target, BRANCHES, pulse.synapse, random)) {
      if (other(wiring, synapse, target) < 0) continue;
      launch(state, wiring, target, synapse, strength, pulse.hops - 1, pulse.tint);
    }
  }
  if (spontaneous !== null) {
    state.untilSpontaneous -= dt;
    if (state.untilSpontaneous <= 0) {
      state.untilSpontaneous = spontaneousGap(random);
      const neuron = spontaneous();
      if (neuron !== null) {
        fire(
          state,
          wiring,
          neuron,
          { strength: 0.55, hops: 3, tint: tintIndex("ambient") },
          random,
        );
      }
    }
  }
  return glowing || state.pulses.length > 0 || arrived.length > 0;
}

/** Drops the impulses on synapses from `first` on, when those synapses were replaced. */
export function dropPulsesFrom(state: PulseState, first: number): void {
  state.pulses = state.pulses.filter((pulse) => pulse.synapse < first);
}

// ---------------------------------------------------------------------------------------------
// When the brain may move

export interface BrainMotion {
  /** The system asks for less motion (`prefers-reduced-motion: reduce`). */
  reducedMotion: boolean;
  /** Hangar saves energy on battery right now (power.ts `savingActive`). */
  powerSaving: boolean;
  /** Calm mode is on (calm.ts, ADR 0042): animations step aside, the brain included. */
  calm: boolean;
  /** The window is not hidden or minimized. */
  windowVisible: boolean;
  /** The canvas is in view (the sidebar or the view may hide it). */
  onScreen: boolean;
}

/** Why the brain stands still though it is in view; `null` when it may move. */
export type BrainStillReason = "reducedMotion" | "powerSaving" | "calm";

export function brainStillReason(motion: BrainMotion): BrainStillReason | null {
  if (motion.reducedMotion) return "reducedMotion";
  if (motion.powerSaving) return "powerSaving";
  if (motion.calm) return "calm";
  return null;
}

/** Whether the brain animates; otherwise it shows one calm still frame (and redraws on input). */
export function brainMayMove(motion: BrainMotion): boolean {
  return motion.windowVisible && motion.onScreen && brainStillReason(motion) === null;
}

/**
 * Milliseconds between two frames: 60 per second while something moves (an impulse, a drag, the
 * spin after it), 30 while the brain only breathes, which is smooth enough for its slow turn and
 * halves the work at rest. The sidebar's minimap is small and beside the work: it has no input,
 * and its impulses are not worth more frames, so it draws 10 per second whatever moves.
 */
export function frameInterval(busy: boolean, mini = false): number {
  if (mini) return MINI_FRAME_MS;
  return busy ? 1000 / 60 : 1000 / 30;
}

/** The minimap's one pace: 10 frames per second. */
export const MINI_FRAME_MS = 100;

/** The slow turn at rest, in radians per second: a full turn in about two minutes. */
export const IDLE_SPIN = 0.05;

/** Whether the second brain turns on its own, and how fast (1: the pace it was made for). */
export interface BrainSpin {
  on: boolean;
  pace: number;
}

/**
 * The galaxy turns itself, about the axis of its leaning disc. The camera stays before it: going
 * round, it would see the disc from its edge and the spiral would be gone.
 */
export function turnsItself(shape: BrainShape): boolean {
  return shape === "galaxy";
}

/** The camera's turn at rest round `shape`. */
export function idleSpin(shape: BrainShape, spin: BrainSpin): number {
  return spin.on && !turnsItself(shape) ? IDLE_SPIN * spin.pace : 0;
}

/**
 * The spin left after a drag, slowing to the turn at `rest`: `velocity` in radians per second after
 * `dt` seconds, with a soft friction.
 */
export function coast(velocity: number, dt: number, rest: number): number {
  const slowed = rest + (velocity - rest) * Math.exp(-dt * 2.4);
  return Math.abs(slowed - rest) < 0.002 ? rest : slowed;
}
