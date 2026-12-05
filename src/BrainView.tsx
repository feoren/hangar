// The second brain's views (ADR 0040), loaded on demand (App.tsx and BrainDockSection.tsx import
// this module lazily), so its code costs nothing while no brain shows:
// - `BrainPage`: the big view in the body, where the terminal or the home view stand otherwise,
//   with the project chooser, the search, docking and the way back;
// - `BrainMinimap`: the small copy docked in the sidebar, calm, without input of its own.
// Both read the graph from the backend (`project_brain`) and the live part from what the window
// already has: the sessions, their states, their running sub-agents and the files their agents
// changed (local claims).

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { api, errorText } from "./api";
import {
  brainCounts,
  folderOf,
  parseBrainGraph,
  parseCssColor,
  searchNeurons,
  type BrainGraph,
} from "./brain";
import {
  coresOf,
  freshTouches,
  neuronKeys,
  sameFolder,
  touchStamps,
  type BrainSession,
} from "./brainActivity";
import { BrainController, MAX_CORES, readPalette, type Hit } from "./brainController";
import type { BrainPlace } from "./brainDock";
import type { BrainLayout } from "./brainLayout";
import {
  endRead,
  failure,
  initialLoad,
  loadView,
  readOnceMore,
  startRead,
  type LoadState,
  type Outcome,
} from "./brainLoad";
import { brainMayMove, brainStillReason, MINI_FRAME_MS, type BrainMotion } from "./brainPulse";
import { BRAIN_SHAPES, SHAPE_NAMES, type BrainShape } from "./brainShape";
import { layoutShape } from "./brainShapes";
import { Pacer } from "./pacer";
import type { ClaimsSnapshot } from "./claims";
import { folderKeyOf } from "./fileTree";
import { useT } from "./i18n";
import { CloseIcon, DockLeftIcon } from "./icons";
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
}

type Loaded =
  | { kind: "loading" }
  | { kind: "ready"; graph: BrainGraph }
  /** `message` is the backend's words; `null` for an answer that is no graph. */
  | { kind: "failed"; message: string | null };

// ---------------------------------------------------------------------------------------------
// The graph, read once per folder and finished work, shared by the big view and the minimap

type Ready = { graph: BrainGraph };

/** Layouts per graph and shape: a shape is laid out once, however often the person switches. */
const layouts = new WeakMap<BrainGraph, Map<BrainShape, BrainLayout>>();

function layoutFor(graph: BrainGraph, shape: BrainShape): BrainLayout {
  let own = layouts.get(graph);
  if (own === undefined) {
    own = new Map();
    layouts.set(graph, own);
  }
  let layout = own.get(shape);
  if (layout === undefined) {
    // The same project always gets the same shape: the layout is seeded by its folder.
    layout = layoutShape(shape, graph.neurons, graph.synapses, graph.root);
    own.set(shape, layout);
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
 * the minimap; "still being read" is asked again once (brainLoad.ts).
 */
function loadBrain(folder: string, token: number): Promise<Outcome<Ready>> {
  const key = folderKeyOf(folder).key;
  const known = loads.get(key);
  if (known?.token === token) return known.promise;
  const promise = readOnceMore(() => readGraph(folder), pause);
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
// The scene on a canvas, for either view

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduced(listener: () => void): () => void {
  const query = window.matchMedia(REDUCED_QUERY);
  query.addEventListener("change", listener);
  return () => {
    query.removeEventListener("change", listener);
  };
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
  onClick: (hit: Hit) => void;
}

interface Scene {
  loaded: Loaded;
  ready: { graph: BrainGraph } | null;
  unavailable: boolean;
  still: ReturnType<typeof brainStillReason>;
  cores: readonly BrainSession[];
  controller: RefObject<BrainController | null>;
  /** Grows when the GPU gave a lost context back and the scene was built anew. */
  restored: number;
}

const NO_EVENTS: SceneEvents = {
  onHover: () => undefined,
  onHoverMove: () => undefined,
  onClick: () => undefined,
};

function useBrainScene(
  shared: Shared,
  refs: { host: RefObject<HTMLElement | null>; canvas: RefObject<HTMLCanvasElement | null> },
  options: { mini: boolean; events: SceneEvents },
): Scene {
  const { place, sessions, claims, finished, theme, shape } = shared;
  const controllerRef = useRef<BrainController | null>(null);
  const eventsRef = useRef(options.events);
  const [unavailable, setUnavailable] = useState(false);
  const [restored, setRestored] = useState(0);
  const [onScreen, setOnScreen] = useState(true);
  const subAgents = useSubAgentCounts();
  const powerSaving = usePowerSaving();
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

  // The scene: once per canvas (again after the GPU restored a lost context).
  const mini = options.mini;
  useEffect(() => {
    const canvas = refs.canvas.current;
    const host = refs.host.current;
    if (canvas === null || host === null) return;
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
        onLost: () => {
          setUnavailable(true);
        },
      },
      { mini },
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
    const seen = new IntersectionObserver((entries) => {
      setOnScreen(entries.some((entry) => entry.isIntersecting));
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
      paced?.cancel();
      seen.disconnect();
      controller.dispose();
      controllerRef.current = null;
    };
  }, [refs.canvas, refs.host, mini, restored]);

  // The graph and the theme's colors; the colors are read again when the theme switches. A new
  // graph or theme takes the shape at once; only a change of shape glides (the next effect). They
  // follow the graph itself, not the object around it, which is new on every render.
  const readyGraph = ready === null ? null : ready.graph;
  const shapeRef = useRef(shape);
  useEffect(() => {
    shapeRef.current = shape;
  });
  useEffect(() => {
    const controller = controllerRef.current;
    const host = refs.host.current;
    if (controller === null || host === null || readyGraph === null) return;
    controller.setGraph(
      readyGraph,
      layoutFor(readyGraph, shapeRef.current),
      readPalette(host, theme === "dark", parseCssColor),
      shapeRef.current,
    );
  }, [refs.host, readyGraph, theme, restored]);
  useEffect(() => {
    if (readyGraph === null) return;
    controllerRef.current?.setShape(shape, layoutFor(readyGraph, shape));
  }, [readyGraph, shape, restored]);

  // The sessions as cores, with the files their agents changed; a new change fires its neuron.
  const keys = useMemo(() => (ready === null ? null : neuronKeys(ready.graph)), [ready]);
  // The window re-renders often; the cores change only when one of these values does.
  const sessionsKey = JSON.stringify(
    own
      .slice(0, MAX_CORES)
      .map((session) => [session.id, session.title, session.look, subAgents.get(session.id) ?? 0]),
  );
  const cores = useMemo(() => parseSessionsKey(sessionsKey), [sessionsKey]);
  const stampsRef = useRef<{ graph: BrainGraph; stamps: Map<string, string> } | null>(null);
  useEffect(() => {
    const controller = controllerRef.current;
    if (controller === null || ready === null || keys === null) return;
    controller.setCores(coresOf(ready.graph, keys, cores, claims));
    const ids = new Set(cores.map((session) => session.id));
    const stamps = touchStamps(ready.graph, keys, claims, ids);
    // The first snapshot of a graph only sets the baseline: what changed before is no news, and
    // a graph read again numbers its neurons anew.
    const before = stampsRef.current;
    if (before !== null && before.graph === ready.graph) {
      controller.touch(freshTouches(before.stamps, stamps));
    }
    stampsRef.current = { graph: ready.graph, stamps };
  }, [ready, keys, cores, claims, restored]);

  const motion: BrainMotion = { reducedMotion, powerSaving, windowVisible, onScreen };
  const moving = brainMayMove(motion);
  useEffect(() => {
    controllerRef.current?.setMoving(moving);
  }, [moving, ready, restored]);

  return {
    loaded,
    ready,
    unavailable,
    still: onScreen && windowVisible ? brainStillReason(motion) : null,
    cores,
    controller: controllerRef,
    restored,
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
  docked: boolean;
  /** Docks the minimap in the sidebar, or takes it out again. */
  onDock: () => void;
  onClose: () => void;
  onActivate: (id: number) => void;
  onOpenFile: (sessionId: number, path: string) => void;
}

export function BrainPage(props: BrainPageProps) {
  const { place } = props;
  const t = useT();
  const id = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [hovered, setHovered] = useState<Hit | null>(null);
  const graphRef = useRef<BrainGraph | null>(null);
  const [queryFor, setQueryFor] = useState(place.cwd);
  // Another project starts without the last search.
  if (!sameFolder(queryFor, place.cwd)) {
    setQueryFor(place.cwd);
    setQuery("");
  }

  const openFile = (path: string) => {
    if (place.sessionId !== null) props.onOpenFile(place.sessionId, path);
  };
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
      if (hit.kind === "core") {
        props.onActivate(hit.sessionId);
        return;
      }
      const neuron = graphRef.current?.neurons[hit.index];
      if (neuron !== undefined && neuron.kind !== "dir") openFile(neuron.path);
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
  // After the scene's own effects, so a new graph (which clears the search) gets it again.
  const controller = scene.controller;
  useEffect(() => {
    controller.current?.setMatches(matches);
  }, [controller, matches, graph, scene.restored]);
  const counts = graph === null ? null : brainCounts(graph);
  const openFirst = () => {
    if (graph === null || matches === null) return;
    const first = matches.find((index) => graph.neurons[index]?.kind !== "dir");
    const neuron = first === undefined ? undefined : graph.neurons[first];
    if (neuron !== undefined) openFile(neuron.path);
  };
  const dockLabel = props.docked ? t("brain.undock") : t("brain.dock");

  return (
    <section className="brain-page" aria-labelledby={`${id}-title`}>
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
        <div className="brain-tools">
          <span className="brain-count" role="status">
            {matches === null
              ? ""
              : matches.length === 0
                ? t("brain.noMatches")
                : t("brain.matches", { count: matches.length })}
          </span>
          <input
            className="text-input brain-search"
            type="search"
            placeholder={t("brain.search")}
            aria-label={t("brain.search")}
            value={query}
            spellCheck={false}
            disabled={graph === null}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") openFirst();
              if (event.key === "Escape" && query !== "") {
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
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
      <div className="brain-stage" ref={hostRef}>
        <canvas
          ref={canvasRef}
          className="brain-canvas"
          role="img"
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
        <HoverCard
          cardRef={cardRef}
          hit={hovered}
          graph={graph}
          sessions={scene.cores}
          canOpen={place.sessionId !== null}
          connections={(index) => scene.controller.current?.connections(index) ?? 0}
        />
        <StageNotice loaded={scene.loaded} unavailable={scene.unavailable} />
      </div>
      {counts !== null && !scene.unavailable && (
        <p className="brain-caption">
          <span>
            {t("brain.counts", { files: counts.files, notes: counts.notes, links: counts.links })}
            {graph?.truncated === true ? ` ${t("brain.truncated")}` : ""}
          </span>
          <span className="brain-hint">
            {scene.still === "reducedMotion"
              ? t("brain.stillReduced")
              : scene.still === "powerSaving"
                ? t("brain.stillPower")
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

function HoverCard({
  cardRef,
  hit,
  graph,
  sessions,
  canOpen,
  connections,
}: {
  cardRef: RefObject<HTMLDivElement | null>;
  hit: Hit | null;
  graph: BrainGraph | null;
  sessions: readonly BrainSession[];
  canOpen: boolean;
  connections: (index: number) => number;
}) {
  const t = useT();
  let title = "";
  let detail = "";
  let action = "";
  if (hit?.kind === "core") {
    const session = sessions.find((entry) => entry.id === hit.sessionId);
    title = session?.title ?? "";
    detail =
      session !== undefined && session.subAgents > 0
        ? t("brain.subAgents", { count: session.subAgents })
        : t("brain.kind.session");
    action = t("brain.toSession");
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
      action = neuron.kind === "dir" || !canOpen ? "" : t("brain.open");
    }
  }
  return (
    <div ref={cardRef} className="brain-card" aria-hidden="true" style={{ visibility: "hidden" }}>
      {title !== "" && (
        <>
          <strong className="brain-card-title">{title}</strong>
          <span className="brain-card-detail">{detail}</span>
          {action !== "" && <span className="brain-card-action">{action}</span>}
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
