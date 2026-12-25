// The second brain's loop and input on one canvas (ADR 0040): the camera (a left drag turns, a
// right drag or two fingers shift, the wheel or a pinch zooms, a double click on empty space or
// Home or 0 go back to the first view, a spin that coasts after a drag), picking the neuron under
// the pointer, the agents' cores with their thoughts and sub-agents, the search's flight to a
// match, the neuron whose card is open, the afterglow of the files changed today, the swarm that
// makes room round a working agent, the motion inside a shape (planets on their orbits, a turning
// galaxy; brainOrbits.ts), and the frames: 60 per second while something moves, 30
// while it only breathes, none at all while it must stand still (then one calm frame on each
// change). The rules live in the pure modules; this class wires them to the DOM.

import { otherEnd, synapsesByNeuron, type BrainGraph, type Synapse } from "./brain";
import { MAX_HELD, type Core } from "./brainActivity";
import {
  aimAt,
  FLY_SECONDS,
  flyCamera,
  homeCamera,
  panCamera,
  wheelDistance,
  wheelIntent,
  type WheelIntent,
} from "./brainCamera";
import { standardSurface } from "./brainDesigns";
import { labelAnchor, labelFolders, type FolderLabel } from "./brainLabels";
import {
  dodgeSwarm,
  moveInto,
  rideOn,
  spinDust,
  SWARM_CLEARING,
  type DiscSpin,
  type ShapeMotion,
} from "./brainOrbits";
import type { DrawingKit, Framing } from "./brainKit";
import { hashText, positionOf, seededRandom, type BrainLayout, type Vec3 } from "./brainLayout";
import type { BrainBody } from "./brainMesh";
import {
  coast,
  createPulseState,
  dropPulsesFrom,
  fire,
  frameInterval,
  idleSpin,
  send,
  step,
  tintIndex,
  turnsItself,
  type BrainSpin,
  type PulseState,
  type Tint,
  type Wiring,
} from "./brainPulse";
import {
  project,
  pulsePoint,
  viewMatrix,
  type BrainPalette,
  type BrainStage,
  type Camera,
  type Rgb,
  type ShapeLook,
  type Sprite,
} from "./brainStage";
import { todayGlow } from "./brainToday";
import { brainViewKey } from "./shortcuts";
import type { LookState } from "./stateLook";
import { DEFAULT_SHAPE, type BrainShape } from "./brainShape";
import { advanceMorph, blendBend, blendDust, blendPositions, type BendRule } from "./brainGlide";

/** Session cores shown at most; more sessions in one folder share the brain's middle poorly. */
export const MAX_CORES = 8;
/** Sub-agents drawn around one core at most. */
const MAX_SATELLITES = 8;
/** Seconds between two thoughts of a working agent toward one of its files. */
const THOUGHT_SECONDS = 1.1;
/** How far the pointer may move between press and release and still count as a click. */
const CLICK_SLOP = 5;
/** How far out the person may zoom, and where the camera stands before it knows the shape. */
const ZOOM = { max: 4.6, start: 2.45 } as const;
const PITCH_LIMIT = 1.15;
/** When the old body has faded out of a glide, and when the new one starts to fade in. */
const BODY_OUT = 0.4;
const BODY_IN = 0.55;
/** How far behind the shape's middle a folder's name still shows, in brain units. */
const LABEL_BEHIND = 0.12;
/** Flat shapes seen from above: what lies behind their middle is not hidden either. */
const OPEN: ReadonlySet<BrainShape> = new Set(["city", "galaxy", "solar"]);
/** How much more a pinch's wheel step counts than a mouse wheel's. */
const PINCH_GAIN = 4;
/** How far the swarm's dust drifts while the brain breathes, in brain units. */
const SWARM_DRIFT = 0.012;
/** Steady glows that sit under the impulses: a search match, the match flown to, an open card. */
const MATCH_GLOW = 0.45;
const CURRENT_GLOW = 0.85;
const SELECTED_GLOW = 0.8;
/** How quickly the motion inside a shape comes to rest or sets off again, per second. */
const MOTION_EASE = 4;
/** How quickly the sharp depth moves to what the person looks at now, per second. */
const FOCUS_EASE = 4;

export type Hit =
  { kind: "neuron"; index: number } | { kind: "core"; sessionId: number; index: number };

/** Where a name belongs on the canvas, in CSS pixels; `front`: not behind the shape. */
export interface LabelPoint {
  x: number;
  y: number;
  front: boolean;
}

/** How the person looks at the brain, handed from one controller to the next (`view`). */
export interface KeptView {
  camera: Camera;
  /** How far the camera was turned from the side the shape is first seen from. */
  side: number;
  turned: boolean;
  zoomed: boolean;
  shifted: boolean;
  /** Seconds the shape's own motion had run. */
  motionTime: number;
  /** What moved, so its neurons go on from where they are (`rideOn`). */
  moved: Moved | null;
}

/** The motion last drawn, with the graph and the shape it belongs to. */
interface Moved {
  graph: BrainGraph;
  shape: BrainShape;
  motion: ShapeMotion;
}

export interface ControllerOptions {
  mini: boolean;
  /** The view of the controller before this one, on the same canvas. */
  view?: KeptView | null;
}

export interface ControllerEvents {
  /** The pointer came over a neuron or core, or left it (`null`); `x`, `y` in CSS pixels. */
  onHover: (hit: Hit | null) => void;
  /** Where the hovered thing is drawn now, each frame while it moves; `null` when hidden. */
  onHoverMove: (point: { x: number; y: number } | null) => void;
  /** A click (not a drag) on a neuron or core, or beside them (`null`). */
  onClick: (hit: Hit | null) => void;
  /** Where the neuron or core of the open card is drawn now, each frame; `null` when hidden. */
  onSelectedMove: (point: { x: number; y: number } | null) => void;
  /**
   * Where the names of the top folders belong now, each frame (brainLabels.ts, in the order of
   * `labelFolders`); empty while the neurons glide. The minimap has none.
   */
  onLabels: (points: readonly LabelPoint[]) => void;
  /** The GPU dropped the context; the view shows its hint. */
  onLost: () => void;
}

function tintOf(look: LookState | null): Tint {
  return look ?? "idle";
}

export class BrainController {
  private readonly scene: BrainStage;
  /** The drawing the person chose: its layouts, its scene, its camera (brainKit.ts). */
  private readonly kit: DrawingKit;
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
  /** The shape the neurons have, or glide into. */
  private shape: BrainShape = DEFAULT_SHAPE;
  /** The layout of `shape`; `layout` is a blend of two while the neurons glide. */
  private target: BrainLayout | null = null;
  /** The layout as it was handed in; `target` differs where the swarm makes room for an agent. */
  private given: BrainLayout | null = null;
  /**
   * The target's positions moved to `motionTime` (brainOrbits.ts): what is drawn while no glide
   * runs, and where a glide heads. Only a new size allocates a new buffer.
   */
  private goal = new Float32Array(0);
  /** Seconds the shape's own motion has run; it stands still with the brain, so it never jumps. */
  private motionTime = 0;
  /** 0 to 1: how fast that time runs now; it eases to 0 while the brain holds still for the person. */
  private motionPace = 0;
  private morph: {
    t: number;
    from: Float32Array;
    fromDust: Float32Array;
    fromCores: readonly Vec3[];
    fromBend: BendRule;
    fromBody: BrainBody | null;
    fromScales: Float32Array | undefined;
  } | null = null;
  private bendRule: BendRule;
  /** What the agents' thoughts connect, kept for when the cores move. */
  private thoughts: { from: number; to: number }[] = [];
  /** The kind of each wired synapse (the graph's, then the thoughts'), for its arc. */
  private kinds: (Synapse["kind"] | "thought")[] = [];
  /** Synapses of the graph; the agents' thoughts follow from this index on. */
  private graphSynapses = 0;
  private pulses: PulseState;
  private readonly random = seededRandom(hashText(String(Date.now())));
  private camera: Camera = { yaw: 0, pitch: 0, distance: ZOOM.start };
  /** The view to take up with the first graph instead of the shape's first one. */
  private kept: KeptView | null;
  /** The last wheel event's intent, so one touchpad gesture keeps shifting or zooming. */
  private lastWheel: { intent: WheelIntent; at: number } | null = null;
  /** The camera's turn now, in radians per second. */
  private spin = 0;
  /** Whether the brain turns on its own, and how fast. */
  private turning: BrainSpin = { on: true, pace: 1 };
  /** The person turned the brain (or the search did): their side of it is kept. */
  private turned = false;
  /** The person zoomed: a resize keeps their distance. */
  private zoomed = false;
  /** The person shifted the brain: a resize keeps the shift, going back to the first view ends it. */
  private shifted = false;
  /**
   * Where the camera looks and the distance that fits the whole shape into the view as it is now.
   * Zooming out may go this far even past `ZOOM.max`, so the first wheel step in a narrow pane
   * never jumps closer.
   */
  private framing: Framing = { middle: 0, distance: ZOOM.start };
  /** How the camera frames the shape in a view of an aspect; measured when its layout comes in. */
  private frameOf: ((aspect: number) => Framing) | null = null;
  /** The depth that stays sharp (`depthOfField`), eased toward what is looked at; 0 until drawn. */
  private focusDepth = 0;
  /** The top folders whose names show. */
  private folders: FolderLabel[] = [];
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
  /** The match the search flew to; it glows brighter than the others. */
  private current: number | null = null;
  /** The neuron or core whose card is open. */
  private selected: Hit | null = null;
  /** The camera on its way to a match. */
  private flight: { from: Camera; to: Camera; t: number } | null = null;
  /** Neurons whose file changed today: they glow softly after (brainToday.ts). */
  private recent: readonly number[] = [];
  /** Glows under the impulses, per neuron, with their tints; rebuilt each frame (`baseGlow`). */
  private base = { glow: new Float32Array(0), tints: new Uint8Array(0) };
  private hovered: Hit | null = null;
  private pointer: { x: number; y: number } | null = null;
  private drag: {
    id: number;
    /** A left drag turns, a right drag shifts the brain. */
    mode: "turn" | "pan";
    x: number;
    y: number;
    startX: number;
    startY: number;
    at: number;
    velocity: number;
  } | null = null;
  private redraw = false;
  /** A right drag shifted the brain just now; the menu that may follow its release stays away. */
  private panned = false;
  private readonly cleanups: (() => void)[] = [];

  static create(
    canvas: HTMLCanvasElement,
    events: ControllerEvents,
    kit: DrawingKit,
    options: ControllerOptions = { mini: false },
  ): BrainController | null {
    const scene = kit.createStage(canvas);
    return scene === null ? null : new BrainController(canvas, scene, events, kit, options);
  }

  private constructor(
    canvas: HTMLCanvasElement,
    scene: BrainStage,
    events: ControllerEvents,
    kit: DrawingKit,
    { mini, view }: ControllerOptions,
  ) {
    this.canvas = canvas;
    this.scene = scene;
    this.events = events;
    this.kit = kit;
    this.bendRule = kit.bendFor(DEFAULT_SHAPE);
    this.mini = mini;
    this.kept = view ?? null;
    this.pulses = createPulseState(0, this.random);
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
      canvas.classList.remove("dragging", "panning");
    });
    on("dblclick", (event) => {
      // On empty space only: a double click on a neuron is two clicks that open its card.
      const { x, y } = this.local(event);
      if (this.pick(x, y) === null) this.resetView();
    });
    on("keydown", (event) => {
      if (brainViewKey(event) !== "reset") return;
      event.preventDefault();
      this.resetView();
    });
    // The window keeps the WebView's own menu away already (App.tsx); here only a right drag
    // that shifted the brain must never end in a menu, whatever the window does.
    on("contextmenu", (event) => {
      if (this.drag?.mode === "pan" || this.panned) event.preventDefault();
      this.panned = false;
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
    if (height <= 0) return;
    if (this.frameOf === null) return;
    this.framing = this.frameOf(width / height);
    if (this.zoomed) return;
    const { distance, middle } = this.framing;
    // A view the person shifted keeps its shift.
    const pan = { pan: [0, middle, 0] as const };
    if (this.flight !== null) {
      this.flight.to = { ...this.flight.to, distance, ...(this.shifted ? {} : pan) };
    } else {
      this.camera = { ...this.camera, distance, ...(this.shifted ? {} : pan) };
    }
  }

  /** Measures the target and fits it; then the first view of the shape. */
  private measure(): Camera {
    const { width, height } = this.scene.size();
    if (this.target !== null) {
      this.frameOf = this.kit.camera.frame(
        {
          shape: this.shape,
          layout: this.target,
          cores: this.coresOf(MAX_CORES),
          dust: this.targetDust(),
        },
        this.mini,
      );
    }
    this.refit(width, height);
    return this.home();
  }

  private home(): Camera {
    return homeCamera(this.camera, {
      yaw: this.kit.camera.homeYaw(this.shape),
      ...this.framing,
      pitch: this.kit.camera.homePitch(this.shape),
    });
  }

  private lowestPitch(): number {
    return this.kit.camera.lowestPitch(this.shape, PITCH_LIMIT);
  }

  /** The view as it is now (a flight's end), for the next controller; `null` before a graph. */
  view(): KeptView | null {
    if (this.graph === null) return this.kept;
    const camera = this.flight?.to ?? this.camera;
    return {
      camera: { ...camera },
      side: camera.yaw - this.kit.camera.homeYaw(this.shape),
      turned: this.turned,
      zoomed: this.zoomed,
      shifted: this.shifted,
      motionTime: this.motionTime,
      moved: this.moved(),
    };
  }

  private moved(): Moved | null {
    const motion = this.target?.motion;
    if (this.graph === null || motion === undefined) return null;
    return { graph: this.graph, shape: this.shape, motion };
  }

  /**
   * The view of the controller before this one, over the first view `home`: what the person set
   * stays, within what this drawing allows; the rest is this drawing's own.
   */
  private takeUp(kept: KeptView, home: Camera): Camera {
    this.turned = kept.turned;
    this.zoomed = kept.zoomed;
    this.shifted = kept.shifted;
    const pan = kept.shifted ? kept.camera.pan : home.pan;
    return {
      yaw: kept.turned ? kept.camera.yaw : home.yaw + kept.side,
      pitch: kept.turned ? Math.max(this.lowestPitch(), kept.camera.pitch) : home.pitch,
      distance: kept.zoomed
        ? Math.max(this.kit.camera.closest, kept.camera.distance)
        : home.distance,
      ...(pan === undefined ? {} : { pan }),
    };
  }

  /** Whether the top folders' names show. */
  private named(): boolean {
    return this.kit.names && !this.mini;
  }

  /** What the scene draws besides the neurons: the shape's dust and the arcs of its synapses. */
  private look(dust?: Float32Array, bend?: BendRule): ShapeLook {
    return {
      dust: dust ?? this.targetDust(),
      bend: bend ?? this.kit.bendFor(this.shape),
      scales: this.currentScales(),
    };
  }

  /** How big the neurons are drawn now, mid glide between the two shapes' own sizes. */
  private currentScales(): Float32Array | undefined {
    const morph = this.morph;
    const own = this.target?.scales;
    const count = this.graph?.neurons.length ?? 0;
    if (morph === null || (own === undefined && morph.fromScales === undefined)) return own;
    const t = Math.min(1, Math.max(0, morph.t));
    return Float32Array.from({ length: count }, (_, index) => {
      const before = morph.fromScales?.[index] ?? 1;
      return before + ((own?.[index] ?? 1) - before) * t;
    });
  }

  /** The target's places for `count` cores; a low city brings them down with its roofs. */
  private coresOf(count: number): Vec3[] {
    const drop = this.target?.coreDrop ?? 0;
    return this.kit.shapeCores(this.shape, count).map(([x, y, z]): Vec3 => [x, y - drop, z]);
  }

  /** The dust of the shape the neurons have or glide into: the project's own where it has one. */
  private targetDust(): Float32Array {
    return this.target?.dust ?? this.kit.shapeDust(this.shape);
  }

  /**
   * The layout to draw for `layout` as handed in: in the swarm, the flock makes room round every
   * agent at work (brainFormsLiving.ts `dodgeSwarm`); every other shape takes it as it is.
   */
  private shaped(layout: BrainLayout, shape: BrainShape): BrainLayout {
    const avoid = shape === "swarm" ? this.workingCores(shape) : [];
    if (avoid.length === 0) return layout;
    return { ...layout, positions: dodgeSwarm(layout.positions, avoid) };
  }

  /** `layout` of a graph read again: its neurons go on from where they are (`rideOn`). */
  private ridingOn(layout: BrainLayout, graph: BrainGraph, shape: BrainShape): BrainLayout {
    const last = this.graph === null ? (this.kept?.moved ?? null) : this.moved();
    if (last === null || layout.motion === undefined) return layout;
    if (shape !== last.shape || !last.motion.rides.includes(1)) return layout;
    const places = new Map(last.graph.neurons.map((neuron, index) => [neuron.path, index]));
    const before = (index: number) => places.get(graph.neurons[index]?.path ?? "") ?? -1;
    return { ...layout, motion: rideOn(layout.motion, last.motion, before, this.motionTime) };
  }

  /** Where the cores of the agents at work float in `shape`. */
  private workingCores(shape: BrainShape): Vec3[] {
    const places = this.kit.shapeCores(shape, this.cores.length);
    return this.cores.flatMap((core, index) => {
      const place = places[index];
      return core.look === "working" && place !== undefined ? [place] : [];
    });
  }

  /**
   * The swarm's dust drifts and makes room as its neurons do; a turning disc (a galaxy, the sun)
   * turns its dust in the shader, except during a glide, which blends dust already turned.
   */
  private moveDust(): void {
    const swarm = this.shape === "swarm";
    this.scene.setDustMotion({
      drift: swarm ? SWARM_DRIFT : 0,
      avoid: swarm ? this.workingCores("swarm") : [],
      radius: SWARM_CLEARING,
      spin: this.morph === null ? this.disc() : null,
    });
    this.scene.setSpinTime(this.motionTime);
  }

  /** The disc the target's dust turns with, if its shape has one. */
  private disc(): DiscSpin | null {
    return this.target?.motion?.disc ?? null;
  }

  /** The target's positions at the motion's time, into `goal`. */
  private placeGoal(): void {
    const target = this.target;
    if (target === null) return;
    if (this.goal.length !== target.positions.length) {
      this.goal = new Float32Array(target.positions.length);
    }
    if (target.motion === undefined) this.goal.set(target.positions);
    else moveInto(target.motion, target.positions, this.motionTime, this.goal);
  }

  /** The layout drawn while no glide runs: the target at the motion's time, in `goal`. */
  private resting(target: BrainLayout): BrainLayout {
    this.placeGoal();
    return { positions: this.goal, regions: target.regions };
  }

  /** A new graph with its layout (or the same graph in new colors). */
  setGraph(
    graph: BrainGraph,
    layout: BrainLayout,
    palette: BrainPalette,
    shape: BrainShape = DEFAULT_SHAPE,
  ): void {
    const same = this.graph === graph;
    const first = this.graph === null;
    const reshaped = !first && this.shape !== shape;
    // The motion's time stays: a new file or another drawing keeps the planets where they are.
    if (first && this.kept !== null) this.motionTime = this.kept.motionTime;
    const drawn = this.ridingOn(this.shaped(layout, shape), graph, shape);
    const fresh = first || (reshaped && this.kit.camera.turnsToShape);
    this.graph = graph;
    if (!same && this.named()) this.folders = labelFolders(graph.neurons);
    this.shape = shape;
    this.given = layout;
    this.target = drawn;
    this.morph = null;
    const kept = first ? this.kept : null;
    this.kept = null;
    this.layout = this.resting(drawn);
    this.moveDust();
    this.bendRule = this.kit.bendFor(shape);
    this.palette = palette;
    const home = this.measure();
    if (kept !== null) this.camera = this.takeUp(kept, home);
    else if (fresh && !this.zoomed) this.camera = home;
    else if (reshaped && turnsItself(shape)) this.camera = { ...this.camera, yaw: home.yaw };
    this.scene.setBody(drawn.body ?? null, 1);
    this.scene.setGraph(graph, this.layout.positions, palette, this.look());
    if (!same) {
      this.pulses = createPulseState(graph.neurons.length + MAX_CORES, this.random);
      this.dim = null;
      this.matches = [];
      this.current = null;
      this.selected = null;
      this.flight = null;
      this.recent = [];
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
    if (shape === this.shape && layout === this.given) return;
    this.given = layout;
    this.glideTo(shape, this.shaped(layout, shape));
  }

  /** The neurons glide into `layout` of `shape`, or jump there while the brain stands still. */
  private glideTo(shape: BrainShape, layout: BrainLayout): void {
    const palette = this.palette;
    const graph = this.graph;
    const from = this.layout;
    if (graph === null || palette === null || from === null) return;
    // The neurons start where they are drawn now, also when a glide is still under way.
    const fromPositions = Float32Array.from(from.positions);
    // The dust as drawn now: turned by its disc where it turns, so the glide starts without a jump.
    const fromDust =
      this.morph === null
        ? spinDust(this.targetDust(), this.disc(), this.motionTime)
        : this.currentDust();
    const fromCores = this.corePoints.slice();
    const fromBend = this.bendRule;
    const fromScales = this.currentScales();
    const reshaped = shape !== this.shape;
    const { homeYaw, turnsToShape } = this.kit.camera;
    const turn = homeYaw(shape) - homeYaw(this.shape);
    const fromBody = this.morph === null || this.morph.t > BODY_IN ? this.target?.body : undefined;
    this.shape = shape;
    this.target = layout;
    const seen = this.camera;
    const home = this.measure();
    if (reshaped) this.setHovered(null);
    if (reshaped && turnsToShape) {
      // Measuring fits the camera at once; the flight to that fit starts from what was seen.
      this.camera = seen;
      this.reframe(home, turn);
    } else if (reshaped && turnsItself(shape)) {
      this.headFor({ ...(this.flight?.to ?? this.camera), yaw: home.yaw });
    }
    if (!this.moving || from.positions.length !== layout.positions.length) {
      this.morph = null;
      this.layout = this.resting(layout);
      this.moveDust();
      this.bendRule = this.kit.bendFor(shape);
      this.scene.setBody(layout.body ?? null, 1);
      this.scene.setGraph(graph, this.layout.positions, palette, this.look());
      this.rewire();
      this.requestDraw();
      return;
    }
    this.placeGoal();
    this.layout = { positions: new Float32Array(fromPositions), regions: layout.regions };
    this.morph = {
      t: 0,
      from: fromPositions,
      fromDust,
      fromCores,
      fromBend,
      fromBody: fromBody ?? null,
      fromScales,
    };
    this.moveDust();
    this.requestDraw();
  }

  /**
   * The view of another shape: its own first view, unless the person chose theirs. `turn` is how
   * far its first side lies from the last shape's, so a flat shape never shows up edge on. A shape
   * that turns itself always shows its first side: the camera went on turning round the last one
   * and would now stay where that left it.
   */
  private reframe(home: Camera, turn: number): void {
    const lowest = this.lowestPitch();
    const itself = turnsItself(this.shape);
    const { yaw, pitch } = this.camera;
    const to = this.zoomed
      ? { ...this.camera, yaw: itself ? home.yaw : yaw, pitch: Math.max(lowest, pitch) }
      : { ...home, yaw: itself ? home.yaw : yaw + turn };
    this.turned = this.turned && this.zoomed;
    this.headFor(to);
  }

  /** The camera flies to `to`, or jumps there while the brain stands still. */
  private headFor(to: Camera): void {
    if (this.moving) {
      this.flight = { from: { ...this.camera }, to, t: 0 };
    } else {
      this.flight = null;
      this.camera = to;
    }
  }

  /** The body during a glide: the old one fades out, then the new one fades in. */
  private fadeBody(): void {
    const morph = this.morph;
    const own = this.target?.body ?? null;
    if (morph === null || morph.fromBody === own) {
      this.scene.setBody(own, 1);
    } else if (morph.t < BODY_OUT) {
      this.scene.setBody(morph.fromBody, 1 - morph.t / BODY_OUT);
    } else if (morph.t < BODY_IN) {
      this.scene.setBody(null, 0);
    } else {
      this.scene.setBody(own, (morph.t - BODY_IN) / (1 - BODY_IN));
    }
  }

  /** The dust as drawn now, mid glide. */
  private currentDust(): Float32Array {
    const morph = this.morph;
    if (morph === null) return this.targetDust();
    const to = spinDust(this.targetDust(), this.disc(), this.motionTime);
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
      this.layout = this.resting(target);
      this.moveDust();
      this.bendRule = this.kit.bendFor(this.shape);
      this.fadeBody();
      this.scene.setGraph(graph, this.layout.positions, palette, this.look());
    } else {
      blendPositions(morph.from, this.goal, morph.t, layout.positions);
      this.bendRule = blendBend(morph.fromBend, this.kit.bendFor(this.shape), morph.t);
      this.fadeBody();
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
    const before = this.shape === "swarm" ? this.workingCores("swarm") : [];
    this.cores = cores.slice(0, MAX_CORES);
    // The swarm makes room where an agent starts to work and closes again where it stops.
    const given = this.given;
    if (this.shape === "swarm" && given !== null) {
      const after = this.workingCores("swarm");
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        this.glideTo("swarm", this.shaped(given, "swarm"));
      }
    }
    this.moveDust();
    this.rewire();
    this.requestDraw();
  }

  /**
   * Back to the first view: the same side, the distance that fits the shape, the middle unshifted;
   * a short flight while the brain may move, else at once.
   */
  resetView(): void {
    if (this.mini) return;
    const to = this.home();
    this.turned = false;
    this.zoomed = false;
    this.shifted = false;
    this.spin = this.moving ? this.restSpin() : 0;
    if (!this.moving) {
      this.flight = null;
      this.camera = to;
    } else {
      this.flight = { from: { ...this.camera }, to, t: 0 };
    }
    if (this.hovered !== null) this.setHovered(null);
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
      this.current = null;
    } else {
      const dim = new Float32Array(graph.neurons.length).fill(1);
      for (const index of matches) dim[index] = 0;
      this.dim = dim;
      this.matches = matches;
    }
    this.requestDraw();
  }

  /**
   * The match the search shows now: the camera flies there (or jumps while the brain stands
   * still), the neuron lights up and stays brighter than the other matches; `null` for none.
   */
  focusMatch(index: number | null): void {
    if (index === this.current) return;
    this.current = index;
    if (index !== null) this.flyTo(index);
    this.requestDraw();
  }

  /** The neuron or core whose card is open, or `null`; its place goes to `onSelectedMove`. */
  select(hit: Hit | null): void {
    const same =
      hit === this.selected ||
      (hit !== null &&
        this.selected !== null &&
        hit.kind === this.selected.kind &&
        hit.index === this.selected.index);
    if (same) return;
    this.selected = hit;
    this.refocus();
    this.events.onSelectedMove(hit === null ? null : this.hitPoint(hit));
    this.requestDraw();
  }

  /** The neurons whose file changed today (brainToday.ts `todayNeurons`). */
  setRecent(neurons: readonly number[]): void {
    this.recent = neurons;
    this.requestDraw();
  }

  /** Whether it turns on its own, and how fast; it eases there. Impulses run on either way. */
  setSpin(spin: BrainSpin): void {
    this.turning = spin;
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
      // Nor a flight: the camera is where it was headed.
      if (this.flight !== null) {
        this.camera = this.flight.to;
        this.flight = null;
      }
      // A glide never stays half way on a brain that stands still.
      if (this.morph !== null) {
        this.morph.t = 1;
        this.glide();
      }
      this.requestDraw();
    }
  }

  /** Ends the loop and frees what the scene holds; the canvas can then take another controller. */
  dispose(): void {
    if (this.hovered !== null) this.setHovered(null);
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

  /**
   * Turns the camera toward a neuron and a little closer: a flight while the brain may move, with
   * the neuron firing on arrival of the eye, else a jump (reduced motion, power saving).
   */
  private flyTo(index: number): void {
    // Where the neuron is headed (the end of a glide) and, as its motion stops for the match, stays.
    const positions = this.target !== null ? this.goal : this.layout?.positions;
    if (positions === undefined || index < 0 || index >= (this.graph?.neurons.length ?? 0)) return;
    const to = aimAt(positionOf(positions, index), this.camera, {
      pitch: PITCH_LIMIT,
      lowest: this.lowestPitch(),
      min: this.kit.camera.closest,
    });
    // The person's side and distance from now on: a resize keeps them.
    this.turned = true;
    this.zoomed = true;
    this.spin = 0;
    if (!this.moving) {
      this.flight = null;
      this.camera = to;
      if (this.hovered !== null) this.setHovered(null);
      return;
    }
    this.flight = { from: { ...this.camera }, to, t: 0 };
    fire(
      this.pulses,
      this.wiring,
      index,
      { strength: 1, hops: 2, tint: tintIndex("ambient") },
      this.random,
    );
  }

  /**
   * While a card is open or the search shows a match, the brain holds still for it: the idle turn
   * pauses, so the neuron stays where the person looks.
   */
  private steady(): boolean {
    return this.selected !== null || this.current !== null;
  }

  /** The turn the camera comes to rest at. */
  private restSpin(): number {
    return this.steady() ? 0 : idleSpin(this.shape, this.turning);
  }

  /** Moves time on; returns whether something moves faster than the idle breath. */
  private advance(dt: number): boolean {
    this.time += dt;
    const flying = this.flight !== null;
    const rest = this.restSpin();
    if (this.flight !== null) {
      this.flight.t += dt / FLY_SECONDS;
      this.camera = flyCamera(this.flight.from, this.flight.to, this.flight.t);
      if (this.flight.t >= 1) this.flight = null;
    } else if (this.drag === null) {
      this.spin = coast(this.spin, dt, rest);
      this.camera = { ...this.camera, yaw: this.camera.yaw + this.spin * dt };
    }
    this.think(dt);
    const moved = this.moveOn(dt);
    const gliding = this.morph !== null;
    if (this.morph !== null) {
      this.morph.t = advanceMorph(this.morph.t, dt);
      this.glide();
    } else if (moved) {
      // The goal is what is drawn: the neurons, their arcs, the impulses' paths and the focus.
      this.scene.moveNeurons(this.goal);
      this.refreshGeometry(false);
      const focus = this.hovered ?? this.selected;
      if (focus?.kind === "neuron") this.refocus();
    }
    const neurons = this.graph?.neurons.length ?? 0;
    const alive = step(this.pulses, this.wiring, dt, this.random, () =>
      neurons > 1 ? 1 + Math.floor(this.random() * (neurons - 1)) : null,
    );
    const refocusing = this.easeFocus(dt);
    return (
      alive ||
      gliding ||
      flying ||
      refocusing ||
      this.drag !== null ||
      Math.abs(this.spin - rest) > 0.01
    );
  }

  /** The sharp depth moves toward what the person looks at; returns whether it is still under way. */
  private easeFocus(dt: number): boolean {
    if (!this.kit.camera.depthOfField) return false;
    const focus = this.focusTarget();
    this.focusDepth =
      this.focusDepth === 0
        ? focus
        : this.focusDepth + (focus - this.focusDepth) * (1 - Math.exp(-dt * FOCUS_EASE));
    return Math.abs(focus - this.focusDepth) > 0.01;
  }

  /**
   * How far from the eye the match flown to or the card's neuron lies, so it is drawn sharp; the
   * brain's middle otherwise.
   */
  private focusTarget(): number {
    const subject = this.current ?? (this.selected?.kind === "neuron" ? this.selected.index : null);
    const layout = this.layout;
    if (subject === null || layout === null) return this.camera.distance;
    const [x, y, z] = positionOf(layout.positions, subject);
    const view = viewMatrix(this.camera);
    const depth = -(
      (view[2] ?? 0) * x +
      (view[6] ?? 0) * y +
      (view[10] ?? 0) * z +
      (view[14] ?? 0)
    );
    return Math.max(0.2, depth);
  }

  /** The camera for the scene, with the sharp depth where the drawing has one. */
  private eye(breath: number): Camera {
    if (!this.kit.camera.depthOfField) return this.camera;
    // Standing still, the sharp depth is where it should be at once.
    if (breath === 0 || this.focusDepth === 0) this.focusDepth = this.focusTarget();
    return { ...this.camera, focus: this.focusDepth };
  }

  /**
   * The shape's own motion runs on (brainOrbits.ts), at the breath's pace; it eases to rest while a
   * card is open, the search shows a match or the pointer rests on a neuron or core, so what the
   * person looks at holds still, and eases on again after, from where it stopped; the same when the
   * person switches the turning off and on. Returns whether the neurons moved. Slow on purpose: it
   * never asks for more than the breath's frames.
   */
  private moveOn(dt: number): boolean {
    if (this.target?.motion === undefined) return false;
    const want = !this.turning.on || this.steady() || this.hovered !== null ? 0 : 1;
    this.motionPace += (want - this.motionPace) * (1 - Math.exp(-dt * MOTION_EASE));
    if (want === 0 && this.motionPace < 0.01) this.motionPace = 0;
    if (this.motionPace === 0) return false;
    this.motionTime += dt * this.motionPace * this.turning.pace;
    this.scene.setSpinTime(this.motionTime);
    this.placeGoal();
    return true;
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
    const cores = this.coresOf(this.cores.length);
    const morph = this.morph;
    if (morph === null) return cores;
    const eased = this.kit.coresAt(Math.min(1, Math.max(0, morph.t)));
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
   * The parts of the wiring that follow the neurons' places: the cores (unless `cores` is false,
   * as while only the shape's motion moves the neurons), the length and the arc of each synapse
   * (the impulses run along them) and the thoughts. Runs on every step of a glide or a motion.
   */
  private refreshGeometry(cores = true): void {
    const graph = this.graph;
    const layout = this.layout;
    const palette = this.palette;
    if (graph === null || layout === null || palette === null) return;
    const first = graph.neurons.length;
    if (cores) this.corePoints = this.currentCores();
    const at = (neuron: number): Vec3 =>
      neuron >= first
        ? (this.corePoints[neuron - first] ?? [0, 0, 0])
        : positionOf(layout.positions, neuron);
    const positions = layout.positions;
    const corePoints = this.corePoints;
    // Number by number: this runs every frame of a motion and should allocate nothing.
    const coordinate = (neuron: number, axis: 0 | 1 | 2): number =>
      neuron >= first
        ? (corePoints[neuron - first]?.[axis] ?? 0)
        : (positions[neuron * 3 + axis] ?? 0);
    const { from, to, length } = this.wiring;
    for (let index = 0; index < from.length; index += 1) {
      const a = from[index] ?? 0;
      const b = to[index] ?? 0;
      const distance = Math.hypot(
        coordinate(a, 0) - coordinate(b, 0),
        coordinate(a, 1) - coordinate(b, 1),
        coordinate(a, 2) - coordinate(b, 2),
      );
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
    const { sizes } = this.kit;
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
      sprites.push({ position: point, size: sizes.core, color, glow, kind: "core" });
      const satellites = Math.min(MAX_SATELLITES, core.subAgents);
      for (let index = 0; index < satellites; index += 1) {
        const turn = this.time * 0.9 * breath + (index / satellites) * Math.PI * 2 + order;
        const tilt = 0.6 + order * 0.4;
        sprites.push({
          position: [
            point[0] + Math.cos(turn) * sizes.orbit,
            point[1] + Math.sin(turn) * sizes.orbit * Math.sin(tilt),
            point[2] + Math.sin(turn) * sizes.orbit * Math.cos(tilt),
          ],
          size: sizes.satellite,
          color,
          glow: 0.5,
          kind: "satellite",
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
          size: (sizes.spark - trail * sizes.sparkStep) * (0.6 + pulse.strength * 0.5),
          color,
          glow: pulse.strength * (1 - trail * 0.24),
          kind: "spark",
        });
      }
    }
    return sprites;
  }

  /**
   * The steady glows under the impulses: today's files as an ember, the search's matches, the
   * match flown to and the neuron of the open card. Kept apart from the impulses' activation, so
   * they never count as movement and the loop keeps its slow pace.
   */
  private baseGlow(breath: number): { glow: Float32Array; tints: Uint8Array } {
    const count = this.graph?.neurons.length ?? 0;
    if (this.base.glow.length !== count) {
      this.base = { glow: new Float32Array(count), tints: new Uint8Array(count) };
    }
    const { glow, tints } = this.base;
    glow.fill(0);
    tints.fill(tintIndex("ambient"));
    const lift = (index: number, value: number) => {
      if (index >= 0 && index < count) glow[index] = Math.max(glow[index] ?? 0, value);
    };
    for (const index of this.recent) lift(index, todayGlow(index, this.time, breath));
    for (const index of this.matches) lift(index, MATCH_GLOW);
    if (this.current !== null) lift(this.current, CURRENT_GLOW);
    if (this.selected?.kind === "neuron") lift(this.selected.index, SELECTED_GLOW);
    return this.base;
  }

  private draw(breath: number): void {
    if (this.graph === null) return;
    // A still brain shows the files the agents hold as a steady light.
    const activation = this.pulses.activation;
    if (breath === 0) {
      for (const core of this.cores) {
        for (const neuron of core.held) {
          activation[neuron] = Math.max(activation[neuron] ?? 0, 0.7);
          this.pulses.tints[neuron] = tintIndex(tintOf(core.look));
        }
      }
    }
    this.scene.render(
      this.eye(breath),
      this.pulses,
      this.baseGlow(breath),
      this.dim,
      this.dim !== null,
      this.sprites(breath),
      this.time,
      breath,
    );
    if (this.hovered !== null) this.events.onHoverMove(this.hitPoint(this.hovered));
    if (this.selected !== null) this.events.onSelectedMove(this.hitPoint(this.selected));
    if (this.named()) this.events.onLabels(this.labelPoints());
  }

  /** Where the top folders' names belong now; none while the neurons glide. */
  private labelPoints(): LabelPoint[] {
    const positions = this.layout?.positions;
    if (positions === undefined || this.morph !== null) return [];
    const { width, height } = this.scene.size();
    return this.folders.map(({ files }) => {
      const anchor = labelAnchor(this.shape, files, positions);
      const point = project(this.scene.mvp, anchor, width, height);
      if (point === null) return { x: 0, y: 0, front: false };
      const front = OPEN.has(this.shape) || point.w < this.camera.distance + LABEL_BEHIND;
      return { x: point.x, y: point.y, front };
    });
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

  /** The neuron or core nearest the pointer within reach, where several lie there the one in front. */
  private pick(x: number, y: number): Hit | null {
    const graph = this.graph;
    const layout = this.layout;
    if (graph === null || layout === null) return null;
    const { width, height } = this.scene.size();
    const score = (point: Vec3, reach: number): number | null => {
      const projected = project(this.scene.mvp, point, width, height);
      if (projected === null) return null;
      const distance = Math.hypot(projected.x - x, projected.y - y);
      return distance > reach ? null : distance + projected.w * this.kit.nearness;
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
    this.refocus();
    this.canvas.classList.toggle("pointing", hit !== null);
    this.events.onHover(hit);
    this.events.onHoverMove(hit === null ? null : this.hitPoint(hit));
    this.requestDraw();
  }

  /** The synapses of the neuron under the pointer light up, else those of the open card's. */
  private refocus(): void {
    const hit = this.hovered ?? this.selected;
    const focus: number[] = [];
    if (hit?.kind === "neuron" && this.graph !== null) {
      for (const synapse of this.wiring.byNeuron[hit.index] ?? []) {
        if (synapse < this.graphSynapses) focus.push(synapse);
      }
    }
    this.scene.setFocus(focus);
  }

  private local(event: MouseEvent): { x: number; y: number } {
    const box = this.canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  private pointerDown(event: PointerEvent): void {
    // A second finger or button while dragging changes nothing; the middle button is the page's.
    if (this.drag !== null || (event.button !== 0 && event.button !== 2)) return;
    const { x, y } = this.local(event);
    // The person takes the camera: a flight under way stops where it is.
    this.flight = null;
    this.panned = false;
    this.drag = {
      id: event.pointerId,
      mode: event.button === 2 ? "pan" : "turn",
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
        this.canvas.classList.add(drag.mode === "pan" ? "panning" : "dragging");
        this.setHovered(null);
        if (drag.mode === "pan") this.panned = true;
      }
      if (drag.mode === "pan") {
        this.shifted = true;
        this.camera = panCamera(this.camera, dx, dy, this.scene.size().height);
        this.requestDraw();
        return;
      }
      this.turned = true;
      this.camera = {
        ...this.camera,
        yaw: this.camera.yaw + turn,
        pitch: Math.min(PITCH_LIMIT, Math.max(this.lowestPitch(), this.camera.pitch + dy * 0.006)),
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
    this.canvas.classList.remove("dragging", "panning");
    if (this.canvas.hasPointerCapture(event.pointerId))
      this.canvas.releasePointerCapture(event.pointerId);
    const { x, y } = this.local(event);
    // A right click without a drag does nothing here; a right drag only shifted the brain.
    if (drag.mode === "pan") {
      this.setHovered(this.pick(x, y));
      return;
    }
    if (Math.hypot(x - drag.startX, y - drag.startY) <= CLICK_SLOP) {
      this.events.onClick(this.pick(x, y));
      return;
    }
    // A flick keeps turning and slows to the idle turn; a drag that stopped before release does not.
    const resting = performance.now() - drag.at > 120;
    if (this.moving) {
      this.spin = resting ? this.restSpin() : Math.max(-3, Math.min(3, drag.velocity));
    }
    this.setHovered(this.pick(x, y));
  }

  private wheel(event: WheelEvent): void {
    const now = performance.now();
    const intent = wheelIntent(event, this.lastWheel, now);
    this.lastWheel = { intent, at: now };
    if (intent === "pan") {
      // Two fingers move the brain with them, as they move a page.
      const before = this.camera.pan ?? [0, 0, 0];
      this.shifted = true;
      this.camera = panCamera(this.camera, -event.deltaX, -event.deltaY, this.scene.size().height);
      const after = this.camera.pan ?? [0, 0, 0];
      // At the limit the page scrolls on, as it does for the zoom.
      if (before.every((value, axis) => value === after[axis])) return;
      event.preventDefault();
      this.flight = null;
      if (this.pointer !== null) this.setHovered(this.pick(this.pointer.x, this.pointer.y));
      this.requestDraw();
      return;
    }
    // A pinch sends small steps with Ctrl held; they count more, so it zooms as fast as a wheel.
    const deltaY = event.ctrlKey ? event.deltaY * PINCH_GAIN : event.deltaY;
    // Out to the fitted distance at least, so a narrow pane zooms on from where it stands.
    const next = wheelDistance(this.camera.distance, deltaY, {
      min: this.kit.camera.closest,
      max: ZOOM.max,
      fitted: this.framing.distance,
    });
    // At the limit the page scrolls on, so the brain never traps the wheel.
    if (Math.abs(next - this.camera.distance) < 1e-4) return;
    event.preventDefault();
    this.flight = null;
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

/**
 * Palette colors from the theme's tokens, read through a probe so `var()` and `color-mix` resolve.
 * `dark`: drawn as light on a dark ground (the dark theme, or a dark design in either theme).
 */
export function readPalette(
  host: HTMLElement,
  dark: boolean,
  halo: DrawingKit["halo"],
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
    halo: dark ? halo.dark : halo.light,
    heat: null,
    surface: standardSurface(dark, read("var(--bg)", dark ? [0.05, 0.07, 0.09] : [1, 1, 1])),
  };
  probe.remove();
  return palette;
}
