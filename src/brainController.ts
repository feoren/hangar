// The second brain's loop and input on one canvas (ADR 0040): the camera (drag turns, the wheel
// zooms, a spin that coasts after a drag), picking the neuron under the pointer, the agents'
// cores with their thoughts and sub-agents, and the frames: 60 per second while something moves,
// 30 while it only breathes, none at all while it must stand still (then one calm frame on each
// change). The rules live in the pure modules; this class wires them to the DOM.

import { otherEnd, synapsesByNeuron, type BrainGraph, type Synapse } from "./brain";
import { MAX_HELD, type Core } from "./brainActivity";
import {
  fitDistance,
  hashText,
  positionOf,
  seededRandom,
  type BrainLayout,
  type Vec3,
} from "./brainLayout";
import {
  coast,
  createPulseState,
  dropPulsesFrom,
  fire,
  frameInterval,
  IDLE_SPIN,
  send,
  step,
  tintIndex,
  type PulseState,
  type Tint,
  type Wiring,
} from "./brainPulse";
import {
  BrainScene,
  project,
  pulsePoint,
  type BrainPalette,
  type Camera,
  type Rgb,
  type Sprite,
} from "./brainRender";
import {
  advanceMorph,
  bendFor,
  blendBend,
  blendDust,
  blendPositions,
  DEFAULT_SHAPE,
  MINI_SCALE,
  shapeCores,
  shapeDust,
  type BendRule,
  type BrainShape,
} from "./brainShapes";
import type { LookState } from "./stateLook";

/** Session cores shown at most; more sessions in one folder share the brain's middle poorly. */
export const MAX_CORES = 8;
/** Sub-agents drawn around one core at most. */
const MAX_SATELLITES = 8;
/** Seconds between two thoughts of a working agent toward one of its files. */
const THOUGHT_SECONDS = 1.1;
/** How far the pointer may move between press and release and still count as a click. */
const CLICK_SLOP = 5;
const ZOOM = { min: 1.5, max: 4.6, start: 2.45 } as const;
const PITCH_LIMIT = 1.15;
/** The minimap looks a little closer: the brain fills its small frame. */
const MINI_DISTANCE = 1.95;

export type Hit =
  { kind: "neuron"; index: number } | { kind: "core"; sessionId: number; index: number };

export interface ControllerEvents {
  /** The pointer came over a neuron or core, or left it (`null`); `x`, `y` in CSS pixels. */
  onHover: (hit: Hit | null) => void;
  /** Where the hovered thing is drawn now, each frame while it moves; `null` when hidden. */
  onHoverMove: (point: { x: number; y: number } | null) => void;
  onClick: (hit: Hit) => void;
  /** The GPU dropped the context; the view shows its hint. */
  onLost: () => void;
}

function tintOf(look: LookState | null): Tint {
  return look ?? "idle";
}

export class BrainController {
  private readonly scene: BrainScene;
  private readonly canvas: HTMLCanvasElement;
  private readonly events: ControllerEvents;
  private graph: BrainGraph | null = null;
  private layout: BrainLayout | null = null;
  private palette: BrainPalette | null = null;
  private cores: Core[] = [];
  private corePoints: Vec3[] = [];
  private wiring: Wiring = {
    from: new Int32Array(0),
    to: new Int32Array(0),
    length: new Float32Array(0),
    byNeuron: [],
  };
  private bends = new Float32Array(0);
  /** The shape the neurons have, or glide into (brainShapes.ts). */
  private shape: BrainShape = DEFAULT_SHAPE;
  /** The layout of `shape`; `layout` is a blend of two while the neurons glide. */
  private target: BrainLayout | null = null;
  private morph: {
    t: number;
    from: Float32Array;
    fromDust: Float32Array;
    fromCores: readonly Vec3[];
    fromBend: BendRule;
  } | null = null;
  private bendRule: BendRule = bendFor(DEFAULT_SHAPE);
  /** What the agents' thoughts connect, kept for when the cores move. */
  private thoughts: { from: number; to: number }[] = [];
  /** The kind of each wired synapse (the graph's, then the thoughts'), for its arc. */
  private kinds: (Synapse["kind"] | "thought")[] = [];
  /** Synapses of the graph; the agents' thoughts follow from this index on. */
  private graphSynapses = 0;
  private pulses: PulseState;
  private readonly random = seededRandom(hashText(String(Date.now())));
  /** From the side and a little above, the view that reads as a brain at once. */
  private camera: Camera = { yaw: 1.2, pitch: 0.16, distance: ZOOM.start };
  private spin = IDLE_SPIN;
  /** The person zoomed: a resize keeps their distance. */
  private zoomed = false;
  private moving = false;
  private frame = 0;
  /** A wait before the next frame while the brain only breathes (no frame callback meanwhile). */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The sidebar's minimap: no input of its own, fewer frames, plain pixels. */
  private readonly mini: boolean;
  private lastTick = 0;
  private lastDraw = 0;
  private time = 0;
  private sinceThought = 0;
  private dim: Float32Array | null = null;
  private matches: readonly number[] = [];
  private hovered: Hit | null = null;
  private pointer: { x: number; y: number } | null = null;
  private drag: {
    id: number;
    x: number;
    y: number;
    startX: number;
    startY: number;
    at: number;
    velocity: number;
  } | null = null;
  private redraw = false;
  private readonly cleanups: (() => void)[] = [];

  static create(
    canvas: HTMLCanvasElement,
    events: ControllerEvents,
    options: { mini: boolean } = { mini: false },
  ): BrainController | null {
    const scene = BrainScene.create(canvas);
    return scene === null ? null : new BrainController(canvas, scene, events, options.mini);
  }

  private constructor(
    canvas: HTMLCanvasElement,
    scene: BrainScene,
    events: ControllerEvents,
    mini: boolean,
  ) {
    this.canvas = canvas;
    this.scene = scene;
    this.events = events;
    this.mini = mini;
    this.pulses = createPulseState(0, this.random);
    if (mini) this.camera = { ...this.camera, distance: MINI_DISTANCE };
    // Not in HTMLElementEventMap: attached by name.
    const lost = (event: Event) => {
      event.preventDefault();
      this.stop();
      this.events.onLost();
    };
    canvas.addEventListener("webglcontextlost", lost);
    this.cleanups.push(() => {
      canvas.removeEventListener("webglcontextlost", lost);
    });
    // The minimap is one button: its own element takes the click, the canvas takes nothing.
    if (mini) return;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      canvas.addEventListener(type, listener, options);
      this.cleanups.push(() => {
        canvas.removeEventListener(type, listener, options);
      });
    };
    on("pointerdown", (event) => {
      this.pointerDown(event);
    });
    on("pointermove", (event) => {
      this.pointerMove(event);
    });
    on("pointerup", (event) => {
      this.pointerUp(event);
    });
    on("pointercancel", () => {
      this.drag = null;
      canvas.classList.remove("dragging");
    });
    on("pointerleave", () => {
      this.pointer = null;
      if (this.drag === null) this.setHovered(null);
    });
    on(
      "wheel",
      (event) => {
        this.wheel(event);
      },
      { passive: false },
    );
  }

  resize(width: number, height: number, pixelRatio: number): void {
    // The minimap is small and soft anyway: plain pixels spare the GPU.
    this.scene.resize(width, height, this.mini ? 1 : pixelRatio);
    // Until the person zooms, a narrow view steps back so the whole brain stays in it.
    this.refit(width, height);
    this.requestDraw();
  }

  /** The camera's distance for a view of this size and the shape: it keeps the whole shape in. */
  private refit(width: number, height: number): void {
    if (this.zoomed || height <= 0) return;
    const base = this.mini ? MINI_DISTANCE * MINI_SCALE[this.shape] : ZOOM.start;
    this.camera = { ...this.camera, distance: fitDistance(base, width / height, ZOOM.max) };
  }

  /** What the scene draws besides the neurons: the shape's dust and the arcs of its synapses. */
  private look(dust?: Float32Array, bend?: BendRule): { dust: Float32Array; bend: BendRule } {
    return { dust: dust ?? shapeDust(this.shape), bend: bend ?? bendFor(this.shape) };
  }

  /** A new graph with its layout (or the same graph in new colors). */
  setGraph(
    graph: BrainGraph,
    layout: BrainLayout,
    palette: BrainPalette,
    shape: BrainShape = DEFAULT_SHAPE,
  ): void {
    const same = this.graph === graph;
    this.graph = graph;
    this.layout = layout;
    this.target = layout;
    this.morph = null;
    this.shape = shape;
    this.bendRule = bendFor(shape);
    this.palette = palette;
    const { width, height } = this.scene.size();
    this.refit(width, height);
    this.scene.setGraph(graph, layout.positions, palette, this.look());
    if (!same) {
      this.pulses = createPulseState(graph.neurons.length + MAX_CORES, this.random);
      this.dim = null;
      this.matches = [];
      this.setHovered(null);
    }
    this.rewire();
    this.requestDraw();
  }

  /**
   * Another shape for the same graph: the neurons glide there, or jump when the brain stands
   * still (reduced motion, power saving, hidden), so a still brain never moves on its own.
   */
  setShape(shape: BrainShape, layout: BrainLayout): void {
    const palette = this.palette;
    const graph = this.graph;
    const from = this.layout;
    if (graph === null || palette === null || from === null) return;
    if (shape === this.shape && layout === this.target) return;
    // The neurons start where they are drawn now, also when a glide is still under way.
    const fromPositions = Float32Array.from(from.positions);
    const fromDust = this.morph === null ? shapeDust(this.shape) : this.currentDust();
    const fromCores = this.corePoints.slice();
    const fromBend = this.bendRule;
    this.shape = shape;
    this.target = layout;
    this.refit(this.scene.size().width, this.scene.size().height);
    this.setHovered(null);
    if (!this.moving || from.positions.length !== layout.positions.length) {
      this.morph = null;
      this.layout = layout;
      this.bendRule = bendFor(shape);
      this.scene.setGraph(graph, layout.positions, palette, this.look());
      this.rewire();
      this.requestDraw();
      return;
    }
    this.layout = { positions: new Float32Array(fromPositions), regions: layout.regions };
    this.morph = { t: 0, from: fromPositions, fromDust, fromCores, fromBend };
    this.requestDraw();
  }

  /** The dust as drawn now, mid glide. */
  private currentDust(): Float32Array {
    const morph = this.morph;
    const to = shapeDust(this.shape);
    if (morph === null) return to;
    const out = new Float32Array(to.length);
    blendDust(morph.fromDust, to, morph.t, out);
    return out;
  }

  /** One step of the glide: the neurons, the dust, the cores and the arcs at time `t`. */
  private glide(): void {
    const morph = this.morph;
    const target = this.target;
    const graph = this.graph;
    const palette = this.palette;
    const layout = this.layout;
    if (morph === null || target === null || graph === null || palette === null) return;
    if (layout === null) return;
    const done = morph.t >= 1;
    if (done) {
      this.morph = null;
      this.layout = target;
      this.bendRule = bendFor(this.shape);
      this.scene.setGraph(graph, target.positions, palette, this.look());
    } else {
      blendPositions(morph.from, target.positions, morph.t, layout.positions);
      this.bendRule = blendBend(morph.fromBend, bendFor(this.shape), morph.t);
      this.scene.setGraph(
        graph,
        layout.positions,
        palette,
        this.look(this.currentDust(), this.bendRule),
      );
    }
    this.refreshGeometry();
    if (done && this.pointer !== null) this.setHovered(this.pick(this.pointer.x, this.pointer.y));
  }

  /** The sessions in this folder; thoughts and wiring follow. */
  setCores(cores: readonly Core[]): void {
    this.cores = cores.slice(0, MAX_CORES);
    this.rewire();
    this.requestDraw();
  }

  /** Files an agent just changed: they fire in its session's color. */
  touch(fresh: readonly { sessionId: number; neuron: number }[]): void {
    for (const { sessionId, neuron } of fresh) {
      const core = this.cores.find((entry) => entry.id === sessionId);
      const tint = tintIndex(tintOf(core?.look ?? "working"));
      fire(this.pulses, this.wiring, neuron, { strength: 1, hops: 3, tint }, this.random);
    }
    this.requestDraw();
  }

  /** Search: the matches stay bright, everything else steps back; `null` ends the search. */
  setMatches(matches: readonly number[] | null): void {
    const graph = this.graph;
    if (graph === null) return;
    if (matches === null) {
      this.dim = null;
      this.matches = [];
    } else {
      const dim = new Float32Array(graph.neurons.length).fill(1);
      for (const index of matches) dim[index] = 0;
      this.dim = dim;
      this.matches = matches;
    }
    this.requestDraw();
  }

  /** Whether the brain may move (brainPulse.ts `brainMayMove`); still it draws one frame. */
  setMoving(moving: boolean): void {
    if (moving === this.moving) {
      this.requestDraw();
      return;
    }
    this.moving = moving;
    if (moving) {
      this.lastTick = performance.now();
      this.loop();
    } else {
      this.stop();
      this.spin = 0;
      // A glide never stays half way on a brain that stands still.
      if (this.morph !== null) {
        this.morph.t = 1;
        this.glide();
      }
      this.requestDraw();
    }
  }

  dispose(): void {
    this.stop();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.scene.dispose();
  }

  // -------------------------------------------------------------------------------------------

  private stop(): void {
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One frame soon, also while the brain stands still (a drag, a new search, new colors). */
  private requestDraw(): void {
    if (this.moving) {
      this.redraw = true;
      // A drag must not wait for the breath's slow frames.
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
        this.loop();
      }
      return;
    }
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw(0);
    });
  }

  /**
   * One frame, then the next: at once while something moves, after a wait while the brain only
   * breathes, so the window sleeps between its frames (frameInterval in brainPulse.ts).
   */
  private loop(): void {
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      const dt = Math.min(0.1, Math.max(0, (now - this.lastTick) / 1000));
      this.lastTick = now;
      const busy = this.advance(dt) || this.redraw;
      this.redraw = false;
      this.lastDraw = now;
      this.draw(1);
      if (!this.moving) return;
      const wait = frameInterval(busy, this.mini) - (performance.now() - now);
      if (wait <= 4) {
        this.loop();
        return;
      }
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.moving) this.loop();
      }, wait);
    });
  }

  /** Moves time on; returns whether something moves faster than the idle breath. */
  private advance(dt: number): boolean {
    this.time += dt;
    if (this.drag === null) {
      this.spin = coast(this.spin, dt);
      this.camera = { ...this.camera, yaw: this.camera.yaw + this.spin * dt };
    }
    this.think(dt);
    const gliding = this.morph !== null;
    if (this.morph !== null) {
      this.morph.t = advanceMorph(this.morph.t, dt);
      this.glide();
    }
    const neurons = this.graph?.neurons.length ?? 0;
    const alive = step(this.pulses, this.wiring, dt, this.random, () =>
      neurons > 1 ? 1 + Math.floor(this.random() * (neurons - 1)) : null,
    );
    return alive || gliding || this.drag !== null || Math.abs(this.spin - IDLE_SPIN) > 0.01;
  }

  /** A working agent sends a thought to one of its files now and then. */
  private think(dt: number): void {
    this.sinceThought += dt;
    if (this.sinceThought < THOUGHT_SECONDS) return;
    this.sinceThought = 0;
    const first = this.graph?.neurons.length ?? 0;
    let synapse = this.graphSynapses;
    for (const [order, core] of this.cores.entries()) {
      const held = core.held.slice(0, MAX_HELD);
      if (core.look === "working" && held.length > 0) {
        const pick = synapse + Math.floor(this.random() * held.length);
        send(this.pulses, this.wiring, first + order, pick, {
          strength: 0.95,
          hops: 2,
          tint: tintIndex("working"),
        });
      }
      synapse += held.length;
    }
  }

  /** The wiring of the graph's synapses plus the thoughts from each core to its files. */
  private rewire(): void {
    const graph = this.graph;
    const layout = this.layout;
    const palette = this.palette;
    if (graph === null || layout === null || palette === null) return;
    const first = graph.neurons.length;
    const thoughts: { from: number; to: number }[] = [];
    for (const [order, core] of this.cores.entries()) {
      for (const neuron of core.held.slice(0, MAX_HELD))
        thoughts.push({ from: first + order, to: neuron });
    }
    const all = [
      ...graph.synapses.map((synapse) => ({
        from: synapse.from,
        to: synapse.to,
        kind: synapse.kind,
      })),
      ...thoughts.map((thought) => ({ ...thought, kind: "thought" as const })),
    ];
    const from = new Int32Array(all.length);
    const to = new Int32Array(all.length);
    for (const [index, synapse] of all.entries()) {
      from[index] = synapse.from;
      to[index] = synapse.to;
    }
    // The thoughts were rebuilt: impulses on the old ones would run along the wrong arcs.
    dropPulsesFrom(this.pulses, graph.synapses.length);
    this.graphSynapses = graph.synapses.length;
    this.wiring = {
      from,
      to,
      length: new Float32Array(all.length),
      byNeuron: synapsesByNeuron(first + MAX_CORES, all),
    };
    this.bends = new Float32Array(all.length);
    this.kinds = all.map((synapse) => synapse.kind);
    this.thoughts = thoughts;
    this.refreshGeometry();
  }

  /** Where the cores float now: in the shape's place for them, or on their way there. */
  private currentCores(): Vec3[] {
    const cores = shapeCores(this.shape, this.cores.length);
    const morph = this.morph;
    if (morph === null) return cores;
    const own = Math.min(1, Math.max(0, morph.t));
    const eased = own * own * (3 - 2 * own);
    return cores.map((core, index): Vec3 => {
      const before = morph.fromCores[index] ?? core;
      return [
        before[0] + (core[0] - before[0]) * eased,
        before[1] + (core[1] - before[1]) * eased,
        before[2] + (core[2] - before[2]) * eased,
      ];
    });
  }

  /**
   * The parts of the wiring that follow the neurons' places: the cores, the length and the arc of
   * each synapse (the impulses run along them) and the thoughts. Runs on every step of a glide.
   */
  private refreshGeometry(): void {
    const graph = this.graph;
    const layout = this.layout;
    const palette = this.palette;
    if (graph === null || layout === null || palette === null) return;
    const first = graph.neurons.length;
    this.corePoints = this.currentCores();
    const at = (neuron: number): Vec3 =>
      neuron >= first
        ? (this.corePoints[neuron - first] ?? [0, 0, 0])
        : positionOf(layout.positions, neuron);
    const { from, to, length } = this.wiring;
    for (let index = 0; index < from.length; index += 1) {
      const a = at(from[index] ?? 0);
      const b = at(to[index] ?? 0);
      const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      length[index] = distance;
      this.bends[index] = this.bendRule(this.kinds[index] ?? "tree", distance);
    }
    this.scene.setThoughts(
      this.thoughts.map((thought) => ({
        from: at(thought.from),
        to: at(thought.to),
        color:
          palette.tints[tintIndex(tintOf(this.cores[thought.from - first]?.look ?? null))] ??
          palette.file,
      })),
    );
  }

  /** The cores, their sub-agents and the impulses as sprites for this frame. */
  private sprites(breath: number): Sprite[] {
    const palette = this.palette;
    const layout = this.layout;
    const graph = this.graph;
    if (palette === null || layout === null || graph === null) return [];
    const sprites: Sprite[] = [];
    const first = graph.neurons.length;
    for (const [order, core] of this.cores.entries()) {
      const point = this.corePoints[order];
      if (point === undefined) continue;
      const color = palette.tints[tintIndex(tintOf(core.look))] ?? palette.file;
      const pulse = breath * 0.5 * (1 + Math.sin(this.time * 1.6 + order));
      const glow = Math.max(
        this.pulses.activation[first + order] ?? 0,
        core.look === null ? 0.2 : 0.4 + 0.2 * pulse,
      );
      sprites.push({ position: point, size: 0.13, color, glow });
      const satellites = Math.min(MAX_SATELLITES, core.subAgents);
      for (let index = 0; index < satellites; index += 1) {
        const turn = this.time * 0.9 * breath + (index / satellites) * Math.PI * 2 + order;
        const tilt = 0.6 + order * 0.4;
        sprites.push({
          position: [
            point[0] + Math.cos(turn) * 0.085,
            point[1] + Math.sin(turn) * 0.085 * Math.sin(tilt),
            point[2] + Math.sin(turn) * 0.085 * Math.cos(tilt),
          ],
          size: 0.05,
          color,
          glow: 0.5,
        });
      }
    }
    for (const pulse of this.pulses.pulses) {
      const color = palette.tints[pulse.tint] ?? palette.file;
      for (let trail = 0; trail < 4; trail += 1) {
        const t = pulse.t - trail * 0.035;
        if (t < 0) break;
        const position = pulsePoint(
          layout.positions,
          this.wiring,
          this.bends,
          pulse.synapse,
          pulse.forward,
          t,
          this.corePoints,
          first,
        );
        sprites.push({
          position,
          size: (0.07 - trail * 0.013) * (0.6 + pulse.strength * 0.5),
          color,
          glow: pulse.strength * (1 - trail * 0.24),
        });
      }
    }
    return sprites;
  }

  private draw(breath: number): void {
    if (this.graph === null) return;
    // Matches glow softly; a still brain shows the files the agents hold as a steady light.
    const activation = this.pulses.activation;
    for (const index of this.matches) activation[index] = Math.max(activation[index] ?? 0, 0.45);
    if (breath === 0) {
      for (const core of this.cores) {
        for (const neuron of core.held) {
          activation[neuron] = Math.max(activation[neuron] ?? 0, 0.7);
          this.pulses.tints[neuron] = tintIndex(tintOf(core.look));
        }
      }
    }
    this.scene.render(
      this.camera,
      this.pulses,
      this.dim,
      this.dim !== null,
      this.sprites(breath),
      this.time,
      breath,
    );
    if (this.hovered !== null) this.events.onHoverMove(this.hitPoint(this.hovered));
  }

  private hitPoint(hit: Hit): { x: number; y: number } | null {
    const layout = this.layout;
    if (layout === null) return null;
    const point =
      hit.kind === "core" ? this.corePoints[hit.index] : positionOf(layout.positions, hit.index);
    if (point === undefined) return null;
    const { width, height } = this.scene.size();
    const projected = project(this.scene.mvp, point, width, height);
    return projected === null ? null : { x: projected.x, y: projected.y };
  }

  /** The neuron or core nearest the pointer within reach, the nearer one first on a tie. */
  private pick(x: number, y: number): Hit | null {
    const graph = this.graph;
    const layout = this.layout;
    if (graph === null || layout === null) return null;
    const { width, height } = this.scene.size();
    const score = (point: Vec3, reach: number): number | null => {
      const projected = project(this.scene.mvp, point, width, height);
      if (projected === null) return null;
      const distance = Math.hypot(projected.x - x, projected.y - y);
      return distance > reach ? null : distance + projected.w * 2;
    };
    let best: Hit | null = null;
    let bestScore = Infinity;
    for (const [order, core] of this.cores.entries()) {
      const point = this.corePoints[order];
      const value = point === undefined ? null : score(point, 16);
      if (value !== null && value < bestScore) {
        best = { kind: "core", sessionId: core.id, index: order };
        bestScore = value;
      }
    }
    for (let index = 0; index < graph.neurons.length; index += 1) {
      if (this.dim !== null && (this.dim[index] ?? 0) > 0.5) continue;
      const value = score(positionOf(layout.positions, index), 10);
      if (value !== null && value < bestScore) {
        best = { kind: "neuron", index };
        bestScore = value;
      }
    }
    return best;
  }

  private setHovered(hit: Hit | null): void {
    const same =
      hit === this.hovered ||
      (hit !== null &&
        this.hovered !== null &&
        hit.kind === this.hovered.kind &&
        hit.index === this.hovered.index);
    if (same) return;
    this.hovered = hit;
    const graph = this.graph;
    const focus: number[] = [];
    if (hit?.kind === "neuron" && graph !== null) {
      for (const synapse of this.wiring.byNeuron[hit.index] ?? []) {
        if (synapse < this.graphSynapses) focus.push(synapse);
      }
    }
    this.scene.setFocus(focus);
    this.canvas.classList.toggle("pointing", hit !== null && this.clickable(hit));
    this.events.onHover(hit);
    this.events.onHoverMove(hit === null ? null : this.hitPoint(hit));
    this.requestDraw();
  }

  private clickable(hit: Hit): boolean {
    if (hit.kind === "core") return true;
    const kind = this.graph?.neurons[hit.index]?.kind;
    return kind === "file" || kind === "note";
  }

  private local(event: PointerEvent | WheelEvent): { x: number; y: number } {
    const box = this.canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  private pointerDown(event: PointerEvent): void {
    // A second finger or button while dragging changes nothing.
    if (this.drag !== null || event.button !== 0) return;
    const { x, y } = this.local(event);
    this.drag = {
      id: event.pointerId,
      x,
      y,
      startX: x,
      startY: y,
      at: performance.now(),
      velocity: 0,
    };
    this.canvas.setPointerCapture(event.pointerId);
  }

  private pointerMove(event: PointerEvent): void {
    const { x, y } = this.local(event);
    this.pointer = { x, y };
    const drag = this.drag;
    if (drag !== null && drag.id === event.pointerId) {
      const dx = x - drag.x;
      const dy = y - drag.y;
      const now = performance.now();
      const seconds = Math.max(0.001, (now - drag.at) / 1000);
      const turn = dx * 0.008;
      drag.velocity = drag.velocity * 0.6 + (turn / seconds) * 0.4;
      drag.x = x;
      drag.y = y;
      drag.at = now;
      if (Math.hypot(x - drag.startX, y - drag.startY) > CLICK_SLOP) {
        this.canvas.classList.add("dragging");
        this.setHovered(null);
      }
      this.camera = {
        ...this.camera,
        yaw: this.camera.yaw + turn,
        pitch: Math.min(PITCH_LIMIT, Math.max(-PITCH_LIMIT, this.camera.pitch + dy * 0.006)),
      };
      this.requestDraw();
      return;
    }
    this.setHovered(this.pick(x, y));
  }

  private pointerUp(event: PointerEvent): void {
    const drag = this.drag;
    if (drag === null || drag.id !== event.pointerId) return;
    this.drag = null;
    this.canvas.classList.remove("dragging");
    if (this.canvas.hasPointerCapture(event.pointerId))
      this.canvas.releasePointerCapture(event.pointerId);
    const { x, y } = this.local(event);
    if (Math.hypot(x - drag.startX, y - drag.startY) <= CLICK_SLOP) {
      const hit = this.pick(x, y);
      if (hit !== null && this.clickable(hit)) this.events.onClick(hit);
      return;
    }
    // A flick keeps turning and slows to the idle turn; a drag that stopped before release does not.
    const resting = performance.now() - drag.at > 120;
    if (this.moving) this.spin = resting ? IDLE_SPIN : Math.max(-3, Math.min(3, drag.velocity));
    this.setHovered(this.pick(x, y));
  }

  private wheel(event: WheelEvent): void {
    const next = Math.min(
      ZOOM.max,
      Math.max(ZOOM.min, this.camera.distance * Math.exp(event.deltaY * 0.0012)),
    );
    // At the limit the page scrolls on, so the brain never traps the wheel.
    if (Math.abs(next - this.camera.distance) < 1e-4) return;
    event.preventDefault();
    this.camera = { ...this.camera, distance: next };
    this.zoomed = true;
    if (this.pointer !== null) this.setHovered(this.pick(this.pointer.x, this.pointer.y));
    this.requestDraw();
  }

  /** The other ends of a neuron's synapses (for the hover card's count). */
  connections(index: number): number {
    const graph = this.graph;
    if (graph === null) return 0;
    const seen = new Set<number>();
    for (const synapse of this.wiring.byNeuron[index] ?? []) {
      const entry = graph.synapses[synapse];
      if (entry !== undefined) seen.add(otherEnd(entry, index));
    }
    return seen.size;
  }
}

/** Palette colors from the theme's tokens, read through a probe so `var()` and `color-mix` resolve. */
export function readPalette(
  host: HTMLElement,
  dark: boolean,
  parse: (text: string) => Rgb | null,
): BrainPalette {
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.appendChild(probe);
  const read = (value: string, fallback: Rgb): Rgb => {
    probe.style.color = "";
    probe.style.color = value;
    return parse(getComputedStyle(probe).color) ?? fallback;
  };
  const accent = read("var(--accent)", [0.35, 0.66, 1]);
  const shade = dark ? "strong" : "text";
  const palette: BrainPalette = {
    dark,
    file: read("var(--accent)", accent),
    note: read("var(--link-0)", [0.69, 0.51, 0.94]),
    dir: read("var(--muted)", [0.52, 0.57, 0.64]),
    root: read("var(--text)", [0.84, 0.87, 0.9]),
    dust: read(
      dark
        ? "color-mix(in srgb, var(--accent) 45%, var(--muted))"
        : // Lighter in ink, halfway to the page: a faint hatching, not grey specks.
          "color-mix(in srgb, color-mix(in srgb, var(--accent) 40%, var(--muted)) 55%, var(--bg))",
      accent,
    ),
    tree: read("var(--muted)", [0.52, 0.57, 0.64]),
    link: read("var(--link-0)", [0.69, 0.51, 0.94]),
    together: read("var(--link-1)", [0.18, 0.72, 0.67]),
    tints: [
      read(dark ? "color-mix(in srgb, var(--accent) 55%, var(--text))" : "var(--accent)", accent),
      // The states' edge colors; in a light theme their text colors, which keep 4.5 : 1 on a
      // light ground, so a cream "done" still shows on white.
      read(`var(--look-working-${shade}, var(--ok))`, [0.34, 0.67, 0.35]),
      read(`var(--look-done-${shade}, var(--attention-strong))`, [0.95, 0.89, 0.78]),
      read(`var(--look-asks-${shade}, var(--attention-strong))`, [0.95, 0.89, 0.78]),
      read(`var(--look-idle-${shade}, var(--ok))`, [0.34, 0.67, 0.35]),
      read(`var(--look-failed-${shade}, var(--error))`, [0.96, 0.44, 0.4]),
    ],
  };
  probe.remove();
  return palette;
}
