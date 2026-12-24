import { describe, expect, it } from "vitest";

import { synapsesByNeuron } from "./brain";
import {
  brainMayMove,
  brainStillReason,
  coast,
  createPulseState,
  DECAY_SECONDS,
  dropPulsesFrom,
  fire,
  frameInterval,
  IDLE_SPIN,
  idleSpin,
  MAX_PULSES,
  send,
  step,
  tintIndex,
  type Wiring,
} from "./brainPulse";
import { seededRandom } from "./brainLayout";

/** A chain 0 - 1 - 2 - 3 - 4 with synapses of length 0.1. */
function chain(count: number): Wiring {
  const pairs = Array.from({ length: count - 1 }, (_, index) => ({ from: index, to: index + 1 }));
  return {
    from: Int32Array.from(pairs.map((pair) => pair.from)),
    to: Int32Array.from(pairs.map((pair) => pair.to)),
    length: Float32Array.from(pairs.map(() => 0.1)),
    byNeuron: synapsesByNeuron(count, pairs),
  };
}

const still = () => null;

describe("firing and impulses", () => {
  it("lights the neuron and sends impulses that light their neighbors", () => {
    const random = seededRandom(1);
    const wiring = chain(5);
    const state = createPulseState(5, random);
    fire(state, wiring, 2, { strength: 1, hops: 2, tint: tintIndex("working") }, random);
    expect(state.activation[2]).toBe(1);
    expect(state.tints[2]).toBe(tintIndex("working"));
    expect(state.pulses).toHaveLength(2);
    // 0.1 long at 2.4 per second: arrived well within 0.2 seconds.
    step(state, wiring, 0.2, random, still);
    expect(state.activation[1]).toBeGreaterThan(0.9);
    expect(state.activation[3]).toBeGreaterThan(0.9);
    expect(state.tints[1]).toBe(tintIndex("working"));
    // Passed on once more, weaker and never back the way they came.
    expect(state.pulses).toHaveLength(2);
    expect(state.pulses.every((pulse) => pulse.strength < 1)).toBe(true);
    step(state, wiring, 0.2, random, still);
    expect(state.activation[0]).toBeGreaterThan(0);
    expect(state.activation[4]).toBeGreaterThan(0);
    expect(state.pulses).toHaveLength(0);
  });

  it("fades a glow by a third over its decay time", () => {
    const random = seededRandom(2);
    const wiring = chain(2);
    const state = createPulseState(2, random);
    fire(state, wiring, 0, { strength: 1, hops: 0, tint: 0 }, random);
    expect(state.pulses).toHaveLength(0);
    step(state, wiring, DECAY_SECONDS, random, still);
    expect(state.activation[0]).toBeCloseTo(Math.exp(-1), 5);
    const moving = step(state, wiring, 30, random, still);
    expect(state.activation[0]).toBe(0);
    expect(moving).toBe(false);
  });

  it("never keeps more impulses than the limit", () => {
    const random = seededRandom(3);
    const wiring = chain(3);
    const state = createPulseState(3, random);
    for (let round = 0; round < MAX_PULSES; round += 1) {
      fire(state, wiring, 1, { strength: 1, hops: 5, tint: 0 }, random);
    }
    expect(state.pulses).toHaveLength(MAX_PULSES);
  });

  it("sends a thought along one synapse and drops replaced ones", () => {
    const random = seededRandom(4);
    const wiring = chain(4);
    const state = createPulseState(4, random);
    send(state, wiring, 3, 2, { strength: 0.9, hops: 1, tint: 1 });
    expect(state.pulses[0]?.forward).toBe(false);
    send(state, wiring, 0, 0, { strength: 0.9, hops: 1, tint: 1 });
    dropPulsesFrom(state, 1);
    expect(state.pulses.map((pulse) => pulse.synapse)).toEqual([0]);
  });

  it("fires a neuron on its own now and then, and never when none is offered", () => {
    const random = seededRandom(5);
    const wiring = chain(3);
    const state = createPulseState(3, random);
    step(state, wiring, 10, random, () => 1);
    expect(state.activation[1]).toBeGreaterThan(0);
    const quiet = createPulseState(3, random);
    step(quiet, wiring, 10, random, () => null);
    expect(Array.from(quiet.activation)).toEqual([0, 0, 0]);
  });
});

describe("when the brain may move", () => {
  const free = {
    reducedMotion: false,
    powerSaving: false,
    calm: false,
    windowVisible: true,
    onScreen: true,
  };

  it("moves only when nothing asks for rest", () => {
    expect(brainMayMove(free)).toBe(true);
    expect(brainMayMove({ ...free, reducedMotion: true })).toBe(false);
    expect(brainMayMove({ ...free, powerSaving: true })).toBe(false);
    expect(brainMayMove({ ...free, calm: true })).toBe(false);
    expect(brainMayMove({ ...free, windowVisible: false })).toBe(false);
    expect(brainMayMove({ ...free, onScreen: false })).toBe(false);
  });

  it("names the person's wish for less motion before power saving", () => {
    expect(brainStillReason(free)).toBeNull();
    expect(brainStillReason({ ...free, powerSaving: true })).toBe("powerSaving");
    expect(brainStillReason({ ...free, powerSaving: true, reducedMotion: true })).toBe(
      "reducedMotion",
    );
  });

  it("stands still in calm mode and says so after the other reasons", () => {
    expect(brainStillReason({ ...free, calm: true })).toBe("calm");
    expect(brainStillReason({ ...free, calm: true, powerSaving: true })).toBe("powerSaving");
  });

  it("draws 60 frames while busy and 30 at rest, the minimap always 10", () => {
    expect(frameInterval(true)).toBeCloseTo(1000 / 60);
    expect(frameInterval(false)).toBeCloseTo(1000 / 30);
    // Impulses and thoughts never speed the minimap up.
    expect(frameInterval(true, true)).toBe(100);
    expect(frameInterval(false, true)).toBe(100);
  });

  it("lets a flick coast back to the idle turn", () => {
    let spin = 2;
    for (let frame = 0; frame < 300; frame += 1) spin = coast(spin, 1 / 60, IDLE_SPIN);
    expect(spin).toBe(IDLE_SPIN);
    expect(coast(2, 1 / 60, IDLE_SPIN)).toBeLessThan(2);
    // To a stop where the brain does not turn on its own.
    for (let frame = 0; frame < 300; frame += 1) spin = coast(spin, 1 / 60, 0);
    expect(spin).toBe(0);
  });

  it("turns at the person's pace, and not at all once they switched it off", () => {
    expect(idleSpin("helix", { on: true, pace: 1 })).toBe(IDLE_SPIN);
    expect(idleSpin("helix", { on: true, pace: 2.5 })).toBeCloseTo(IDLE_SPIN * 2.5);
    expect(idleSpin("helix", { on: false, pace: 2.5 })).toBe(0);
    // The galaxy's disc turns itself; the camera would only show it from its edge.
    expect(idleSpin("galaxy", { on: true, pace: 1 })).toBe(0);
  });
});
