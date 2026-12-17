// Reading the second brain's graph again without losing the picture (ADR 0040). The backend reads
// one folder at a time and answers a second request for the same folder with "still being read";
// that answer is asked again for a while, every BUSY_RETRY_MS. While a folder is read again the
// last graph stays on screen, and a failure only shows while there is no graph at all. Pure (the
// reading and the waiting come in from outside), tested in brainLoad.test.ts.

/**
 * The backend's words for a folder that is being read right now (`BrainError::Busy` in
 * src-tauri/src/brain.rs); its errors reach the window as text only.
 */
export const BUSY_MESSAGE = "The brain of this folder is still being read";

/** How long to wait before asking again after "still being read". */
export const BUSY_RETRY_MS = 800;
/** How often: the earlier read of a large folder may take many seconds (half a minute in all). */
export const BUSY_RETRIES = 38;

/** One answer of the backend, checked. */
export type Outcome<G> =
  | { kind: "ready"; value: G }
  | { kind: "busy" }
  /** `message` is the backend's words; `null` for an answer that is no graph. */
  | { kind: "failed"; message: string | null };

/** An error's text as an outcome: "still being read" is its own kind. */
export function failure<G>(message: string | null): Outcome<G> {
  return message !== null && message.includes(BUSY_MESSAGE)
    ? { kind: "busy" }
    : { kind: "failed", message };
}

/** Reads, and again after a pause while the folder is still being read for an earlier request. */
export async function readWhenFree<G>(
  read: () => Promise<Outcome<G>>,
  wait: (ms: number) => Promise<void>,
): Promise<Outcome<G>> {
  let outcome = await read();
  for (let retry = 0; retry < BUSY_RETRIES && outcome.kind === "busy"; retry += 1) {
    await wait(BUSY_RETRY_MS);
    outcome = await read();
  }
  return outcome;
}

/** What a view knows about its folder's graph. */
export interface LoadState<G> {
  folder: string;
  /** The last graph read for this folder; it stays while the folder is read again. */
  shown: G | null;
  /** A read is under way. */
  loading: boolean;
  /** Why the last read gave no graph; only shown while `shown` is `null`. */
  failure: Outcome<G> | null;
}

export function initialLoad<G>(folder: string): LoadState<G> {
  return { folder, shown: null, loading: true, failure: null };
}

/** A read starts: another folder starts empty, the same folder keeps its graph. */
export function startRead<G>(state: LoadState<G>, folder: string): LoadState<G> {
  if (state.folder !== folder) return initialLoad(folder);
  return { ...state, loading: true };
}

/** A read ended; an answer for a folder no longer shown changes nothing. */
export function endRead<G>(state: LoadState<G>, folder: string, outcome: Outcome<G>): LoadState<G> {
  if (state.folder !== folder) return state;
  if (outcome.kind === "ready") {
    return { folder, shown: outcome.value, loading: false, failure: null };
  }
  return { ...state, loading: false, failure: outcome };
}

/** What the view shows: the graph if there is one, else the reading, else why it failed. */
export type LoadView<G> =
  { kind: "ready"; value: G } | { kind: "loading" } | { kind: "failed"; message: string | null };

export function loadView<G>(state: LoadState<G>): LoadView<G> {
  if (state.shown !== null) return { kind: "ready", value: state.shown };
  if (state.loading || state.failure === null) return { kind: "loading" };
  if (state.failure.kind === "busy") return { kind: "failed", message: BUSY_MESSAGE };
  if (state.failure.kind === "failed") return { kind: "failed", message: state.failure.message };
  return { kind: "loading" };
}
