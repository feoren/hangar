// The second brain's views (ADR 0040), loaded on demand (App.tsx and BrainDockSection.tsx import
// this module lazily), so its code costs nothing while no brain shows:
// - `BrainPage`: the big view in the body, where the terminal or the home view stand otherwise,
//   with the project chooser, the search that flies to its matches, the card at a clicked neuron
//   (BrainNeuronCard.tsx), docking and the way back; the same view also fills one pane of the
//   split view (ADR 0044), framed like the pane it replaces;
// - `BrainMinimap`: the small copy docked in the sidebar, calm, without input of its own.
// Both read the graph from the backend (`project_brain`) and the live part from what the window
// already has: the sessions, their states, their running sub-agents and the files their agents
// changed (local claims).

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import { api, errorText } from "./api";
import {
  brainCounts,
  folderOf,
  parseBrainGraph,
  parseCssColor,
  searchNeurons,
  stepMatch,
  type BrainGraph,
} from "./brain";
import {
  coresOf,
  freshTouches,
  neuronKeys,
  sameFolder,
  touchStamps,
  type BrainSession,
  type Core,
} from "./brainActivity";
import { contextTargets, placeCard } from "./brainCard";
import {
  BrainController,
  MAX_CORES,
  readPalette,
  type Hit,
  type KeptView,
  type LabelPoint,
} from "./brainController";
import { BRAIN_DESIGNS, DESIGN_NAMES, type BrainDesign } from "./brainDesign";
import { designLook, designPalette, heatLevels, type DesignLook } from "./brainDesigns";
import type { BrainDrawing } from "./brainDrawing";
import { focusQuery, type BrainFocus, type BrainPlace } from "./brainDock";
import { loadDrawing, type DrawingKit } from "./brainKit";
import { labelFolders, placeLabels } from "./brainLabels";
import type { BrainLayout } from "./brainLayout";
import {
  endRead,
  failure,
  initialLoad,
  loadView,
  readWhenFree,
  startRead,
  type LoadState,
  type Outcome,
} from "./brainLoad";
import { brainMayMove, brainStillReason, MINI_FRAME_MS, type BrainMotion } from "./brainPulse";
import { BRAIN_SHAPES, SHAPE_NAMES, type BrainShape } from "./brainShape";
import { msUntilNextDay, todayNeurons } from "./brainToday";
import { BrainNeuronCard } from "./BrainNeuronCard";
import { BrainSpinControl } from "./BrainSpinControl";
import { useCalm } from "./calm";
import { watchPixelRatio } from "./devicePixel";
import { Pacer } from "./pacer";
import type { ClaimsSnapshot } from "./claims";
import { folderKeyOf } from "./fileTree";
import { useT } from "./i18n";
import { CloseIcon, DockLeftIcon } from "./icons";
import type { TreePath } from "./pathQuote";
import { LOOK_STATES, type LookState } from "./stateLook";
import type { Theme } from "./theme";
import { usePowerSaving } from "./usePower";
import { useSubAgentCounts } from "./useSubAgentCounts";

/** A session as the window hands it over. */
export interface BrainViewSession {
  id: number;
  title: string;
  cwd: string;
  look: LookState | null;
  /** Its program is an agent CLI, not a plain shell: it can take a file as context. */
  agent: boolean;
  /** Its process still runs. */
  running: boolean;
}

/** What both views share. */
interface Shared {
  place: BrainPlace;
  sessions: readonly BrainViewSession[];
  claims: ClaimsSnapshot;
  /** How often each session finished a stretch of work; the brain reads its folder again then. */
  finished: ReadonlyMap<number, number>;
  theme: Theme;
  /** The shape the neurons take (brainShape.ts). */
  shape: BrainShape;
  /** How the brain looks (brainDesign.ts), free to combine with any shape. */
  design: BrainDesign;
  /** How the shapes are drawn (brainDrawing.ts); only this one's code is loaded. */
  drawing: BrainDrawing;
  /** The brain turns on its own (settings.ts `brainSpin`), this fast in percent. */
  spin: boolean;
  spinSpeed: number;
}

type Loaded =
  | { kind: "loading" }
  | { kind: "ready"; graph: BrainGraph }
  /** `message` is the backend's words; `null` for an answer that is no graph. */
  | { kind: "failed"; message: string | null };

// ---------------------------------------------------------------------------------------------
// The graph, read once per folder and finished work, shared by the big view and the minimap

type Ready = { graph: BrainGraph };

/** Layouts per graph, drawing and shape: each is laid out once, however often the person switches. */
const layouts = new WeakMap<BrainGraph, Map<string, BrainLayout>>();

function layoutFor(graph: BrainGraph, kit: DrawingKit, shape: BrainShape): BrainLayout {
  const key = `${kit.name} ${shape}`;
  let own = layouts.get(graph);
  if (own === undefined) {
    own = new Map();
    layouts.set(graph, own);
  }
  let layout = own.get(key);
  if (layout === undefined) {
    // The same project always gets the same shape: the layout is seeded by its folder.
    layout = kit.layoutShape(shape, graph.neurons, graph.synapses, graph.root);
    own.set(key, layout);
  }
  return layout;
}

const loads = new Map<string, { token: number; promise: Promise<Outcome<Ready>> }>();

function readGraph(folder: string): Promise<Outcome<Ready>> {
  return api.projectBrain(folder).then(
    (value): Outcome<Ready> => {
      const graph = parseBrainGraph(value);
      if (graph === null) return { kind: "failed", message: null };
      return { kind: "ready", value: { graph } };
    },
    (error: unknown): Outcome<Ready> => failure(errorText(error)),
  );
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * One read per folder and token (the finished work of its sessions), shared by the big view and
 * the minimap; "still being read" is asked again for a while (brainLoad.ts).
 */
function loadBrain(folder: string, token: number): Promise<Outcome<Ready>> {
  const key = folderKeyOf(folder).key;
  const known = loads.get(key);
  if (known?.token === token) return known.promise;
  const promise = readWhenFree(() => readGraph(folder), pause);
  loads.set(key, { token, promise });
  // A read that gave no graph is asked again next time.
  void promise.then((outcome) => {
    if (outcome.kind !== "ready" && loads.get(key)?.promise === promise) loads.delete(key);
  });
  return promise;
}

/** The folder's graph; while it is read again, the last one stays (brainLoad.ts). */
function useBrainGraph(folder: string, token: number): Loaded {
  const key = folderKeyOf(folder).key;
  const read = `${key}\n${String(token)}`;
  // `read`: the read the state answers; a newer one is under way until its answer arrives.
  const [state, setState] = useState<{ read: string; load: LoadState<Ready> }>(() => ({
    read: "",
    load: initialLoad(key),
  }));
  useEffect(() => {
    let alive = true;
    void loadBrain(folder, token).then((outcome) => {
      if (!alive) return;
      setState((current) => ({
        read,
        load: endRead(startRead(current.load, key), key, outcome),
      }));
    });
    return () => {
      alive = false;
    };
  }, [folder, token, key, read]);
  // A read under way keeps the last graph of this folder; another folder starts empty.
  const view = loadView(state.read === read ? state.load : startRead(state.load, key));
  return view.kind === "ready" ? { kind: "ready", ...view.value } : view;
}

// ---------------------------------------------------------------------------------------------
// The drawing's code, loaded once and then at hand

const kits = new Map<BrainDrawing, DrawingKit>();

/** The kit of a drawing; while another one loads, the last one stays (`null` before the first). */
function useDrawing(name: BrainDrawing): DrawingKit | null {
  const [kit, setKit] = useState<DrawingKit | null>(() => kits.get(name) ?? null);
  useEffect(() => {
    let alive = true;
    void loadDrawing(name).then((loaded) => {
      kits.set(name, loaded);
      if (alive) setKit(loaded);
    });
    return () => {
      alive = false;
    };
  }, [name]);
  return kit;
}

// ---------------------------------------------------------------------------------------------
// The scene on a canvas, for either view

/** The stage's style for a design: its background and the color of text on it. */
type StageStyle = CSSProperties & {
  "--brain-bg"?: string;
  "--brain-text"?: string;
  "--brain-base"?: string;
};

function stageStyle(look: DesignLook | null): StageStyle | undefined {
  return look === null
    ? undefined
    : { "--brain-bg": look.background, "--brain-text": look.text, "--brain-base": look.base };
}

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduced(listener: () => void): () => void {
  const query = window.matchMedia(REDUCED_QUERY);
  query.addEventListener("change", listener);
  return () => {
    query.removeEventListener("change", listener);
  };
}

/** Today's local date; it turns at midnight, so yesterday's files stop glowing. */
function useToday(): Date {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const timer = setTimeout(
      () => {
        setToday(new Date());
      },
      msUntilNextDay(today) + 1000,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [today]);
  return today;
}

function subscribeVisible(listener: () => void): () => void {
  document.addEventListener("visibilitychange", listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
  };
}

interface SceneEvents {
  onHover: (hit: Hit | null) => void;
  onHoverMove: (point: { x: number; y: number } | null) => void;
  onClick: (hit: Hit | null) => void;
  onSelectedMove: (point: { x: number; y: number } | null) => void;
  onLabels: (points: readonly LabelPoint[]) => void;
}

interface Scene {
  loaded: Loaded;
  ready: { graph: BrainGraph } | null;
  unavailable: boolean;
  still: ReturnType<typeof brainStillReason>;
  cores: readonly BrainSession[];
  /** The cores with the neurons of the files their agents changed. */
  working: readonly Core[];
  /** Neurons whose file changed today. */
  today: number;
  controller: RefObject<BrainController | null>;
  /** The drawing shown; `null` until its code has loaded. */
  kit: DrawingKit | null;
  /** Changes when the scene was built anew: another drawing, or the GPU gave a lost context back. */
  built: string;
  /** The design's look in this theme; `null` for the standard one. */
  look: DesignLook | null;
}

const NO_EVENTS: SceneEvents = {
  onHover: () => undefined,
  onHoverMove: () => undefined,
  onClick: () => undefined,
  onSelectedMove: () => undefined,
  onLabels: () => undefined,
};

function useBrainScene(
  shared: Shared,
  refs: { host: RefObject<HTMLElement | null>; canvas: RefObject<HTMLCanvasElement | null> },
  options: { mini: boolean; events: SceneEvents },
): Scene {
  const { place, sessions, claims, finished, theme, shape, design, drawing, spin, spinSpeed } =
    shared;
  const kit = useDrawing(drawing);
  const controllerRef = useRef<BrainController | null>(null);
  const eventsRef = useRef(options.events);
  const [unavailable, setUnavailable] = useState(false);
  const [restored, setRestored] = useState(0);
  const [onScreen, setOnScreen] = useState(true);
  const subAgents = useSubAgentCounts();
  const powerSaving = usePowerSaving();
  const calm = useCalm();
  const reducedMotion = useSyncExternalStore(
    subscribeReduced,
    () => window.matchMedia(REDUCED_QUERY).matches,
  );
  const windowVisible = useSyncExternalStore(
    subscribeVisible,
    () => document.visibilityState !== "hidden",
  );
  useEffect(() => {
    eventsRef.current = options.events;
  });

  // The folder's sessions; the brain reads the folder again when one of them finished its work.
  const own = sessions.filter((session) => sameFolder(session.cwd, place.cwd));
  const token = own.reduce((sum, session) => sum + (finished.get(session.id) ?? 0), 0);
  const loaded = useBrainGraph(place.cwd, token);
  const ready = loaded.kind === "ready" ? loaded : null;

  // The scene: once per canvas and drawing (again after the GPU restored a lost context). The next
  // one takes up the view of the one before, on the same canvas and context.
  const mini = options.mini;
  const built = `${kit?.name ?? ""} ${String(restored)}`;
  const viewRef = useRef<KeptView | null>(null);
  useEffect(() => {
    const canvas = refs.canvas.current;
    const host = refs.host.current;
    if (canvas === null || host === null || kit === null) return;
    const controller = BrainController.create(
      canvas,
      {
        onHover: (hit) => {
          eventsRef.current.onHover(hit);
        },
        onHoverMove: (point) => {
          eventsRef.current.onHoverMove(point);
        },
        onClick: (hit) => {
          eventsRef.current.onClick(hit);
        },
        onSelectedMove: (point) => {
          eventsRef.current.onSelectedMove(point);
        },
        onLabels: (points) => {
          eventsRef.current.onLabels(points);
        },
        onLost: () => {
          setUnavailable(true);
        },
      },
      kit,
      { mini, view: viewRef.current },
    );
    if (controller === null) {
      setUnavailable(true);
      return;
    }
    controllerRef.current = controller;
    const size = () => {
      controller.resize(host.clientWidth, host.clientHeight, window.devicePixelRatio || 1);
    };
    size();
    // The minimap follows its group's splitter at its own 10 frames a second: each resize clears
    // the canvas and draws at once, and in between the browser stretches the last frame.
    const paced = mini ? new Pacer(size, MINI_FRAME_MS) : null;
    const resize = new ResizeObserver(() => {
      if (paced === null) size();
      else paced.call();
    });
    resize.observe(host);
    // Another screen may change the pixel ratio alone, with no resize of the host.
    const stopRatio = watchPixelRatio(size);
    const seen = new IntersectionObserver((entries) => {
      // Several changes may come together, the newest last.
      setOnScreen(entries[entries.length - 1]?.isIntersecting ?? true);
    });
    seen.observe(host);
    const restoredContext = () => {
      setUnavailable(false);
      setRestored((value) => value + 1);
    };
    canvas.addEventListener("webglcontextrestored", restoredContext);
    return () => {
      canvas.removeEventListener("webglcontextrestored", restoredContext);
      resize.disconnect();
      stopRatio();
      paced?.cancel();
      seen.disconnect();
      viewRef.current = controller.view();
      controller.dispose();
      controllerRef.current = null;
    };
  }, [refs.canvas, refs.host, mini, kit, restored]);

  // The graph and its colors: the theme's, or the design's over them; they are read again when
  // the theme or the design switches. A new graph, theme or design takes the shape at once; only a
  // change of shape glides (the next effect). They follow the graph itself, not the object around
  // it, which is new on every render. The thermal design colors by age, so it follows the day.
  const readyGraph = ready === null ? null : ready.graph;
  const look = designLook(design, theme === "dark");
  const today = useToday();
  const levels = useMemo(
    () =>
      readyGraph === null || look?.heat === undefined
        ? null
        : heatLevels(readyGraph.neurons, today),
    [readyGraph, look, today],
  );
  // The colors are CSS variables of the document, which an appearance or accent also changes
  // within the same light or dark theme, and only after this view rendered.
  const [colors, setColors] = useState(0);
  useEffect(() => {
    const host = refs.host.current;
    if (host === null || kit === null) return;
    const current = () =>
      JSON.stringify(readPalette(host, theme === "dark", kit.halo, parseCssColor));
    let known = current();
    const observer = new MutationObserver(() => {
      const next = current();
      if (next === known) return;
      known = next;
      setColors((value) => value + 1);
    });
    observer.observe(document.documentElement, { attributes: true });
    return () => {
      observer.disconnect();
    };
  }, [refs.host, theme, kit]);
  const shapeRef = useRef(shape);
  useEffect(() => {
    shapeRef.current = shape;
  });
  useEffect(() => {
    const controller = controllerRef.current;
    const host = refs.host.current;
    if (controller === null || host === null || kit === null || readyGraph === null) return;
    // A design draws on its own ground: light on a dark one, ink on a light one.
    const dark = look === null ? theme === "dark" : look.glow;
    const tokens = readPalette(host, dark, kit.halo, parseCssColor);
    controller.setGraph(
      readyGraph,
      layoutFor(readyGraph, kit, shapeRef.current),
      look === null ? tokens : designPalette(tokens, look, levels),
      shapeRef.current,
    );
  }, [refs.host, readyGraph, theme, colors, look, levels, kit, built]);
  useEffect(() => {
    if (readyGraph === null || kit === null) return;
    controllerRef.current?.setShape(shape, layoutFor(readyGraph, kit, shape));
  }, [readyGraph, shape, kit, built]);

  // The neurons whose file changed today glow softly after; the day turns at local midnight.
  const recent = useMemo(
    () => (readyGraph === null ? [] : todayNeurons(readyGraph.neurons, today)),
    [readyGraph, today],
  );
  useEffect(() => {
    if (readyGraph !== null) controllerRef.current?.setRecent(recent);
  }, [readyGraph, recent, built]);

  // The sessions as cores, with the files their agents changed; a new change fires its neuron.
  const keys = useMemo(() => (readyGraph === null ? null : neuronKeys(readyGraph)), [readyGraph]);
  // The window re-renders often; the cores change only when one of these values does.
  const sessionsKey = JSON.stringify(
    own
      .slice(0, MAX_CORES)
      .map((session) => [session.id, session.title, session.look, subAgents.get(session.id) ?? 0]),
  );
  const cores = useMemo(() => parseSessionsKey(sessionsKey), [sessionsKey]);
  const working = useMemo(
    () => (readyGraph === null || keys === null ? [] : coresOf(readyGraph, keys, cores, claims)),
    [readyGraph, keys, cores, claims],
  );
  const stampsRef = useRef<{ graph: BrainGraph; stamps: Map<string, string> } | null>(null);
  useEffect(() => {
    const controller = controllerRef.current;
    if (controller === null || readyGraph === null || keys === null) return;
    controller.setCores(working);
    const ids = new Set(cores.map((session) => session.id));
    const stamps = touchStamps(readyGraph, keys, claims, ids);
    // The first snapshot of a graph only sets the baseline: what changed before is no news, and
    // a graph read again numbers its neurons anew.
    const before = stampsRef.current;
    if (before !== null && before.graph === readyGraph) {
      controller.touch(freshTouches(before.stamps, stamps));
    }
    stampsRef.current = { graph: readyGraph, stamps };
  }, [readyGraph, keys, working, cores, claims, built]);

  // Before the brain moves: it starts at the person's pace.
  useEffect(() => {
    controllerRef.current?.setSpin({ on: spin, pace: spinSpeed / 100 });
  }, [spin, spinSpeed, built]);
  const motion: BrainMotion = { reducedMotion, powerSaving, calm, windowVisible, onScreen };
  const moving = brainMayMove(motion);
  useEffect(() => {
    controllerRef.current?.setMoving(moving);
  }, [moving, readyGraph, built]);

  return {
    loaded,
    ready,
    unavailable,
    still: onScreen && windowVisible ? brainStillReason(motion) : null,
    cores,
    working,
    today: recent.length,
    controller: controllerRef,
    kit,
    built,
    look,
  };
}

// ---------------------------------------------------------------------------------------------
// The big view

export interface BrainPageProps extends Shared {
  /** Projects to choose from (brainDock.ts `brainPlaces`), the shown one among them. */
  places: readonly BrainPlace[];
  onPlace: (cwd: string) => void;
  /** The quick switch of the shape; the choice lives in the settings. */
  onShape: (shape: BrainShape) => void;
  /** The quick switch of the design, beside the shape's. */
  onDesign: (design: BrainDesign) => void;
  /** Stops the turning or lets it go on, and how fast; both live in the settings. */
  onSpin: (on: boolean) => void;
  onSpinSpeed: (percent: number) => void;
  docked: boolean;
  /** Docks the minimap in the sidebar, or takes it out again. */
  onDock: () => void;
  onClose: () => void;
  onActivate: (id: number) => void;
  onOpenFile: (sessionId: number, path: string) => void;
  /** The interface language, for "changed 3 hours ago". */
  language: string;
  /** The active session: the card offers it first as the target for a file. */
  activeId: number | null;
  /** The program a new session with a file starts (brainCard.ts); `null` when none can. */
  starter: string | null;
  /** Types a file's path into a session, as the Files tab does, without Enter. */
  onContext: (sessionId: number, item: TreePath) => void;
  /** Starts a session in the project's folder with the file's path as its first text. */
  onNewSession: (item: TreePath) => void;
  /**
   * Shown in a pane of the split view instead of the whole body: the pane's place and the chooser
   * of what the pane shows (PaneContentButton); `onClose` then gives the pane back to a session.
   */
  pane?: { style: CSSProperties; menu: ReactNode } | undefined;
  /**
   * A file to fly to (a file chip of the crew): each new `token` puts `query` into the search,
   * whose best match the camera flies to; missing: nothing asked.
   */
  focusPath?: BrainFocus | null | undefined;
}

/** What the card at a neuron is about: kept by path and session, so a graph read again keeps it. */
type CardFor = { kind: "neuron"; path: string } | { kind: "core"; sessionId: number };

function sameHit(a: Hit | null, b: Hit | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.index === b.index;
}

export function BrainPage(props: BrainPageProps) {
  const { place } = props;
  const t = useT();
  const id = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const neuronCardRef = useRef<HTMLDivElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);
  /** Where the card's neuron is drawn now, from the loop (CSS pixels in the stage). */
  const anchorRef = useRef<{ x: number; y: number } | null>(null);
  /** What had the focus before the card opened; it gets it back. */
  const returnFocus = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  /** Which of the matches the search shows: the best first, Enter and the arrows step on. */
  const [at, setAt] = useState(0);
  const [hovered, setHovered] = useState<Hit | null>(null);
  const [cardFor, setCardFor] = useState<CardFor | null>(null);
  const graphRef = useRef<BrainGraph | null>(null);
  const [queryFor, setQueryFor] = useState(place.cwd);
  // Another project starts without the last search and without a card.
  if (!sameFolder(queryFor, place.cwd)) {
    setQueryFor(place.cwd);
    setQuery("");
    setAt(0);
    setCardFor(null);
  }
  // A file asked from outside: after the reset above, so a new project keeps the asked search.
  const [focusSeen, setFocusSeen] = useState<number | null>(null);
  const focusPath = props.focusPath ?? null;
  const asked = focusQuery(focusPath, focusSeen);
  if (focusPath !== null && asked !== null) {
    setFocusSeen(focusPath.token);
    setQuery(asked);
    setAt(0);
    setCardFor(null);
  }

  const openFile = (path: string) => {
    if (place.sessionId !== null) props.onOpenFile(place.sessionId, path);
  };

  const namesRef = useRef<HTMLDivElement>(null);

  /** Places the card at its neuron, inside the stage, its arrow on the neuron. */
  const placeNeuronCard = useCallback(() => {
    const card = neuronCardRef.current;
    const host = hostRef.current;
    if (card === null || host === null) return;
    const point = anchorRef.current;
    if (point === null) {
      card.style.visibility = "hidden";
      return;
    }
    const placed = placeCard(
      point,
      { width: card.offsetWidth, height: card.offsetHeight },
      { width: host.clientWidth, height: host.clientHeight },
    );
    card.style.visibility = "visible";
    card.style.transform = `translate(${String(Math.round(placed.left))}px, ${String(Math.round(placed.top))}px)`;
    card.dataset.side = placed.side;
    if (placed.arrow === null) {
      card.dataset.arrow = "none";
    } else {
      delete card.dataset.arrow;
      card.style.setProperty("--arrow-x", `${String(Math.round(placed.arrow))}px`);
    }
  }, []);

  const openCard = (hit: Hit) => {
    if (cardFor === null) {
      const active = document.activeElement;
      returnFocus.current =
        active instanceof HTMLElement && active !== document.body ? active : null;
    }
    if (hit.kind === "core") {
      setCardFor({ kind: "core", sessionId: hit.sessionId });
      return;
    }
    const neuron = graphRef.current?.neurons[hit.index];
    if (neuron !== undefined) setCardFor({ kind: "neuron", path: neuron.path });
  };
  const closeCard = useCallback(() => {
    setCardFor(null);
    const back = returnFocus.current;
    returnFocus.current = null;
    if (back?.isConnected === true) back.focus({ preventScroll: true });
  }, []);

  const events: SceneEvents = {
    onHover: setHovered,
    onHoverMove: (point) => {
      const card = cardRef.current;
      const host = hostRef.current;
      if (card === null || host === null) return;
      if (point === null) {
        card.style.visibility = "hidden";
        return;
      }
      card.style.visibility = "visible";
      const below = point.y < 70;
      const x = Math.min(host.clientWidth - 12, Math.max(12, point.x));
      card.style.transform = `translate(${String(Math.round(x))}px, ${String(Math.round(point.y))}px) translate(-50%, ${below ? "18px" : "calc(-100% - 14px)"})`;
    },
    onClick: (hit) => {
      // A click beside every neuron closes the card; on one, the card opens there.
      if (hit === null) {
        if (cardFor !== null) closeCard();
        return;
      }
      openCard(hit);
    },
    onSelectedMove: (point) => {
      anchorRef.current = point;
      placeNeuronCard();
    },
    onLabels: (points) => {
      const names = namesRef.current;
      const host = hostRef.current;
      if (names !== null && host !== null) moveNames(names, points, host);
    },
  };

  const scene = useBrainScene(props, { host: hostRef, canvas: canvasRef }, { mini: false, events });
  const graph = scene.ready?.graph ?? null;
  useEffect(() => {
    graphRef.current = graph;
  });
  const matches = useMemo(
    () => (graph === null || query.trim() === "" ? null : searchNeurons(graph.neurons, query)),
    [graph, query],
  );
  const shown = matches === null || matches.length === 0 ? null : Math.min(at, matches.length - 1);
  const current = shown === null ? null : (matches?.[shown] ?? null);
  const currentNeuron = current === null ? undefined : graph?.neurons[current];
  // After the scene's own effects, so a new graph (which clears the search) gets it again.
  const controller = scene.controller;
  useEffect(() => {
    controller.current?.setMatches(matches);
  }, [controller, matches, graph, scene.built]);
  // The camera flies to the match shown (or jumps while the brain stands still).
  useEffect(() => {
    controller.current?.focusMatch(current);
  }, [controller, current, graph, scene.built]);
  const stepSearch = (step: 1 | -1) => {
    if (matches === null || matches.length === 0) return;
    setAt(stepMatch(matches.length, shown, step) ?? 0);
  };

  // The card's neuron or core in the graph shown now; gone with its file or session.
  const cardHit = useMemo((): Hit | null => {
    if (cardFor === null || graph === null) return null;
    if (cardFor.kind === "core") {
      const order = scene.cores.findIndex((core) => core.id === cardFor.sessionId);
      return order < 0 ? null : { kind: "core", sessionId: cardFor.sessionId, index: order };
    }
    const index = graph.neurons.findIndex((neuron) => neuron.path === cardFor.path);
    return index < 0 ? null : { kind: "neuron", index };
  }, [cardFor, graph, scene.cores]);
  if (cardFor !== null && graph !== null && cardHit === null) setCardFor(null);
  const cardKey =
    cardHit === null
      ? null
      : cardHit.kind === "core"
        ? `core:${String(cardHit.sessionId)}`
        : `neuron:${String(cardHit.index)}`;
  useEffect(() => {
    controller.current?.select(cardHit);
  }, [controller, cardHit, scene.built]);
  // Once the card sits at its neuron, its first action takes the focus.
  useEffect(() => {
    if (cardKey !== null) firstActionRef.current?.focus({ preventScroll: true });
  }, [cardKey]);
  // A new text or a target list may change the card's size: place it again.
  useLayoutEffect(() => {
    placeNeuronCard();
  });
  // A click anywhere beside the card closes it; the canvas decides itself (a drag keeps it).
  const cardOpen = cardFor !== null;
  useEffect(() => {
    if (!cardOpen) return;
    const down = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (neuronCardRef.current?.contains(target) === true || target === canvasRef.current) return;
      closeCard();
    };
    // Esc closes it also once a drag took the focus away from it; a field that uses Esc itself
    // (the search clears its text) stops the key before it gets here.
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeCard();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key);
    };
  }, [cardOpen, closeCard]);

  const targets = contextTargets(props.sessions, place.cwd, props.activeId);
  const counts = graph === null ? null : brainCounts(graph);
  const dockLabel = props.docked ? t("brain.undock") : t("brain.dock");

  return (
    <section
      className={props.pane === undefined ? "brain-page" : "brain-page in-pane"}
      style={props.pane?.style}
      aria-labelledby={`${id}-title`}
    >
      <div className="brain-head">
        <h2 id={`${id}-title`} className="brain-title">
          {t("brain.title")}
        </h2>
        <select
          className="select brain-project"
          aria-label={t("brain.project")}
          title={place.cwd}
          value={place.cwd}
          onChange={(event) => {
            props.onPlace(event.currentTarget.value);
          }}
        >
          {props.places.map((entry) => (
            <option key={entry.cwd} value={entry.cwd} title={entry.cwd}>
              {entry.name}
            </option>
          ))}
        </select>
        <select
          className="select brain-shape"
          aria-label={t("brain.shape")}
          title={t("brain.shape")}
          value={props.shape}
          onChange={(event) => {
            const picked = BRAIN_SHAPES.find((entry) => entry === event.currentTarget.value);
            if (picked !== undefined) props.onShape(picked);
          }}
        >
          {BRAIN_SHAPES.map((entry) => (
            <option key={entry} value={entry}>
              {t(SHAPE_NAMES[entry])}
            </option>
          ))}
        </select>
        <select
          className="select brain-design"
          aria-label={t("brain.design")}
          title={t("brain.design")}
          value={props.design}
          onChange={(event) => {
            const picked = BRAIN_DESIGNS.find((entry) => entry === event.currentTarget.value);
            if (picked !== undefined) props.onDesign(picked);
          }}
        >
          {BRAIN_DESIGNS.map((entry) => (
            <option key={entry} value={entry}>
              {t(DESIGN_NAMES[entry])}
            </option>
          ))}
        </select>
        {scene.still === null && !scene.unavailable && (
          <BrainSpinControl
            on={props.spin}
            speed={props.spinSpeed}
            onToggle={props.onSpin}
            onSpeed={props.onSpinSpeed}
          />
        )}
        <div className="brain-tools">
          {current !== null && currentNeuron !== undefined && (
            <button
              type="button"
              className="link-button brain-current"
              title={t("brain.showCard", { name: currentNeuron.path })}
              aria-label={t("brain.showCard", { name: currentNeuron.name })}
              onClick={() => {
                openCard({ kind: "neuron", index: current });
              }}
            >
              {currentNeuron.name}
            </button>
          )}
          <span className="brain-count" role="status">
            {matches === null ? (
              ""
            ) : matches.length === 0 || shown === null ? (
              t("brain.noMatches")
            ) : (
              <>
                <span aria-hidden="true">
                  {t("brain.matchOf", { index: shown + 1, count: matches.length })}
                </span>
                <span className="sr-only">
                  {t("brain.matchSpoken", {
                    name: currentNeuron?.name ?? "",
                    index: shown + 1,
                    count: matches.length,
                  })}
                </span>
              </>
            )}
          </span>
          <input
            className="text-input brain-search"
            type="search"
            placeholder={t("brain.search")}
            aria-label={t("brain.search")}
            aria-keyshortcuts="Enter Shift+Enter ArrowDown ArrowUp"
            value={query}
            spellCheck={false}
            disabled={graph === null}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setAt(0);
            }}
            onKeyDown={(event) => {
              const back = event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey);
              if (event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
                if (matches === null) return;
                event.preventDefault();
                stepSearch(back ? -1 : 1);
                return;
              }
              if (event.key === "Escape" && query !== "") {
                event.stopPropagation();
                setQuery("");
                setAt(0);
              }
            }}
          />
          {props.pane?.menu}
          <button
            type="button"
            className="icon-button brain-dock"
            aria-pressed={props.docked}
            aria-label={dockLabel}
            title={dockLabel}
            onClick={props.onDock}
          >
            <DockLeftIcon size={15} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t("brain.close")}
            title={t("brain.close")}
            onClick={props.onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </div>
      <div
        className="brain-stage"
        ref={hostRef}
        style={stageStyle(scene.look)}
        data-design={scene.look === null ? undefined : props.design}
      >
        <canvas
          ref={canvasRef}
          className="brain-canvas"
          role="img"
          // Focusable, so Home and 0 bring the first view back (shortcuts.ts `brainViewKey`).
          tabIndex={0}
          aria-keyshortcuts="Home 0"
          aria-label={
            counts === null
              ? t("brain.title")
              : t("brain.label", {
                  name: place.name,
                  files: counts.files,
                  notes: counts.notes,
                  links: counts.links,
                })
          }
          hidden={scene.unavailable}
        />
        {graph !== null && !scene.unavailable && scene.kit?.names === true && (
          <FolderNames namesRef={namesRef} graph={graph} />
        )}
        <HoverCard
          cardRef={cardRef}
          hit={sameHit(hovered, cardHit) ? null : hovered}
          graph={graph}
          sessions={scene.cores}
          connections={(index) => scene.controller.current?.connections(index) ?? 0}
        />
        {graph !== null && cardHit !== null && !scene.unavailable && (
          <BrainNeuronCard
            key={cardKey}
            cardRef={neuronCardRef}
            firstRef={firstActionRef}
            graph={graph}
            hit={cardHit}
            cores={scene.working}
            connections={
              cardHit.kind === "neuron"
                ? (scene.controller.current?.connections(cardHit.index) ?? 0)
                : 0
            }
            language={props.language}
            targets={targets}
            canOpen={place.sessionId !== null}
            starter={props.starter}
            onClose={closeCard}
            onOpen={(path) => {
              setCardFor(null);
              openFile(path);
            }}
            onContext={(sessionId, item) => {
              setCardFor(null);
              props.onContext(sessionId, item);
            }}
            onNewSession={(item) => {
              setCardFor(null);
              props.onNewSession(item);
            }}
            onToSession={(sessionId) => {
              setCardFor(null);
              props.onActivate(sessionId);
            }}
          />
        )}
        <StageNotice loaded={scene.loaded} unavailable={scene.unavailable} />
      </div>
      {counts !== null && !scene.unavailable && (
        <p className="brain-caption">
          <span>
            {t("brain.counts", { files: counts.files, notes: counts.notes, links: counts.links })}
            {scene.today > 0 ? ` · ${t("brain.today", { count: scene.today })}` : ""}
            {graph?.truncated === true ? ` ${t("brain.truncated")}` : ""}
          </span>
          <span className="brain-hint">
            {scene.still === "reducedMotion"
              ? t("brain.stillReduced")
              : scene.still === "powerSaving"
                ? t("brain.stillPower")
                : scene.still === "calm"
                  ? t("brain.stillCalm")
                  : matches !== null && matches.length > 1
                    ? t("brain.searchKeys")
                    : place.sessionId === null
                      ? t("brain.hintNoSession")
                      : t("brain.hint")}
          </span>
        </p>
      )}
    </section>
  );
}

function StageNotice({ loaded, unavailable }: { loaded: Loaded; unavailable: boolean }) {
  const t = useT();
  if (unavailable) return <p className="brain-notice">{t("brain.noWebgl")}</p>;
  if (loaded.kind === "loading") {
    return <p className="brain-notice brain-notice-quiet">{t("brain.loading")}</p>;
  }
  if (loaded.kind === "failed") {
    return (
      <p className="brain-notice" role="alert">
        {loaded.message === null
          ? t("brain.unreadable")
          : t("brain.failed", { error: loaded.message })}
      </p>
    );
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// The minimap in the sidebar

export interface BrainMinimapProps extends Shared {
  onOpen: () => void;
}

/**
 * The docked copy: one button that opens the big view. It draws 10 frames a second whatever
 * moves and shows no cards; the rest rules of the big view hold here too. After a lost GPU
 * context it says so and draws again once the context is back.
 */
export function BrainMinimap(props: BrainMinimapProps) {
  const t = useT();
  const hostRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scene = useBrainScene(
    props,
    { host: hostRef, canvas: canvasRef },
    { mini: true, events: NO_EVENTS },
  );
  const label = t("brain.openLarge", { name: props.place.name });
  return (
    <button
      ref={hostRef}
      type="button"
      className="brain-minimap"
      aria-label={label}
      title={label}
      onClick={props.onOpen}
      style={stageStyle(scene.look)}
      data-design={scene.look === null ? undefined : props.design}
    >
      {/* The canvas stays while the GPU has the context, so it can come back and draw again. */}
      <canvas
        ref={canvasRef}
        className="brain-minimap-canvas"
        aria-hidden="true"
        hidden={scene.unavailable}
      />
      {(scene.unavailable || scene.loaded.kind !== "ready") && (
        <span className="brain-minimap-note">
          {scene.unavailable
            ? t("brain.noWebgl")
            : scene.loaded.kind === "loading"
              ? t("brain.loading")
              : t("brain.unreadable")}
        </span>
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------------------------

/** The names of the top folders, at their place in the shape; the canvas's label tells the rest. */
function FolderNames({
  namesRef,
  graph,
}: {
  namesRef: RefObject<HTMLDivElement | null>;
  graph: BrainGraph;
}): ReactNode {
  const folders = useMemo(() => labelFolders(graph.neurons), [graph]);
  return (
    <div ref={namesRef} className="brain-names" aria-hidden="true">
      {folders.map((folder) => (
        <span key={folder.index} className="brain-name">
          {folder.name}
        </span>
      ))}
    </div>
  );
}

/** Moves the names to their points, the biggest folder first; one without room fades out. */
function moveNames(names: HTMLElement, points: readonly LabelPoint[], host: HTMLElement): void {
  const items = [...names.children].filter((child) => child instanceof HTMLElement);
  // Every size is read before anything is written, so the browser lays out once.
  const boxes = items.map((item, index) => ({
    ...(points[index] ?? { x: 0, y: 0, front: false }),
    width: item.offsetWidth,
    height: item.offsetHeight,
  }));
  const placed = placeLabels(boxes, { width: host.clientWidth, height: host.clientHeight });
  for (const [index, item] of items.entries()) {
    const at = placed[index] ?? null;
    item.classList.toggle("shown", at !== null);
    if (at !== null) {
      item.style.transform = `translate(${at.left.toFixed(1)}px, ${at.top.toFixed(1)}px)`;
    }
  }
}

function HoverCard({
  cardRef,
  hit,
  graph,
  sessions,
  connections,
}: {
  cardRef: RefObject<HTMLDivElement | null>;
  hit: Hit | null;
  graph: BrainGraph | null;
  sessions: readonly BrainSession[];
  connections: (index: number) => number;
}) {
  const t = useT();
  let title = "";
  let detail = "";
  if (hit?.kind === "core") {
    const session = sessions.find((entry) => entry.id === hit.sessionId);
    title = session?.title ?? "";
    detail =
      session !== undefined && session.subAgents > 0
        ? t("brain.subAgents", { count: session.subAgents })
        : t("brain.kind.session");
  } else if (hit?.kind === "neuron" && graph !== null) {
    const neuron = graph.neurons[hit.index];
    if (neuron !== undefined) {
      title = neuron.name;
      const folder = folderOf(neuron);
      const kind = t(
        neuron.kind === "dir"
          ? "brain.kind.dir"
          : neuron.kind === "note"
            ? "brain.kind.note"
            : "brain.kind.file",
      );
      detail = folder === "" ? kind : `${kind}, ${folder}`;
      const linked = connections(hit.index);
      if (linked > 0) detail = `${detail}, ${t("brain.connections", { count: linked })}`;
    }
  }
  // Empty (the pointer rests on the neuron whose card is open): nothing shows, not even a frame.
  return (
    <div
      ref={cardRef}
      className="brain-card"
      aria-hidden="true"
      data-empty={title === "" ? "" : undefined}
      style={{ visibility: "hidden" }}
    >
      {title !== "" && (
        <>
          <strong className="brain-card-title">{title}</strong>
          <span className="brain-card-detail">{detail}</span>
          <span className="brain-card-action">{t("brain.forDetails")}</span>
        </>
      )}
    </div>
  );
}

/** The cores' sessions back from their key (see `sessionsKey`). */
function parseSessionsKey(key: string): BrainSession[] {
  const value: unknown = JSON.parse(key);
  if (!Array.isArray(value)) return [];
  const sessions: BrainSession[] = [];
  for (const entry of value) {
    if (!Array.isArray(entry)) continue;
    const id: unknown = Reflect.get(entry, 0);
    const title: unknown = Reflect.get(entry, 1);
    const look: unknown = Reflect.get(entry, 2);
    const subAgents: unknown = Reflect.get(entry, 3);
    if (typeof id !== "number" || typeof title !== "string" || typeof subAgents !== "number") {
      continue;
    }
    sessions.push({ id, title, look: isLookState(look) ? look : null, subAgents });
  }
  return sessions;
}

function isLookState(value: unknown): value is LookState {
  return LOOK_STATES.some((state) => state === value);
}
