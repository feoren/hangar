import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { api, errorText, type NoteFolder } from "./api";
import { writeClipboard } from "./clipboard";
import { folderName } from "./folders";
import { formatShortTime, relativeTime } from "./format";
import { useT, type MessageKey } from "./i18n";
import { EVERY_LANGUAGE } from "./i18n/everyLanguage";
import {
  AlertIcon,
  ChevronIcon,
  CloseIcon,
  EyeIcon,
  LockIcon,
  MoreIcon,
  PlusIcon,
  SearchIcon,
  SendIcon,
  TaskIcon,
} from "./icons";
import type { MarkdownEditor } from "./markdownEditor";
import { NoteEditor } from "./NoteEditor";
import { noteDragStep, type NoteDrag, type NoteDragInput, type NoteDragState } from "./noteDrag";
import { EMPTY_VERSION, SaveCoordinator, type NoteRef as SaveRef } from "./noteSaves";
import {
  byLastChange,
  cleanTitle,
  folderId,
  isUntitled,
  MAX_NOTE_BYTES,
  mayReplaceEditor,
  noteKey,
  parseNoteDelete,
  parseNoteRename,
  parseNotes,
  parseNoteText,
  parseSearchHits,
  parseTrash,
  sameFolder,
  sameNote,
  titleFromText,
  untitledTitle,
  oldKeyQuestion,
  hasOldKey,
  mayHaveOldKey,
  withOldKeys,
  type OldKeys,
  type NoteFolderInfo,
  type OldKeyAction,
  type NoteRef,
  type SearchHit,
  type TrashItem,
} from "./notes";
import {
  companionLook,
  markOpenInSeen,
  newNoteDestination,
  noteAppFailure,
  openInSeen,
  opensInHangarNote,
  OWN_MODE,
  rowTarget,
  type NotesMode,
} from "./notesMode";
import { sendableText } from "./panelBridge";
import {
  effectiveSide,
  listedFolders,
  loadNotesSide,
  newNoteTarget,
  onSide,
  saveNotesSide,
  sideCounts,
  sideFolders,
  sideOf,
  sideSwitchShown,
  type NotesSide,
} from "./notesSide";
import {
  DEFAULT_SCOPE,
  effectiveScope,
  mixesScopes,
  newNoteFolder,
  projectFolder,
  sameScope,
  scopeFolders,
  scopeForFolder,
  type NotesScope,
} from "./notesScope";
import { SharedNotesDialog, type SharedDialogMode } from "./SharedNotesDialog";
import {
  asksTeam,
  isShared,
  parseSharedStatus,
  parseTeamNotes,
  sharedFolder,
  sharedHints,
  sharedLine,
  sharedTeamLine,
  sharedWritable,
  teamProjectName,
  type SharedAction,
  type SharedStatus,
  type TeamNotes,
} from "./sharedNotes";
import {
  appendCapture,
  checklistProgress,
  noteExcerpt,
  wordCount,
  type ChecklistProgress,
} from "./noteText";
import { PopupMenu, type PopupItem } from "./PopupMenu";
import { currentPlatform, revealLabelKey } from "./platform";
import { formatShortcut, noteRowKey, SHORTCUT_LABELS, type FocusZone } from "./shortcuts";
import { useClock } from "./useClock";
import { utf8Length } from "./workspace";

/** A request from outside the panel; a new `token` means a new request. */
export type NotesRequest =
  | { token: number; kind: "quick" }
  | { token: number; kind: "focus" }
  | { token: number; kind: "capture"; text: string; source: string }
  | { token: number; kind: "openFolder"; folder: NoteFolder }
  /** A note quick access found by its text: it opens, with the editor focused. */
  | { token: number; kind: "openNote"; folder: NoteFolder; id: string };

/** What the window needs from the panel for F6. */
export interface NotesHandle {
  /** Zone inside the panel that has the focus, `null` if none. */
  zone: () => FocusZone | null;
  /** Zones the panel offers right now (the editor only while a note is open). */
  zones: () => FocusZone[];
  focusZone: (zone: FocusZone) => void;
  /** The side the list shows: on the Shared side Ctrl+Shift+N makes a shared note here. */
  side: () => NotesSide;
}

export interface SendTarget {
  id: number;
  title: string;
}

interface Props {
  /** UI language, for times and word counts. */
  language: string;
  /** Folder of the active session, `null` without a session. */
  sessionFolder: NoteFolder | null;
  folders: readonly NoteFolderInfo[];
  /** Running sessions that can receive text. */
  sessions: readonly SendTarget[];
  activeSessionId: number | null;
  request: NotesRequest | null;
  /** Goes up when notes changed elsewhere (the other window): reload. */
  refreshToken: number;
  /** Names of the signed-in person's projects by id, for the shared notes' team lines. */
  projectNames: ReadonlyMap<string, string>;
  /** Grows with every team change: the shared notes' state may have changed (a key arrived). */
  teamRevision: number;
  handle: React.RefObject<NotesHandle | null>;
  onSend: (text: string, sessionId: number | null) => void;
  /** Notes of `folder` were created, changed, renamed or deleted. */
  onChanged: (folder: NoteFolder) => void;
  /** Escape: back to the terminal (or close, where the panel lies over it). */
  onEscape: () => void;
  /**
   * Whether a note is open; `false` again when the panel goes. The main window sends a terminal
   * capture into the open note, else to Hangar Note (ADR 0027).
   */
  onNoteOpen?: (open: boolean) => void;
  /** Hangar Note's mode for this window (notesMode.ts, ADR 0037); `own` when left out. */
  mode?: NotesMode;
  /**
   * A row dragged onto a terminal pane. Without it rows do not drag (the detached window has no
   * panes), as the Files tab's rows.
   */
  onDragNote?: (drag: NoteDrag) => void;
  /** "Change" on the toast that notes now open in Hangar Note: opens the setting. */
  onOpenSettings?: () => void;
  /** Hangar Note answered that it is gone: the window asks for its status again. */
  onNoteAppGone?: () => void;
}

/**
 * The line under the toolbar while a note goes to Hangar Note (ADR 0037, "Start states"):
 * `opening` until Hangar's window loses the focus, `slow` after SLOW_START_MS without that,
 * `gone` and `invalid` after the note opened here instead, `failed` with a retry.
 */
type NoteAppLine =
  | { kind: "opening"; key: string; editHere: () => void }
  | { kind: "slow"; key: string; editHere: () => void }
  | { kind: "gone" }
  | { kind: "invalid" }
  | { kind: "failed"; retry: () => void; editHere: () => void };

/** A row of the list: a note with what the list shows of it. */
type RowNote = NoteRef & { excerpt: string; progress: ChecklistProgress | null };

/** The panel's menus; a row's menus name the row by its `noteKey`. */
type Menu =
  | { kind: "more" | "send" | "list"; x: number; y: number }
  | { kind: "row" | "rowSend"; key: string; x: number; y: number };

/** After this long without Hangar's window losing the focus, the panel says Hangar Note is slow. */
const SLOW_START_MS = 8000;

const SAVE_DELAY_MS = 500;
/** Word count, progress and preview follow the text after a short pause. */
const STATS_DELAY_MS = 250;
const SEARCH_DELAY_MS = 200;
const TOAST_MS = 6000;
/** The button of a Shared group line, by its one action. */
const ACTION_LABELS: Record<SharedAction, MessageKey> = {
  turnOn: "sharedNotes.turnOn",
  teamOn: "sharedNotes.turnOn",
  unlock: "sharedNotes.unlock",
  link: "sharedNotes.link",
};
/** Rows of the list whose excerpt is read; the rest show the title only. */
const DETAIL_LIMIT = 60;

/** "Note" in every language: a title created in another language also counts as new. */
const UNTITLED_BASES = Object.values(EVERY_LANGUAGE).map((texts) => texts["notes.untitled"]);

// Remembered while Hangar runs, so closing and reopening the panel finds things as they were.
let lastScope: NotesScope = DEFAULT_SCOPE;
let lastOpen: { folder: NoteFolder; id: string } | null = null;

/** A deleted note is not opened again next time. Event handlers only, never during render. */
function forgetLastOpen() {
  lastOpen = null;
}
/**
 * Newest request handled. Module-wide: the panel mounts again each time it opens, while the
 * window keeps its last request; tokens only grow, so an old one is never handled twice.
 */
let handledToken = 0;
/** Notes shown as preview. */
const previewNotes = new Set<string>();
/** Notes Hangar created in this run: their title follows the first line until you rename them. */
const autoTitled = new Set<string>();
/** Excerpt and progress per note, for the list; valid while `updatedAt` stays the same. */
const details = new Map<
  string,
  { updatedAt: number | null; excerpt: string; progress: ChecklistProgress }
>();

/** Pending saves of all notes panels, e.g. before quitting. */
const flushers = new Set<() => Promise<void>>();

/**
 * Every note's saving, outside the panel (noteSaves.ts, ADR 0025): one slot per note, its own
 * retries, and the copies when nobody is left to ask. Exported for the tests, which start each
 * case with an empty one.
 */
export const noteSaves = new SaveCoordinator({
  write: (folder, id, text, expected) => api.writeNote(folder, id, text, expected),
  create: (folder, title) => api.createNote(folder, title),
  remove: (folder, id, expected) => api.deleteNote(folder, id, expected),
  givenUp: (reason) => api.noteSaveGivenUp(reason),
});

/** How long leaving a note waits for its last save before it goes on alone. */
const LEAVE_WAIT_MS = 1500;

export async function flushNotes(): Promise<void> {
  await Promise.all([...flushers].map((flush) => flush()));
  await noteSaves.drainAll();
}

/** The note in the editor. `id === null`: a new quick note that exists only once you type. */
interface Current {
  folder: NoteFolder;
  id: string | null;
  title: string;
}

interface Stats {
  words: number;
  progress: ChecklistProgress;
  /** Title the note gets on leaving (auto title), `null` if it keeps its own. */
  autoTitle: string | null;
  /** Nothing to send yet. */
  empty: boolean;
}

type View = "list" | "note" | "trash";

interface Toast {
  message: string;
  action?: { label: string; run: () => void };
}

interface TrashRow extends TrashItem {
  folder: NoteFolder;
}

/**
 * A save the backend refused because the note changed elsewhere meanwhile (Hangar Note, ADR
 * 0025), as the window shows it; the text waits in `noteSaves` until the person answers.
 * `version`: the one on disk now, `null` when the note was deleted there.
 */
interface Conflict {
  folder: NoteFolder;
  id: string;
  title: string;
  version: string | null;
}

/**
 * Notes in the right panel and in the detached window: a list of notes (scope chips, search) and
 * the Markdown editor of one note. Saving is automatic, shortly after the last input and on
 * leaving a note.
 */
export function NotesPanel(props: Props) {
  const { language, sessionFolder, folders, sessions, request, refreshToken } = props;
  const { projectNames, teamRevision } = props;
  const t = useT();
  const now = useClock(30_000);
  const sharedHeadId = useId();
  const sideName = useId();
  const root = useRef<HTMLDivElement>(null);
  const [scope, setScopeState] = useState<NotesScope>(lastScope);
  const [chosenSide, setChosenSide] = useState<NotesSide>(loadNotesSide);
  const [view, setView] = useState<View>(lastOpen ? "note" : "list");
  const [list, setList] = useState<NoteRef[]>([]);
  const [listedKey, setListedKey] = useState<string | null>(null);
  // Only re-renders the rows once their excerpts arrive (they live in `details`).
  const [, setDetailTick] = useState(0);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  const [trash, setTrash] = useState<TrashRow[] | null>(null);
  const [current, setCurrent] = useState<Current | null>(null);
  const [text, setText] = useState("");
  const [loadKey, setLoadKey] = useState("");
  const [stats, setStats] = useState<Stats>({
    words: 0,
    progress: { done: 0, total: 0 },
    autoTitle: null,
    empty: true,
  });
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [selected, setSelected] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  /** The row's own button or its "More" button a row menu was opened from. */
  const rowMenuAnchor = useRef<HTMLElement | null>(null);
  const [noteAppLine, setNoteAppLine] = useState<NoteAppLine | null>(null);
  /** The row whose note was opened last (here or in Hangar Note), drawn as selected. */
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const rowHintId = useId();
  const mode = props.mode ?? OWN_MODE;
  const look = companionLook(mode);
  const {
    startDrag,
    justDropped,
    ghost: dragGhost,
    ghostRef: dragGhostRef,
  } = useNoteDrag(props.onDragNote);
  const [toast, setToast] = useState<Toast | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflictState] = useState<Conflict | null>(null);
  const conflictRef = useRef<Conflict | null>(null);
  const setConflict = useCallback((next: Conflict | null) => {
    conflictRef.current = next;
    setConflictState(next);
  }, []);
  /** Grows with every input, so a reread that started before it cannot replace it. */
  const edits = useRef(0);
  const [announcement, setAnnouncement] = useState("");
  /** Old team key status by `noteKey`: notes with an old key show as of uncertain origin. */
  const [oldKeys, setOldKeys] = useState<OldKeys>(() => new Map());
  /** An action on a note with an old key that waits for "anyway" (send, move to this computer). */
  const [sendCheck, setSendCheck] = useState<{ note: string; action: OldKeyAction } | null>(null);
  const sendCheckCancel = useRef<HTMLButtonElement>(null);
  const oldKeysRef = useRef(oldKeys);
  useEffect(() => {
    oldKeysRef.current = oldKeys;
  });
  /** Shared group of the shown project; `null` while unknown or without a project. */
  /** `team`: the team the shared notes belong to or would be shared with, `null` for none. */
  const [shared, setShared] = useState<{
    project: string;
    status: SharedStatus;
    team: TeamNotes | null;
  } | null>(null);
  const [sharedDialog, setSharedDialog] = useState<{
    mode: SharedDialogMode;
    folder: NoteFolder;
  } | null>(null);
  /** "Link this folder" is on its way; its error stays next to the button until the next try. */
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<{ project: string; message: string } | null>(null);

  const currentRef = useRef<Current | null>(null);
  const textRef = useRef("");
  /** Load key whose content is in the editor; input before that belongs to the old note. */
  const editorKey = useRef<string | null>(null);
  const loadKeyRef = useRef("");
  const loadCounter = useRef(0);
  const saveTimer = useRef<number | null>(null);
  const statsTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const creating = useRef<Promise<void> | null>(null);
  const generation = useRef(0);
  const editor = useRef<MarkdownEditor | null>(null);
  const focusEditorOnLoad = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const sendMenuButton = useRef<HTMLButtonElement>(null);
  const listMoreButton = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const onChangedRef = useRef(props.onChanged);
  /** `newTarget`: a quick note goes where a new note goes, else to the private notes. */
  const contextRef = useRef<{
    sessionFolder: NoteFolder | null;
    folders: readonly NoteFolderInfo[];
    newTarget: NoteFolder;
    privateTarget: NoteFolder;
  }>({
    sessionFolder,
    folders,
    newTarget: newNoteFolder(lastScope, sessionFolder),
    privateTarget: newNoteFolder(lastScope, sessionFolder),
  });
  const loadSharedRef = useRef<() => void>(() => undefined);
  const sharedBusy = useRef(false);
  const sharedAgain = useRef(false);
  /** Counts unlocked status answers; the list reloads on each (files may have changed). */
  const [sharedTick, setSharedTick] = useState(0);
  /** Counts the list reads, so only the newest one is shown. */
  const listReads = useRef(0);

  const noteOpen = view === "note" && current !== null;
  const onNoteOpenRef = useRef(props.onNoteOpen);
  useEffect(() => {
    onNoteOpenRef.current = props.onNoteOpen;
  });
  useEffect(() => {
    onNoteOpenRef.current?.(noteOpen);
  }, [noteOpen]);
  useEffect(
    () => () => {
      onNoteOpenRef.current?.(false);
    },
    [],
  );

  useEffect(() => {
    onChangedRef.current = (folder: NoteFolder) => {
      props.onChanged(folder);
      if (isShared(folder)) loadSharedRef.current();
    };
  });

  // Hangar Note is offered only while it is installed (ADR 0026); the window asks its status and
  // hands the panel the mode (ADR 0037).
  const noteApp = look;

  // "Opening" lasts until Hangar's window loses the focus to Hangar Note; after SLOW_START_MS
  // without that the line says so and offers Hangar's editor.
  useEffect(() => {
    if (noteAppLine?.kind !== "opening") return;
    const line = noteAppLine;
    const timer = window.setTimeout(() => {
      setNoteAppLine((shown) =>
        shown === line ? { kind: "slow", key: line.key, editHere: line.editHere } : shown,
      );
    }, SLOW_START_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [noteAppLine]);
  const waiting = noteAppLine?.kind === "opening" || noteAppLine?.kind === "slow";
  useEffect(() => {
    if (!waiting) return;
    const away = () => {
      setNoteAppLine((shown) =>
        shown?.kind === "opening" || shown?.kind === "slow" ? null : shown,
      );
    };
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("blur", away);
    };
  }, [waiting]);

  const shownScope = effectiveScope(scope, sessionFolder);
  const project = projectFolder(scope, sessionFolder);
  const projectId = project === null ? null : folderId(project);
  const sharedStatus = shared !== null && shared.project === projectId ? shared.status : null;
  const sharedTeam = shared !== null && shared.project === projectId ? shared.team : null;
  const writable = sharedWritable(sharedStatus);
  /** The open shared note can be read but not saved: the team's notes key is being renewed. */
  const paused =
    current !== null &&
    isShared(current.folder) &&
    sharedStatus?.state === "unlocked" &&
    sharedStatus.renewing;
  const sharedPath =
    project !== null && sharedStatus?.state === "unlocked" ? project.path : undefined;
  const listFolders = useMemo(
    () =>
      listedFolders(
        scopeFolders(scope, sessionFolder, folders),
        sharedPath === undefined ? null : sharedFolder({ path: sharedPath }),
      ),
    [scope, sessionFolder, folders, sharedPath],
  );
  /** The shown project's shared notes while they can be read, else `null`. */
  const sharedTarget = listFolders.find(isShared) ?? null;
  const privateFolders = listFolders.filter((folder) => !isShared(folder));
  const switchShown = sideSwitchShown(projectId !== null, sharedStatus);
  const side = effectiveSide(chosenSide, projectId !== null, sharedStatus);
  const privateTarget = newNoteFolder(scope, sessionFolder);
  /** Where a new note goes; `null` on a Shared side that is locked, off or paused (key renewal). */
  const newTarget = newNoteTarget(side, privateTarget, writable ? sharedTarget : null);

  useEffect(() => {
    contextRef.current = {
      sessionFolder,
      folders,
      newTarget: newTarget ?? privateTarget,
      privateTarget,
    };
  });
  const listKey = listFolders.map(folderId).join("|");
  const mixed = mixesScopes(scope, sessionFolder);
  const preview = current?.id != null && previewNotes.has(noteKey({ ...current, id: current.id }));
  const general = t("notes.general");

  const setScope = (next: NotesScope) => {
    lastScope = next;
    setScopeState(next);
  };

  const setSide = (next: NotesSide) => {
    saveNotesSide(next);
    setChosenSide(next);
  };

  const showToast = useCallback((next: Toast) => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    setToast(next);
    setAnnouncement(next.message);
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = null;
      setToast(null);
    }, TOAST_MS);
  }, []);

  /** Asks the backend for the Shared group's state; it resolves conflicted notes on the way. */
  const loadShared = useCallback(() => {
    if (project === null || projectId === null) {
      setShared(null);
      return;
    }
    // One status call at a time: each runs git and may resolve conflicts, and focus events come
    // in bursts. A call asked for meanwhile runs once afterwards, for the then shown project.
    if (sharedBusy.current) {
      sharedAgain.current = true;
      return;
    }
    sharedBusy.current = true;
    api
      .sharedNotesStatus(project, t("sharedNotes.otherVersion"), t("notes.untitled"))
      .then(async (value) => {
        const status = parseSharedStatus(value);
        if (status === null) return;
        // Status and team arrive together, so a team line never flashes the solo setup first.
        const team = asksTeam(status)
          ? await api
              .sharedNotesTeam(project)
              .then(parseTeamNotes)
              .catch(() => null)
          : null;
        setShared({ project: projectId, status, team });
        if (status.state === "unlocked") {
          // A pull or a resolved conflict may have changed the files: list them again.
          setSharedTick((tick) => tick + 1);
          const first = status.resolved[0];
          if (first) showToast({ message: t("sharedNotes.resolved", { title: first.title }) });
        }
      })
      .catch(() => {
        // Without an answer the panel shows the private notes as before.
        setShared({ project: projectId, status: { state: "unavailable" }, team: null });
      })
      .finally(() => {
        sharedBusy.current = false;
        if (sharedAgain.current) {
          sharedAgain.current = false;
          loadSharedRef.current();
        }
      });
    // `project` is rebuilt every render; its id says when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, t, showToast]);

  useEffect(() => {
    loadSharedRef.current = loadShared;
  }, [loadShared]);

  // Read again on focus, on notes changed elsewhere and on every team change (a key arrived, a
  // member left, the clone was linked): each may change the state.
  useEffect(() => {
    void Promise.resolve().then(loadShared);
    window.addEventListener("focus", loadShared);
    return () => {
      window.removeEventListener("focus", loadShared);
    };
  }, [loadShared, refreshToken, teamRevision]);

  /** The title a kept copy of `title` gets. */
  const copyTitleOf = useCallback(
    (title: string) =>
      cleanTitle(t("notes.myVersion", { title: title === "" ? t("notes.untitled") : title })) ??
      t("notes.untitled"),
    [t],
  );

  /** The open note, `null` without one or while it is a quick note not made yet. */
  const openRef = (): SaveRef | null => {
    const open = currentRef.current;
    return open?.id != null ? { folder: open.folder, id: open.id } : null;
  };

  /** Writes the open note's waiting text now, without the pause after typing. */
  const flush = useCallback(() => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const open = currentRef.current;
    if (open?.id != null) noteSaves.flush({ folder: open.folder, id: open.id });
  }, []);

  /**
   * Writes the open note now and waits briefly for it, before something reads its file. `false`
   * while its text is still not on disk (the other app holds the notes, or a conflict waits).
   */
  const saveNow = useCallback(async (): Promise<boolean> => {
    flush();
    const open = openRef();
    return open === null || (await noteSaves.drain(open, LEAVE_WAIT_MS));
  }, [flush]);

  // What the saves report: errors, conflicts of the open note, copies kept, a note replaced.
  useEffect(
    () =>
      noteSaves.subscribe((event) => {
        const open = currentRef.current;
        const isOpen =
          open?.id != null && sameNote({ folder: open.folder, id: open.id }, event.note);
        const key = noteKey(event.note);
        switch (event.kind) {
          case "saved":
            details.delete(key);
            if (isOpen && conflictRef.current !== null) setConflict(null);
            // A real write uses the newest key and ends the mark; the list says whether it did.
            if (hasOldKey(oldKeysRef.current, key)) {
              void api
                .listNotes(event.note.folder)
                .then((listed) => {
                  const info = parseNotes(listed).find((n) => n.id === event.note.id);
                  setOldKeys((known) => withOldKeys(known, [[key, info?.oldKey === true]]));
                })
                .catch(() => undefined);
            }
            return;
          case "conflict":
            if (isOpen) {
              setConflict({ ...event.note, title: open.title, version: event.version });
            }
            return;
          case "failed":
            setError(t("notes.saveFailed", { error: errorText(event.error) }));
            return;
          case "copied":
            if (isOpen) setConflict(null);
            onChangedRef.current(event.copy.folder);
            showToast({ message: t("notes.keptCopy", { title: event.title }) });
            return;
          case "replaced":
            if (isOpen) {
              const moved: Current = { ...event.by, title: event.title ?? open.title };
              currentRef.current = moved;
              setCurrent(moved);
              lastOpen = event.by;
              setConflict(null);
            }
            onChangedRef.current(event.note.folder);
            return;
          case "givenUp":
            return;
        }
      }),
    [t, showToast, setConflict],
  );

  /** Creates the quick note in the backend as soon as it has content. */
  const ensureCreated = useCallback(async () => {
    if (creating.current) {
      await creating.current;
      return;
    }
    const note = currentRef.current;
    if (!note || note.id !== null || textRef.current.trim() === "") return;
    const work = (async () => {
      try {
        const existing = parseNotes(await api.listNotes(note.folder)).map((n) => n.title);
        const title = untitledTitle(t("notes.untitled"), existing);
        const id = await api.createNote(note.folder, title);
        if (typeof id !== "string") return;
        autoTitled.add(noteKey({ folder: note.folder, id }));
        const created: Current = { folder: note.folder, id, title };
        // The panel may already show another note; then the new one is only saved.
        if (currentRef.current === note) {
          currentRef.current = created;
          setCurrent(created);
          lastOpen = { folder: note.folder, id };
        }
        // Made just now and empty: the first write expects it empty, so text Hangar Note or a
        // sync put there meanwhile meets the typed text as a conflict instead of being replaced.
        const ref = { folder: note.folder, id };
        const read = { version: EMPTY_VERSION, text: "", title, copyTitle: copyTitleOf(title) };
        noteSaves.open(ref, read);
        noteSaves.put(ref, textRef.current, title, copyTitleOf(title));
        noteSaves.flush(ref);
        onChangedRef.current(note.folder);
      } catch (e) {
        setError(errorText(e));
      }
    })();
    creating.current = work;
    await work;
    creating.current = null;
  }, [t, copyTitleOf]);

  /** A note without a title of its own gets one from its first line; its text is on disk. */
  const titleOpenNote = useCallback(async (note: Current, ref: SaveRef, version: string | null) => {
    if (!autoTitled.has(noteKey(ref)) && !isUntitled(note.title, UNTITLED_BASES)) return;
    const title = titleFromText(textRef.current);
    if (title === null || title === note.title) return;
    const answer = parseNoteRename(await api.renameNote(note.folder, ref.id, title, version));
    // Written elsewhere meanwhile (Hangar Note): it keeps its title.
    if (answer?.kind === "changed") return;
    noteSaves.rebase(ref, version, answer?.version ?? null);
    if (currentRef.current === note) {
      const renamed = { ...note, title };
      currentRef.current = renamed;
      setCurrent(renamed);
    }
    onChangedRef.current(note.folder);
  }, []);

  /**
   * The focus left the panel while the note stays open: saved now, titled from its first line.
   * The note keeps its save slot, so later input still expects the version read last, and a
   * conflict waits for the person.
   */
  const settle = useCallback(async () => {
    await (creating.current ?? Promise.resolve());
    const saved = await saveNow();
    const note = currentRef.current;
    const ref = openRef();
    if (!saved || note === null || ref === null) return;
    try {
      await titleOpenNote(note, ref, noteSaves.version(ref));
    } catch {
      // The note keeps its title; leaving it tries again.
    }
  }, [saveNow, titleOpenNote]);

  /**
   * Leaving the open note: its last save is awaited briefly, then what still waits goes on
   * alone in `noteSaves` (a failure keeps trying, an unanswered conflict is kept as a copy). Once
   * the note is on disk, a new note gets its title from the first line, and one that ended up
   * empty is dropped.
   */
  const leave = useCallback(async () => {
    await (creating.current ?? Promise.resolve());
    flush();
    const note = currentRef.current;
    if (!note || note.id === null) return;
    const ref = { folder: note.folder, id: note.id };
    const done = await noteSaves.drain(ref, LEAVE_WAIT_MS);
    const version = noteSaves.version(ref);
    const clean = noteSaves.release(ref);
    if (conflictRef.current !== null && sameNote(conflictRef.current, ref)) setConflict(null);
    // Still being saved, or kept as a copy: no title from its text, no dropping it.
    if (!done || !clean) return;
    const key = noteKey(ref);
    try {
      if (textRef.current.trim() === "" && autoTitled.has(key)) {
        const answer = parseNoteDelete(await api.deleteNote(note.folder, note.id, version));
        // Written elsewhere meanwhile (Hangar Note): it stays, with that text.
        if (answer === "changed") return;
        autoTitled.delete(key);
        if (lastOpen && sameNote(lastOpen, ref)) lastOpen = null;
        onChangedRef.current(note.folder);
        return;
      }
      await titleOpenNote(note, ref, version);
    } catch {
      // The note keeps its title; the next leave tries again.
    }
  }, [flush, setConflict, titleOpenNote]);

  useEffect(() => {
    const flushAll = () => leave();
    flushers.add(flushAll);
    return () => {
      flushers.delete(flushAll);
      void flushAll();
      for (const timer of [saveTimer, statsTimer, toastTimer]) {
        if (timer.current !== null) window.clearTimeout(timer.current);
      }
    };
  }, [leave]);

  const computeStats = useCallback(
    (content: string, note: Current | null) => {
      const auto =
        note !== null &&
        (note.id === null ||
          autoTitled.has(noteKey({ folder: note.folder, id: note.id })) ||
          isUntitled(note.title, UNTITLED_BASES));
      setStats({
        words: wordCount(content, language),
        progress: checklistProgress(content),
        autoTitle: auto ? titleFromText(content) : null,
        empty: content.trim() === "",
      });
    },
    [language],
  );

  /** Puts `content` into the editor for `note`. */
  const show = useCallback(
    (note: Current | null, content: string, focus: boolean) => {
      currentRef.current = note;
      textRef.current = content;
      setCurrent(note);
      setText(content);
      setRenaming(false);
      // A send question belongs to the note it was asked for; coming back must not show it again.
      setSendCheck(null);
      setSelected(false);
      setPreviewHtml(null);
      computeStats(content, note);
      loadCounter.current += 1;
      const key = String(loadCounter.current);
      loadKeyRef.current = key;
      setLoadKey(key);
      focusEditorOnLoad.current = focus;
      lastOpen = note?.id != null ? { folder: note.folder, id: note.id } : null;
    },
    [computeStats],
  );

  const openNote = useCallback(
    async (ref: { folder: NoteFolder; id: string }, focus: boolean) => {
      generation.current += 1;
      const mine = generation.current;
      const open = currentRef.current;
      if (!(open?.id != null && sameNote({ folder: open.folder, id: open.id }, ref))) {
        await leave();
      } else {
        flush();
      }
      if (mine !== generation.current) return;
      if (noteSaves.held(ref) && open?.id != null && sameNote({ ...open, id: open.id }, ref)) {
        // Its conflict is still open: the editor keeps the person's text.
        setView("note");
        return;
      }
      try {
        const [content, notes] = await Promise.all([
          api.readNote(ref.folder, ref.id),
          api.listNotes(ref.folder),
        ]);
        if (mine !== generation.current) return;
        const info = parseNotes(notes).find((note) => note.id === ref.id);
        setOldKeys((known) => withOldKeys(known, [[noteKey(ref), info?.oldKey === true]]));
        const read = parseNoteText(content);
        const title = info?.title ?? "";
        // Text of this note still being saved (left earlier) wins over the older disk text.
        const waiting = noteSaves.open(ref, {
          version: read?.version ?? null,
          text: read?.content ?? "",
          title,
          copyTitle: copyTitleOf(title),
        });
        show({ folder: ref.folder, id: ref.id, title }, waiting ?? read?.content ?? "", focus);
        // Left with an open conflict that is still being kept as a copy: the question shows again.
        const held = noteSaves.conflictOf(ref);
        if (held !== undefined) setConflict({ ...ref, title, version: held });
        setView("note");
      } catch (e) {
        if (mine === generation.current) setError(errorText(e));
      }
    },
    [flush, leave, show, copyTitleOf, setConflict],
  );

  /** A new quick note in `folder`; it is created once it has content. */
  const startDraft = useCallback(
    async (folder: NoteFolder, focus: boolean, content = "") => {
      generation.current += 1;
      const mine = generation.current;
      await leave();
      if (mine !== generation.current) return;
      show({ folder, id: null, title: "" }, content, focus);
      setView("note");
      if (content !== "") await ensureCreated();
    },
    [ensureCreated, leave, show],
  );

  const reloadList = useCallback(async () => {
    const shown = listFolders;
    const key = listKey;
    listReads.current += 1;
    const mine = listReads.current;
    try {
      const lists = await Promise.all(
        shown.map(async (folder) =>
          parseNotes(await api.listNotes(folder)).map((note) => {
            const ref: NoteRef = {
              folder,
              id: note.id,
              title: note.title,
              updatedAt: note.updatedAt,
            };
            return { ref, oldKey: note.oldKey };
          }),
        ),
      );
      // An older answer that arrives late must not replace a newer one.
      if (mine !== listReads.current) return;
      const listed = lists.flat();
      setList(byLastChange(listed.map((entry) => entry.ref)));
      setOldKeys((known) =>
        withOldKeys(
          known,
          listed.map((entry) => [noteKey(entry.ref), entry.oldKey] as const),
        ),
      );
      setListedKey(key);
    } catch (e) {
      if (mine === listReads.current) setError(errorText(e));
    }
  }, [listFolders, listKey]);

  // The list follows the scope, the scopes known to the backend and changes from elsewhere.
  useEffect(() => {
    void Promise.resolve().then(reloadList);
  }, [reloadList, refreshToken, sharedTick]);

  // Excerpt and progress for the rows, read in the background a few at a time.
  useEffect(() => {
    const run = { cancelled: false };
    // A function: the check after each await must read the flag again.
    const stopped = () => run.cancelled;
    const missing = list.slice(0, DETAIL_LIMIT).filter((note) => {
      const known = details.get(noteKey(note));
      return !known || known.updatedAt !== note.updatedAt;
    });
    if (missing.length === 0) return;
    const work = async () => {
      for (let index = 0; index < missing.length && !stopped(); index += 4) {
        await Promise.all(
          missing.slice(index, index + 4).map(async (note) => {
            try {
              const content =
                parseNoteText(await api.readNote(note.folder, note.id))?.content ?? "";
              details.set(noteKey(note), {
                updatedAt: note.updatedAt,
                excerpt: noteExcerpt(content, note.title),
                progress: checklistProgress(content),
              });
            } catch {
              // The row shows its title only.
            }
          }),
        );
        if (!stopped()) setDetailTick((tick) => tick + 1);
      }
    };
    void work();
    return () => {
      run.cancelled = true;
    };
  }, [list]);

  // Back from elsewhere, or changed outside Hangar (Hangar Note): the open note reloads from disk
  // if it changed there. Never over input that is not saved yet, nor over an open conflict.
  useEffect(() => {
    const reread = () => {
      const note = currentRef.current;
      if (note?.id == null) return;
      const id = note.id;
      const ref = { folder: note.folder, id };
      const before = edits.current;
      const idle = () =>
        currentRef.current === note &&
        mayReplaceEditor({
          pending: noteSaves.pending(ref),
          conflict: noteSaves.held(ref) || conflictRef.current !== null,
          creating: creating.current !== null,
          typedSince: edits.current !== before,
          text: textRef.current,
          saved: noteSaves.onDisk(ref),
        });
      if (!idle()) return;
      api
        .readNote(note.folder, id)
        .then((value) => {
          const read = parseNoteText(value);
          if (read === null || !idle()) return;
          const known = noteSaves.version(ref);
          noteSaves.reread(ref, read.version, read.content);
          if (read.version !== null && read.version === known) return;
          if (read.content === textRef.current) return;
          show(note, read.content, false);
        })
        .catch(() => undefined);
    };
    window.addEventListener("focus", reread);
    if (refreshToken > 0) reread();
    return () => {
      window.removeEventListener("focus", reread);
    };
  }, [refreshToken, show]);

  // The note open last time comes back when the panel opens again, unless the panel opened for
  // something else (quick note, terminal output, another project). Once per mount: React's
  // strict mode runs effects twice in development, a second restore would win over the request.
  const restoreChecked = useRef(false);
  useEffect(() => {
    if (restoreChecked.current) return;
    restoreChecked.current = true;
    const open = lastOpen;
    const pending = request !== null && request.token > handledToken;
    const other = pending && request.kind !== "focus";
    if (open && !other) void Promise.resolve().then(() => openNote(open, pending));
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Search across all notes, shortly after the last keystroke.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === "") return;
    let current = true;
    const timer = window.setTimeout(() => {
      api
        .searchNotes(trimmed)
        .then((value) => {
          if (current) setHits({ query: trimmed, hits: parseSearchHits(value) });
        })
        .catch((e: unknown) => {
          if (current) setError(errorText(e));
        });
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query, refreshToken]);

  const focusList = useCallback(() => {
    if (view === "note") backButton.current?.focus();
    else searchInput.current?.focus();
  }, [view]);

  const focusEditor = useCallback(() => {
    if (preview) {
      root.current?.querySelector<HTMLElement>(".note-preview")?.focus();
      return;
    }
    if (editor.current) editor.current.focus();
    else focusEditorOnLoad.current = true;
  }, [preview]);

  useImperativeHandle(props.handle, () => ({
    zone: () => {
      const active = document.activeElement;
      if (!active || !root.current?.contains(active)) return null;
      return active.closest(".note-editor, .note-preview") ? "editor" : "list";
    },
    zones: () => (view === "note" ? ["list", "editor"] : ["list"]),
    focusZone: (zone) => {
      if (zone === "editor") focusEditor();
      else focusList();
    },
    side: () => side,
  }));

  // Requests: quick note, focus, add terminal output, show a project's notes.
  useEffect(() => {
    if (!request || request.token <= handledToken) return;
    handledToken = request.token;
    const { sessionFolder: session, newTarget, privateTarget: privateFolder } = contextRef.current;
    // After the commit: the steps below change state of their own.
    void Promise.resolve().then(() => {
      switch (request.kind) {
        case "quick":
          setQuery("");
          void startDraft(newTarget, true);
          return;
        case "focus":
          if (view === "note") focusEditor();
          else focusList();
          return;
        case "openNote":
          setQuery("");
          void openNote({ folder: request.folder, id: request.id }, true);
          return;
        case "openFolder": {
          const next = scopeForFolder(request.folder, session);
          setScope(next);
          setQuery("");
          void leave().then(() => {
            show(null, "", false);
            setView("list");
            requestAnimationFrame(() => searchInput.current?.focus());
          });
          return;
        }
        case "capture": {
          const stamp = formatShortTime(new Date(), language);
          const open = currentRef.current;
          if (view === "note" && open) {
            const next = appendCapture(textRef.current, request.text, stamp, request.source);
            if (editor.current && editorKey.current === loadKeyRef.current) {
              editor.current.setText(next);
            } else {
              textRef.current = next;
            }
            if (open.id === null) void ensureCreated();
            setAnnouncement(
              t("notes.captured", { title: open.title === "" ? t("notes.quickNote") : open.title }),
            );
            return;
          }
          // Terminal output may hold secrets: it never lands in the shared notes on its own.
          const content = appendCapture("", request.text, stamp, request.source);
          void startDraft(privateFolder, false, content).then(() => {
            setAnnouncement(t("notes.capturedNew"));
          });
          return;
        }
      }
    });
  }, [
    request,
    view,
    language,
    t,
    startDraft,
    openNote,
    leave,
    show,
    ensureCreated,
    focusEditor,
    focusList,
  ]);

  // Preview: rendered from the text, again after each pause while typing.
  useEffect(() => {
    if (!preview) return;
    let live = true;
    import("./markdownPreview")
      .then(({ renderMarkdown }) => {
        if (live) setPreviewHtml(renderMarkdown(textRef.current));
      })
      .catch(() => {
        if (live) setError(t("notes.editorFailed"));
      });
    return () => {
      live = false;
    };
  }, [preview, loadKey, stats, t]);

  // The preview was drawn again: the checkbox just clicked keeps the focus.
  const refocusTask = useRef<number | null>(null);
  useEffect(() => {
    const line = refocusTask.current;
    if (line === null || previewHtml === null) return;
    refocusTask.current = null;
    root.current
      ?.querySelector<HTMLInputElement>(`.note-preview input[data-line="${String(line)}"]`)
      ?.focus();
  }, [previewHtml]);

  const onEditorChange = (next: string) => {
    // Input before the editor shows the new note belongs to the old one, which is already saved.
    if (editorKey.current !== loadKeyRef.current) return;
    const note = currentRef.current;
    if (!note) return;
    textRef.current = next;
    edits.current += 1;
    if (statsTimer.current !== null) window.clearTimeout(statsTimer.current);
    statsTimer.current = window.setTimeout(() => {
      statsTimer.current = null;
      computeStats(textRef.current, currentRef.current);
    }, STATS_DELAY_MS);
    if (note.id === null) {
      void ensureCreated();
      return;
    }
    if (utf8Length(next) > MAX_NOTE_BYTES) {
      setError(t("notes.tooLarge"));
      return;
    }
    // Only this note's slot: input here never touches another note's save.
    const ref = { folder: note.folder, id: note.id };
    noteSaves.put(ref, next, note.title, copyTitleOf(note.title));
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      noteSaves.flush(ref);
    }, SAVE_DELAY_MS);
  };

  const onEditorLoaded = (key: string) => {
    editorKey.current = key;
    if (focusEditorOnLoad.current && key === loadKeyRef.current) {
      focusEditorOnLoad.current = false;
      editor.current?.focus();
    }
  };

  // The editor may load after the note: focus it once it is there.
  useEffect(() => {
    if (view !== "note" || !focusEditorOnLoad.current) return;
    if (editor.current && editorKey.current === loadKey) {
      focusEditorOnLoad.current = false;
      if (preview) root.current?.querySelector<HTMLElement>(".note-preview")?.focus();
      else editor.current.focus();
    }
  }, [view, loadKey, preview]);

  const backToList = async (focusRow: boolean) => {
    const note = currentRef.current;
    generation.current += 1;
    setNoteAppLine(null);
    await leave();
    show(null, "", false);
    // Back on the side the note belongs to, so its row is there to take the focus.
    if (note !== null && switchShown) setSide(sideOf(note.folder));
    setView("list");
    await reloadList();
    requestAnimationFrame(() => {
      const row =
        note?.id != null ? rows.current.get(noteKey({ ...note, id: note.id })) : undefined;
      if (focusRow && row) row.focus();
      else if (focusRow) searchInput.current?.focus();
    });
  };

  /** The first click that opens a note in Hangar Note says so once per machine. */
  const introduceNoteApp = () => {
    if (openInSeen()) return;
    markOpenInSeen();
    const change = props.onOpenSettings;
    showToast({
      message: t("notes.nowInHangarNote"),
      ...(change === undefined
        ? {}
        : {
            action: {
              label: t("notes.change"),
              run: () => {
                setToast(null);
                change();
              },
            },
          }),
    });
  };

  /**
   * Hands a note to Hangar Note (`call`), its pending text saved first, with the start states of
   * ADR 0037: gone or invalid open it here (`editHere`) and say why, a failed start offers a retry.
   */
  const toNoteApp = (
    call: () => Promise<unknown>,
    key: string,
    editHere: () => void,
    introduce: boolean,
  ) => {
    const attempt = async () => {
      setError(null);
      setNoteAppLine({ kind: "opening", key, editHere });
      // Hangar Note reads the file: the text typed here goes to disk first.
      if (!(await saveNow())) {
        setNoteAppLine(null);
        setError(t("notes.stillSaving"));
        return;
      }
      try {
        await call();
        if (introduce) introduceNoteApp();
      } catch (e) {
        switch (noteAppFailure(e)) {
          case "gone":
            props.onNoteAppGone?.();
            setNoteAppLine({ kind: "gone" });
            editHere();
            return;
          case "invalid":
            setNoteAppLine({ kind: "invalid" });
            editHere();
            return;
          case "failed":
            setNoteAppLine({
              kind: "failed",
              retry: () => {
                void attempt();
              },
              editHere,
            });
            return;
          case "other":
            setNoteAppLine(null);
            setError(errorText(e));
            return;
        }
      }
    };
    void attempt();
  };

  /** The note of a row in Hangar's editor. */
  const editRow = (note: { folder: NoteFolder; id: string }) => {
    setActiveRow(noteKey(note));
    setQuery("");
    void openNote(note, true);
  };

  /** The note of a row in Hangar Note. */
  const openRowInNoteApp = (note: { folder: NoteFolder; id: string }, introduce: boolean) => {
    const key = noteKey(note);
    setActiveRow(key);
    toNoteApp(
      () => api.hangarNoteOpen(note.folder, note.id),
      key,
      () => {
        editRow(note);
      },
      introduce,
    );
  };

  /** Click, Enter or Space (`primary`), Shift+Enter (`secondary`) on a row. */
  const openRow = (note: { folder: NoteFolder; id: string }, which: "primary" | "secondary") => {
    if (rowTarget(mode, isShared(note.folder), which) === "hangarNote") {
      openRowInNoteApp(note, which === "primary");
    } else {
      editRow(note);
    }
  };

  const newNote = () => {
    if (newTarget === null) return;
    setQuery("");
    if (newNoteDestination(mode, side) === "hangarNote") {
      const folder = privateTarget;
      toNoteApp(
        () => api.hangarNoteNew(folder),
        "new",
        () => {
          void startDraft(folder, true);
        },
        false,
      );
      return;
    }
    void startDraft(newTarget, true);
  };

  /**
   * The text of a row's note as it is sent, cleaned (`sendableText`); `null` when empty. The open
   * note's text is the editor's, saved first; another note is read from disk.
   */
  const rowText = async (note: { folder: NoteFolder; id: string }): Promise<string | null> => {
    const open = openRef();
    let raw: string;
    if (open !== null && sameNote(open, note)) {
      await saveNow();
      raw = textRef.current;
    } else {
      raw = parseNoteText(await api.readNote(note.folder, note.id))?.content ?? "";
    }
    const clean = sendableText(raw).replace(/\s+$/, "");
    return clean === "" ? null : clean;
  };

  /**
   * "Send to" from a row: pasted like the editor's Send button, never with Enter. A shared note
   * with an old team key opens in the editor and asks there first (`oldKeyQuestion`). A shared
   * note whose key is not known yet (a search hit) is looked up first; unless its list says the
   * key is current, it asks as well (fail closed).
   */
  const sendRow = (note: { folder: NoteFolder; id: string }, sessionId: number | null) => {
    const key = noteKey(note);
    const askFirst = () => {
      setActiveRow(key);
      void openNote(note, true).then(() => {
        setSendCheck({ note: key, action: { kind: "send", sessionId } });
      });
    };
    const mayBeOld: Promise<boolean> = mayHaveOldKey(oldKeys, key, isShared(note.folder))
      ? api.listNotes(note.folder).then(
          (listed) => {
            const old = parseNotes(listed).find((entry) => entry.id === note.id)?.oldKey;
            if (old !== undefined) setOldKeys((known) => withOldKeys(known, [[key, old]]));
            return old !== false;
          },
          () => true,
        )
      : Promise.resolve(false);
    mayBeOld
      .then(async (old) => {
        if (old) {
          askFirst();
          return;
        }
        const text = await rowText(note);
        if (text === null) return;
        const target = sessions.find((s) => s.id === (sessionId ?? props.activeSessionId));
        props.onSend(text, target?.id ?? sessionId);
        setAnnouncement(t("notes.sent", { session: target?.title ?? "" }));
      })
      .catch((e: unknown) => {
        setError(errorText(e));
      });
  };

  /** "Copy as Markdown" from a row: the note's text as it is stored. */
  const copyRow = (note: { folder: NoteFolder; id: string }) => {
    const open = openRef();
    const read =
      open !== null && sameNote(open, note)
        ? saveNow().then(() => textRef.current)
        : api.readNote(note.folder, note.id).then((value) => parseNoteText(value)?.content ?? "");
    read
      .then((text) => writeClipboard(text))
      .then(() => {
        showToast({ message: t("notes.copied") });
      })
      .catch((e: unknown) => {
        setError(errorText(e));
      });
  };

  const commitRename = async (value: string) => {
    setRenaming(false);
    const note = currentRef.current;
    if (note?.id == null) return;
    const id = note.id;
    if (value.trim() === note.title) return;
    const title = cleanTitle(value);
    if (title === null) {
      setError(t("notes.invalidTitle"));
      return;
    }
    try {
      // A shared note's title lives in its file: its text goes first, then the rename expects
      // the version that left, so neither replaces the other (ADR 0036).
      const ref = { folder: note.folder, id };
      await saveNow();
      const version = noteSaves.version(ref);
      const answer = parseNoteRename(await api.renameNote(note.folder, id, title, version));
      if (answer?.kind === "changed") {
        setError(t("notes.renameChanged"));
        return;
      }
      noteSaves.rebase(ref, version, answer?.version ?? null);
      autoTitled.delete(noteKey({ folder: note.folder, id }));
      setOldKeys((known) => withOldKeys(known, [[noteKey({ folder: note.folder, id }), false]]));
      const renamed = { ...note, title };
      currentRef.current = renamed;
      setCurrent(renamed);
      computeStats(textRef.current, renamed);
      props.onChanged(note.folder);
      if (isShared(note.folder)) loadShared();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const restore = async (folder: NoteFolder, id: string, title: string) => {
    try {
      const restored = await api.restoreNote(folder, id);
      if (typeof restored !== "string") return;
      props.onChanged(folder);
      if (isShared(folder)) loadShared();
      showToast({ message: t("notes.restored", { title }) });
      return restored;
    } catch (e) {
      setError(errorText(e));
      return undefined;
    }
  };

  const deleteCurrent = async () => {
    const note = currentRef.current;
    if (!note) return;
    if (note.id === null) {
      show(null, "", false);
      setView("list");
      return;
    }
    const id = note.id;
    const title = note.title;
    try {
      // Deleting is the person's answer to an open conflict as well: the note goes to the
      // trash, and nothing of it is saved any more.
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      noteSaves.drop({ folder: note.folder, id });
      if (
        conflictRef.current !== null &&
        sameNote(conflictRef.current, { folder: note.folder, id })
      )
        setConflict(null);
      await api.deleteNote(note.folder, id);
      autoTitled.delete(noteKey({ folder: note.folder, id }));
      details.delete(noteKey({ folder: note.folder, id }));
      forgetLastOpen();
      show(null, "", false);
      setView("list");
      props.onChanged(note.folder);
      if (isShared(note.folder)) loadShared();
      await reloadList();
      showToast({
        message: t("notes.deleted", { title }),
        action: {
          label: t("notes.undo"),
          run: () => {
            setToast(null);
            void restore(note.folder, id, title).then((restored) => {
              if (restored !== undefined)
                void openNote({ folder: note.folder, id: restored }, true);
            });
          },
        },
      });
      requestAnimationFrame(() => searchInput.current?.focus());
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** One answer to a conflict at a time: a double click must not save or copy twice. */
  const answering = useRef(false);
  const answerOnce = (answer: () => Promise<void>) => {
    if (answering.current) return;
    answering.current = true;
    // Quitting waits for an answer still saving, like for the saves themselves.
    const run = answer().finally(() => {
      answering.current = false;
    });
    noteSaves.track(run);
  };

  /** "Reload": the version on disk replaces the person's text; deleted there, the note closes. */
  const takeTheirs = async () => {
    const held = conflictRef.current;
    if (held === null) return;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    noteSaves.takeTheirs(held);
    setConflict(null);
    if (held.version === null) {
      noteSaves.release(held);
      forgetLastOpen();
      show(null, "", false);
      setView("list");
      await reloadList();
      return;
    }
    await openNote({ folder: held.folder, id: held.id }, true);
  };

  /**
   * "Keep my version": the editor's newest text over the version on disk, or, for a note deleted
   * elsewhere, into a note made for it once (`noteSaves` reuses it on a second try).
   */
  const keepMine = async () => {
    const held = conflictRef.current;
    if (held === null) return;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const open = openRef();
    if (open !== null && sameNote(open, held)) {
      noteSaves.put(held, textRef.current, held.title, copyTitleOf(held.title));
    }
    await noteSaves.keepMine(held);
    if (!noteSaves.held(held)) props.onChanged(held.folder);
  };

  const openTrash = async () => {
    setView("trash");
    setTrash(null);
    try {
      const lists = await Promise.all(
        sideFolders(side, privateFolders, sharedTarget).map(async (folder) =>
          parseTrash(await api.listTrash(folder)).map((item): TrashRow => ({ ...item, folder })),
        ),
      );
      setTrash(lists.flat().sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0)));
    } catch (e) {
      setError(errorText(e));
      setTrash([]);
    }
    requestAnimationFrame(() => backButton.current?.focus());
  };

  const currentKey =
    current?.id != null ? noteKey({ folder: current.folder, id: current.id }) : null;
  /** The open note has an old team key: its text may come from someone who left the team. */
  const currentOld = currentKey !== null && hasOldKey(oldKeys, currentKey);
  /** The open conflict, while it is about the open note. */
  const shownConflict =
    conflict !== null && current?.id != null && sameNote({ ...current, id: current.id }, conflict)
      ? conflict
      : null;
  /** The send question, while it is about the open note (another note drops it). */
  const askingSend = sendCheck !== null && sendCheck.note === currentKey ? sendCheck : null;

  // The question takes the keyboard, as the paste question does: Enter cannot send unseen.
  useEffect(() => {
    if (askingSend !== null) sendCheckCancel.current?.focus();
  }, [askingSend]);

  const sendNow = (sessionId: number | null) => {
    const selection = editor.current?.selection() ?? "";
    const raw = selection !== "" && !preview ? selection : textRef.current;
    const clean = sendableText(raw).replace(/\s+$/, "");
    if (clean === "") return;
    const target = sessions.find((s) => s.id === (sessionId ?? props.activeSessionId));
    props.onSend(clean, target?.id ?? sessionId);
    setAnnouncement(t("notes.sent", { session: target?.title ?? "" }));
  };

  const defaultTarget =
    sessions.find((session) => session.id === props.activeSessionId) ?? sessions[0];
  const sendLabel = !defaultTarget
    ? t("notes.sendNone")
    : selected && !preview
      ? t("notes.sendSelectionTo", { session: defaultTarget.title })
      : t("notes.sendTo", { session: defaultTarget.title });

  const togglePreview = () => {
    const note = currentRef.current;
    if (note?.id == null) return;
    const key = noteKey({ folder: note.folder, id: note.id });
    if (previewNotes.has(key)) previewNotes.delete(key);
    else previewNotes.add(key);
    // A render with the new state; the editor stays mounted underneath.
    setStats((value) => ({ ...value }));
  };

  /**
   * Click on a checkbox in the preview: the editor changes "[ ]" in the text. A click, not a
   * change event: React reports changes only for inputs it rendered itself, and Space on a
   * focused checkbox clicks it too.
   */
  const onPreviewClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.classList.contains("md-task")) return;
    const line = Number(target.dataset["line"]);
    if (!Number.isInteger(line)) return;
    if (paused) {
      // The box must not look ticked when the note cannot change.
      event.preventDefault();
      return;
    }
    editor.current?.toggleTask(line);
    refocusTask.current = line;
    computeStats(textRef.current, currentRef.current);
  };

  const scopeChips: { scope: NotesScope; label: string; title: string }[] = [
    ...(sessionFolder !== null && sessionFolder.path !== null
      ? [
          {
            scope: { kind: "project" } as const,
            label: t("notes.scopeProject"),
            title: t("notes.scopeProjectTip", {
              folder: folderName(sessionFolder.path),
              path: sessionFolder.path,
            }),
          },
        ]
      : []),
    { scope: { kind: "all" }, label: t("notes.scopeAll"), title: t("notes.scopeAllTip") },
    { scope: { kind: "general" }, label: general, title: t("notes.scopeGeneralTip") },
  ];
  if (shownScope.kind === "folder" && shownScope.folder.path !== null) {
    scopeChips.push({
      scope: shownScope,
      label: folderName(shownScope.folder.path),
      title: shownScope.folder.path,
    });
  }

  const projectLabel = (folder: NoteFolder) =>
    folder.path === null ? general : folderName(folder.path);
  const searching = query.trim() !== "";
  const shownHits = searching && hits?.query === query.trim() ? hits.hits : null;
  const listed = listedKey === listKey;
  const scopeName =
    shownScope.kind === "project" && sessionFolder?.path != null
      ? folderName(sessionFolder.path)
      : shownScope.kind === "folder" && shownScope.folder.path !== null
        ? folderName(shownScope.folder.path)
        : null;

  /** Moves the open note between this computer and the shared notes of its project. */
  const moveCurrent = async (to: NoteFolder) => {
    const note = currentRef.current;
    if (note?.id == null) return;
    const from = note.folder;
    const id = note.id;
    try {
      // Moving copies the file on disk and drops what still waits: never before it is saved.
      if (!(await saveNow())) {
        setError(t("notes.stillSaving"));
        return;
      }
      const moved = await api.moveNote(from, id, to);
      if (typeof moved !== "string") return;
      noteSaves.drop({ folder: from, id });
      autoTitled.delete(noteKey({ folder: from, id }));
      details.delete(noteKey({ folder: from, id }));
      props.onChanged(from);
      props.onChanged(to);
      loadShared();
      showToast({ message: t("sharedNotes.moved", { title: note.title }) });
      await openNote({ folder: to, id: moved }, false);
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** Whether `action` on the open note must wait for "anyway" (`oldKeyQuestion`); then it is asked. */
  const asked = (action: OldKeyAction): boolean => {
    if (currentKey === null || oldKeyQuestion(currentOld, action) === null) return false;
    setSendCheck({ note: currentKey, action });
    return true;
  };

  /** "Send to": for a note with an old key only after "Send anyway". */
  const send = (sessionId: number | null) => {
    if (!asked({ kind: "send", sessionId })) sendNow(sessionId);
  };

  /** "Move to this computer": for a note with an old key only after "Move anyway". */
  const moveChecked = (to: NoteFolder) => {
    if (!asked({ kind: "move", to })) void moveCurrent(to);
  };

  const answerSendCheck = (yes: boolean) => {
    const question = askingSend;
    setSendCheck(null);
    if (!yes || question === null) return;
    if (question.action.kind === "send") sendNow(question.action.sessionId);
    else void moveCurrent(question.action.to);
  };
  const askedQuestion = askingSend === null ? null : oldKeyQuestion(true, askingSend.action);

  const moveItems: PopupItem[] =
    current?.id == null || current.folder.path === null
      ? []
      : isShared(current.folder)
        ? [
            {
              type: "action",
              key: "move-local",
              label: t("sharedNotes.moveToLocal"),
              run: () => {
                moveChecked({ path: current.folder.path });
              },
            },
          ]
        : writable &&
            sharedPath !== undefined &&
            project !== null &&
            sameFolder(current.folder, project)
          ? [
              {
                type: "action",
                key: "move-shared",
                label: t("sharedNotes.moveToShared"),
                run: () => void moveCurrent(sharedFolder(project)),
              },
            ]
          : [];

  const moreItems: PopupItem[] =
    current?.id == null
      ? []
      : [
          ...(paused
            ? []
            : [
                {
                  type: "action" as const,
                  key: "rename",
                  label: t("notes.rename"),
                  shortcut: "F2",
                  run: () => {
                    setRenaming(true);
                  },
                },
              ]),
          {
            type: "action",
            key: "copy",
            label: t("notes.copyMarkdown"),
            run: () => {
              flush();
              writeClipboard(textRef.current)
                .then(() => {
                  showToast({ message: t("notes.copied") });
                })
                .catch((e: unknown) => {
                  setError(errorText(e));
                });
            },
          },
          {
            type: "action",
            key: "export",
            label: t("notes.export"),
            run: () => {
              const note = currentRef.current;
              if (note?.id == null) return;
              const id = note.id;
              // The export is the file on disk: only once the text is saved.
              void saveNow()
                .then(async (saved) => {
                  if (!saved) {
                    setError(t("notes.stillSaving"));
                    return;
                  }
                  const path = await api.exportNote(note.folder, id);
                  if (typeof path === "string")
                    showToast({ message: t("notes.exported", { path }) });
                })
                .catch((e: unknown) => {
                  setError(errorText(e));
                });
            },
          },
          ...moveItems,
          ...(isShared(current.folder)
            ? []
            : [
                {
                  type: "action" as const,
                  key: "reveal",
                  label: t(revealLabelKey(currentPlatform())),
                  run: () => {
                    const note = currentRef.current;
                    if (note?.id == null) return;
                    const id = note.id;
                    void saveNow()
                      .then(() => api.revealNote(note.folder, id))
                      .catch((e: unknown) => {
                        setError(errorText(e));
                      });
                  },
                },
                ...(noteApp
                  ? [
                      {
                        type: "action" as const,
                        key: "hangar-note",
                        label: t("hangarNote.open"),
                        run: () => {
                          const note = currentRef.current;
                          if (note?.id == null) return;
                          const id = note.id;
                          // Hangar Note reads the file: the text typed here goes to disk first.
                          void saveNow()
                            .then(async (saved) => {
                              if (!saved) {
                                setError(t("notes.stillSaving"));
                                return;
                              }
                              await api.hangarNoteOpen(note.folder, id);
                            })
                            .catch((e: unknown) => {
                              setError(errorText(e));
                            });
                        },
                      },
                    ]
                  : []),
              ]),
          { type: "separator", key: "sep" },
          {
            type: "action",
            key: "delete",
            label: t("notes.delete"),
            run: () => void deleteCurrent(),
          },
        ];

  const listMoreItems: PopupItem[] = [
    { type: "action", key: "trash", label: t("notes.trash"), run: () => void openTrash() },
    // Shared notes live in the repository, not in a notes folder of their own to open.
    ...(side === "private"
      ? [
          {
            type: "action" as const,
            key: "folder",
            label: t("notes.openFolder"),
            title: privateTarget.path ?? general,
            run: () => {
              api.revealNotesFolder(privateTarget).catch((e: unknown) => {
                setError(errorText(e));
              });
            },
          },
          ...(noteApp
            ? [
                {
                  type: "action" as const,
                  key: "hangar-note",
                  label: t("hangarNote.open"),
                  run: () => {
                    // The open note's text goes to disk first, so Hangar Note lists it as typed.
                    void saveNow()
                      .then(() => api.hangarNoteOpen(privateTarget, null))
                      .catch((e: unknown) => {
                        setError(errorText(e));
                      });
                  },
                },
              ]
            : []),
        ]
      : []),
  ];

  const sendItems: PopupItem[] = sessions.map((session) => ({
    type: "action",
    key: `send-${String(session.id)}`,
    label: session.title,
    current: session.id === defaultTarget?.id,
    run: () => {
      send(session.id);
    },
  }));

  const openMenu = (kind: "more" | "send" | "list", button: HTMLElement | null) => {
    if (!button) return;
    const rect = button.getBoundingClientRect();
    setMenu((open) => (open?.kind === kind ? null : { kind, x: rect.left, y: rect.bottom + 4 }));
  };

  /**
   * A row's menu at `at` (a right click), else below `anchor`. Setting, not toggling: the Context
   * Menu key and Shift+F10 also fire the browser's `contextmenu` event.
   */
  const openRowMenu = (
    kind: "row" | "rowSend",
    key: string,
    anchor: HTMLElement,
    at: { x: number; y: number } | null,
  ) => {
    rowMenuAnchor.current = anchor;
    const rect = anchor.getBoundingClientRect();
    setMenu({ kind, key, x: at?.x ?? rect.left, y: at?.y ?? rect.bottom + 4 });
  };

  /** The row buttons in the order they show. */
  const orderedRows = () =>
    [...rows.current.values()]
      .filter((row) => row.isConnected)
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

  /** Moves the focus `step` rows from row `index` (-1: the search field above the list). */
  const moveRowFocus = (index: number, step: 1 | -1) => {
    const next = orderedRows()[index + step];
    if (next) next.focus();
    else if (index + step < 0) searchInput.current?.focus();
  };

  const onRowKey = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
    note: RowNote,
  ) => {
    const action = noteRowKey(event);
    switch (action) {
      case null:
        return;
      case "up":
      case "down":
        event.preventDefault();
        moveRowFocus(index, action === "down" ? 1 : -1);
        return;
      case "first":
      case "last": {
        event.preventDefault();
        const ordered = orderedRows();
        (action === "first" ? ordered[0] : ordered[ordered.length - 1])?.focus();
        return;
      }
      case "primary":
        // The button's own activation clicks it, which opens the note once.
        return;
      case "secondary":
        event.preventDefault();
        openRow(note, "secondary");
        return;
      case "menu":
        if (!look) return;
        event.preventDefault();
        openRowMenu("row", noteKey(note), event.currentTarget, null);
        return;
    }
  };

  const rowsShown: RowNote[] =
    shownHits !== null
      ? shownHits.map((hit) => ({
          ...hit,
          progress: details.get(noteKey(hit))?.progress ?? null,
        }))
      : list.map((note) => {
          const detail = details.get(noteKey(note));
          return { ...note, excerpt: detail?.excerpt ?? "", progress: detail?.progress ?? null };
        });

  // With the switch each side lists only its own notes, search hits included; without it the
  // list is as it always was (a shared hit of another project shows its lock).
  const splitBySide = switchShown || side === "shared";
  const sideRows = splitBySide ? onSide(rowsShown, side) : rowsShown;
  const counts = sideCounts(rowsShown);
  const sharedCounted = sharedStatus?.state === "unlocked";
  const groupLine = sharedStatus === null ? null : sharedLine(sharedStatus, sharedTeam);
  const teamLine = sharedStatus === null ? null : sharedTeamLine(sharedStatus, sharedTeam);
  const groupHints = sharedStatus === null ? [] : sharedHints(sharedStatus);
  /** The team's project as the texts name it. */
  const teamName = teamProjectName(
    sharedTeam,
    projectNames,
    project?.path == null ? "" : folderName(project.path),
  );

  /** "Link this folder": one click, no dialog; the answer is the new state. */
  const linkFolder = async () => {
    if (project === null || projectId === null || linking) return;
    setLinking(true);
    setLinkError(null);
    try {
      const status = parseSharedStatus(
        await api.sharedNotesLink(project, t("sharedNotes.otherVersion"), t("notes.untitled")),
      );
      if (status !== null) setShared({ project: projectId, status, team: sharedTeam });
      // The team's facts (linked) changed too.
      loadShared();
    } catch (e) {
      setLinkError({ project: projectId, message: errorText(e) });
    }
    setLinking(false);
  };
  const linkProblem = linkError?.project === projectId ? linkError.message : null;

  const runGroupAction = (action: SharedAction | "shareTeam") => {
    if (project === null) return;
    if (action === "link") {
      void linkFolder();
      return;
    }
    const mode: SharedDialogMode = action === "turnOn" ? "setup" : action;
    setSharedDialog({ mode, folder: project });
  };

  /** A pending key renewal is said before the notes; the other team lines follow them. */
  const teamLineFirst = teamLine?.text === "sharedNotes.renewing";
  const teamLineView = teamLine !== null && (
    <p className="notes-group-note muted">
      {teamLine.action === null ? (
        t(teamLine.text, { project: teamName })
      ) : (
        <button
          type="button"
          className="link-button notes-team-action"
          onClick={() => {
            if (teamLine.action !== null) runGroupAction(teamLine.action);
          }}
        >
          {t(teamLine.text, { project: teamName })}
        </button>
      )}
    </p>
  );
  const sideOptions: { value: NotesSide; label: string; title: string; count: number | null }[] = [
    {
      value: "private",
      label: t("notes.sidePrivate"),
      title: t("sharedNotes.local"),
      count: listed || searching ? counts.private : null,
    },
    {
      value: "shared",
      label: t("sharedNotes.group"),
      title: t("notes.sideSharedTip"),
      count: sharedCounted && (listed || searching) ? counts.shared : null,
    },
  ];

  const progressText = (progress: ChecklistProgress) =>
    t("notes.progress", { done: progress.done, total: progress.total });
  const shownTitle =
    current === null
      ? ""
      : current.id === null
        ? (stats.autoTitle ?? t("notes.quickNote"))
        : (stats.autoTitle ?? current.title);

  /** The row whose menu is open, while it is still listed. */
  const menuRow =
    menu?.kind === "row" || menu?.kind === "rowSend"
      ? rowsShown.find((note) => noteKey(note) === menu.key)
      : undefined;

  /**
   * The open row menu's entries (companion only): open, edit, send, copy; deleting stays in the
   * open note. Built as values during render, as the other menus are.
   */
  let rowItems: PopupItem[] = [];
  if (menuRow !== undefined && menu?.kind === "row") {
    const note = menuRow;
    const openItem: PopupItem[] = opensInHangarNote(mode, isShared(note.folder))
      ? [
          {
            type: "action",
            key: "open-note-app",
            label: t("hangarNote.open"),
            run: () => {
              openRowInNoteApp(note, false);
            },
          },
        ]
      : [];
    const editItem: PopupItem = {
      type: "action",
      key: "edit",
      label: t("notes.editInHangar"),
      shortcut: `${t("key.shift")}+Enter`,
      run: () => {
        editRow(note);
      },
    };
    const opens =
      mode.kind !== "own" && mode.openIn === "hangar"
        ? [editItem, ...openItem]
        : [...openItem, editItem];
    rowItems = [
      ...opens,
      { type: "separator", key: "sep" },
      {
        type: "action",
        key: "send",
        label: defaultTarget
          ? t("notes.sendTo", { session: defaultTarget.title })
          : t("notes.sendNone"),
        disabled: !defaultTarget,
        run: () => {
          sendRow(note, defaultTarget?.id ?? null);
        },
      },
      ...(sessions.length > 1
        ? [
            {
              type: "action" as const,
              key: "send-pick",
              label: t("notes.sendPick"),
              run: () => {
                const anchor = rowMenuAnchor.current;
                // After this menu closed, so the picker opens at the same row.
                requestAnimationFrame(() => {
                  if (anchor?.isConnected) openRowMenu("rowSend", noteKey(note), anchor, null);
                });
              },
            },
          ]
        : []),
      {
        type: "action",
        key: "copy",
        label: t("notes.copyMarkdown"),
        run: () => {
          copyRow(note);
        },
      },
    ];
  } else if (menuRow !== undefined && menu?.kind === "rowSend") {
    const note = menuRow;
    rowItems = sessions.map((session) => ({
      type: "action",
      key: `send-${String(session.id)}`,
      label: session.title,
      current: session.id === defaultTarget?.id,
      run: () => {
        sendRow(note, session.id);
      },
    }));
  }

  const renderRow = (note: RowNote, index: number) => {
    const key = noteKey(note);
    const time = note.updatedAt === null ? "" : relativeTime(note.updatedAt, now, language);
    const showProject = (mixed && side === "private") || searching;
    const progress = note.progress !== null && note.progress.total > 0 ? note.progress : null;
    // A note that may have an old team key does not drag: its question needs the note view.
    const draggable =
      props.onDragNote !== undefined && !mayHaveOldKey(oldKeys, key, isShared(note.folder));
    const opening =
      (noteAppLine?.kind === "opening" || noteAppLine?.kind === "slow") && noteAppLine.key === key;
    const className = [
      "note-row",
      look && activeRow === key ? "active" : "",
      opening ? "opening" : "",
    ]
      .filter(Boolean)
      .join(" ");
    // The head both looks share; Hangar Note's look adds the date at its end.
    const head = (
      <span className="note-row-head">
        {isShared(note.folder) && !splitBySide && (
          <span className="note-row-lock" title={t("sharedNotes.lockLabel")}>
            <LockIcon size={12} />
            <span className="sr-only">{t("sharedNotes.lockLabel")}</span>
          </span>
        )}
        <span className="note-row-title">{note.title}</span>
        {hasOldKey(oldKeys, key) && (
          <span className="note-row-old" title={t("sharedNotes.oldKeyLabel")}>
            <AlertIcon size={12} />
            <span className="sr-only">{t("sharedNotes.oldKeyLabel")}</span>
          </span>
        )}
        {progress !== null && (
          <span
            className={
              progress.done === progress.total ? "note-progress complete" : "note-progress"
            }
            title={progressText(progress)}
          >
            <TaskIcon size={12} />
            <span aria-hidden="true">
              {progress.done}/{progress.total}
            </span>
            <span className="sr-only">{progressText(progress)}</span>
          </span>
        )}
        {look && time !== "" && <span className="note-row-meta">{time}</span>}
      </span>
    );
    const menuOpen = (menu?.kind === "row" || menu?.kind === "rowSend") && menu.key === key;
    const button = (
      <button
        type="button"
        className={className}
        ref={(element) => {
          if (element) rows.current.set(key, element);
          else rows.current.delete(key);
        }}
        title={note.folder.path ?? general}
        aria-describedby={look ? rowHintId : undefined}
        aria-busy={opening || undefined}
        onClick={() => {
          // The click after a drop belongs to the drag.
          if (justDropped()) return;
          openRow(note, "primary");
        }}
        onKeyDown={(event) => {
          onRowKey(event, index, note);
        }}
        onPointerDown={
          draggable
            ? (event) => {
                startDrag(event, note.title, () => rowText(note));
              }
            : undefined
        }
        onContextMenu={
          look
            ? (event) => {
                event.preventDefault();
                // The Context Menu key fires it at 0,0: the menu then opens below the row.
                const pointer = event.clientX !== 0 || event.clientY !== 0;
                openRowMenu(
                  "row",
                  key,
                  event.currentTarget,
                  pointer ? { x: event.clientX, y: event.clientY } : null,
                );
              }
            : undefined
        }
      >
        {head}
        {look ? (
          <>
            {(note.excerpt !== "" || showProject) && (
              <span className="note-row-excerpt">
                {showProject && (
                  <span className="note-row-project">{projectLabel(note.folder)}</span>
                )}
                {showProject && note.excerpt !== "" && <span aria-hidden="true"> · </span>}
                {note.excerpt}
              </span>
            )}
          </>
        ) : (
          <>
            {note.excerpt !== "" && <span className="note-row-excerpt">{note.excerpt}</span>}
            <span className="note-row-meta">
              {showProject && <span className="note-row-project">{projectLabel(note.folder)}</span>}
              {showProject && time !== "" && <span aria-hidden="true"> · </span>}
              {time !== "" && <span>{time}</span>}
            </span>
          </>
        )}
      </button>
    );
    if (!look) return <li key={key}>{button}</li>;
    return (
      <li key={key} className="note-item">
        {button}
        <span className="row-tools">
          <button
            type="button"
            className="icon-button note-row-more"
            aria-label={t("notes.rowMore", { title: note.title })}
            title={t("notes.rowMore", { title: note.title })}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              if (menuOpen) {
                setMenu(null);
                return;
              }
              openRowMenu("row", key, event.currentTarget, null);
            }}
          >
            <MoreIcon size={14} />
          </button>
        </span>
      </li>
    );
  };

  const rowList = (
    <ul
      className="notes-list"
      aria-label={side === "shared" ? t("sharedNotes.group") : t("notes.list")}
    >
      {sideRows.map((note, index) => renderRow(note, index))}
    </ul>
  );

  /** What happens to a note sent to Hangar Note, next to the list's top (ADR 0037). */
  const noteAppLineView = noteAppLine !== null && (
    <>
      {noteAppLine.kind === "opening" && (
        <p className="notes-app-line muted" role="status">
          {t("notes.opening")}
        </p>
      )}
      {noteAppLine.kind === "slow" && (
        <div className="notes-app-line" role="status">
          <span>{t("notes.slowStart")}</span>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setNoteAppLine(null);
              noteAppLine.editHere();
            }}
          >
            {t("notes.editInHangar")}
          </button>
        </div>
      )}
      {(noteAppLine.kind === "gone" || noteAppLine.kind === "invalid") && (
        <p className="notes-app-line muted" role="status">
          {t(noteAppLine.kind === "gone" ? "notes.noteAppGone" : "hangarNote.invalid")}
        </p>
      )}
      {noteAppLine.kind === "failed" && (
        <div className="notes-app-line link-notice" role="alert">
          <span>{t("hangarNote.start")}</span>
          <div className="link-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setNoteAppLine(null);
                noteAppLine.editHere();
              }}
            >
              {t("notes.editInHangar")}
            </button>
            <button type="button" className="primary-button" onClick={noteAppLine.retry}>
              {t("notes.tryAgain")}
            </button>
          </div>
        </div>
      )}
    </>
  );

  return (
    <div
      ref={root}
      className={look ? "notes note-look" : "notes"}
      onKeyDown={(event) => {
        if (event.key === "F2" && view === "note" && current?.id != null && !paused) {
          event.preventDefault();
          setRenaming(true);
        }
      }}
      onBlur={(event) => {
        // The note stays open behind the terminal: saved now, title from the first line.
        const next = event.relatedTarget;
        if (next instanceof Node && root.current?.contains(next)) return;
        if (currentRef.current?.id != null) void settle();
      }}
    >
      {view === "list" && (
        <>
          {switchShown && (
            <div className="notes-sides">
              <div className="segmented" role="radiogroup" aria-label={t("notes.sideLabel")}>
                {sideOptions.map((option) => (
                  <label key={option.value} className="segment" title={option.title}>
                    <input
                      type="radio"
                      name={sideName}
                      value={option.value}
                      checked={side === option.value}
                      onChange={() => {
                        setSide(option.value);
                      }}
                    />
                    {option.value === "shared" && <LockIcon size={12} />}
                    <span>{option.label}</span>
                    {option.count !== null && (
                      <span className="notes-side-count">{option.count}</span>
                    )}
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="notes-toolbar">
            <label className="notes-search">
              <SearchIcon size={14} />
              <input
                ref={searchInput}
                type="search"
                value={query}
                placeholder={t("notes.search")}
                aria-label={t("notes.search")}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    if (query !== "") setQuery("");
                    else props.onEscape();
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    moveRowFocus(-1, 1);
                  }
                }}
              />
              {query !== "" && (
                <button
                  type="button"
                  className="icon-button notes-search-clear"
                  aria-label={t("notes.searchClear")}
                  title={t("notes.searchClear")}
                  onClick={() => {
                    setQuery("");
                    searchInput.current?.focus();
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </label>
            {newTarget !== null && (
              <button
                type="button"
                className={look ? "primary-button notes-new" : "icon-button"}
                aria-label={side === "shared" ? t("sharedNotes.new") : t("notes.new")}
                title={`${side === "shared" ? t("sharedNotes.new") : t("notes.new")} (${formatShortcut(SHORTCUT_LABELS.quickNote, t)})`}
                onClick={newNote}
              >
                <PlusIcon size={16} />
              </button>
            )}
            <button
              ref={listMoreButton}
              type="button"
              className="icon-button"
              aria-label={t("notes.more")}
              title={t("notes.more")}
              aria-haspopup="menu"
              aria-expanded={menu?.kind === "list"}
              onClick={() => {
                openMenu("list", listMoreButton.current);
              }}
            >
              <MoreIcon />
            </button>
          </div>
          {noteAppLineView}
          {!searching && side === "private" && (
            <div className="notes-scopes" role="group" aria-label={t("notes.scopeLabel")}>
              {scopeChips.map((chip) => {
                const on = sameScope(chip.scope, shownScope);
                return (
                  <button
                    key={
                      chip.scope.kind === "folder"
                        ? `folder:${folderId(chip.scope.folder)}`
                        : chip.scope.kind
                    }
                    type="button"
                    className={on ? "scope-chip on" : "scope-chip"}
                    aria-pressed={on}
                    title={chip.title}
                    onClick={() => {
                      setScope(chip.scope);
                    }}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          )}
          <div className="notes-list-wrap">
            {look && (
              <span id={rowHintId} className="sr-only">
                {t(
                  mode.kind !== "own" && mode.openIn === "hangar"
                    ? "notes.rowHintHangar"
                    : "notes.rowHintNote",
                )}
              </span>
            )}
            {searching && shownHits !== null && sideRows.length === 0 && (
              <p className="notes-message muted">{t("notes.noHits", { query: query.trim() })}</p>
            )}
            {side === "private" && !searching && listed && sideRows.length === 0 && (
              <div className="notes-empty">
                <p>
                  {scopeName !== null
                    ? t("notes.emptyProject", { folder: scopeName })
                    : t("notes.empty")}
                </p>
                <button type="button" className="primary-button" onClick={newNote}>
                  {t("notes.new")}
                </button>
                <p className="notes-empty-hint">
                  {t("notes.emptyHint", { keys: formatShortcut(SHORTCUT_LABELS.quickNote, t) })}
                </p>
              </div>
            )}
            {side === "shared" && !searching && project?.path != null && (
              <section className="notes-group" aria-labelledby={sharedHeadId}>
                <div className="notes-group-head">
                  <span id={sharedHeadId} className="notes-group-title" title={project.path}>
                    {folderName(project.path)}
                  </span>
                  <span className="notes-group-hint">{t("sharedNotes.groupHint")}</span>
                </div>
                {groupLine !== null && (
                  <div className="notes-group-line">
                    <p>{t(groupLine.text, { project: teamName })}</p>
                    {groupLine.action !== null && (
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={groupLine.action === "link" && linking}
                        onClick={() => {
                          if (groupLine.action !== null) runGroupAction(groupLine.action);
                        }}
                      >
                        {t(ACTION_LABELS[groupLine.action])}
                      </button>
                    )}
                    {groupLine.action === "link" && linkProblem !== null && (
                      <p className="error-text" role="alert">
                        {linkProblem}
                      </p>
                    )}
                  </div>
                )}
                {groupLine === null && listed && sideRows.length === 0 && sharedCounted && (
                  <div className="notes-empty">
                    <p>{t("sharedNotes.empty")}</p>
                    {writable && (
                      <button type="button" className="primary-button" onClick={newNote}>
                        {t("sharedNotes.new")}
                      </button>
                    )}
                  </div>
                )}
                {teamLineFirst && teamLineView}
                {sideRows.length > 0 && rowList}
                {!teamLineFirst && teamLineView}
                {groupHints.map((hint) => (
                  <p key={hint.key} className="notes-group-note muted">
                    {t(hint.key, hint.params)}
                  </p>
                ))}
              </section>
            )}
            {(side === "private" || searching) && sideRows.length > 0 && rowList}
          </div>
        </>
      )}

      {view === "trash" && (
        <>
          <div className="note-bar">
            <button
              ref={backButton}
              type="button"
              className="note-back"
              onClick={() => {
                setView("list");
                void reloadList();
                requestAnimationFrame(() => searchInput.current?.focus());
              }}
            >
              <ChevronIcon size={12} />
              <span>{t("notes.trash")}</span>
            </button>
          </div>
          <div className="notes-list-wrap">
            {trash !== null && trash.length === 0 && (
              <p className="notes-message muted">{t("notes.trashEmpty")}</p>
            )}
            {trash !== null && trash.length > 0 && (
              <ul className="notes-list trash-list" aria-label={t("notes.trash")}>
                {trash.map((item) => (
                  <li key={`${folderId(item.folder)}\n${item.id}`} className="trash-row">
                    <span className="trash-text">
                      <span className="note-row-title">{item.title}</span>
                      <span className="note-row-meta">
                        {mixed && <>{projectLabel(item.folder)} · </>}
                        {item.deletedAt !== null &&
                          t("notes.deletedAgo", {
                            time: relativeTime(item.deletedAt, now, language),
                          })}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="secondary-button"
                      aria-label={t("notes.restoreNamed", { title: item.title })}
                      onClick={() => {
                        void restore(item.folder, item.id, item.title).then((restored) => {
                          if (restored === undefined) return;
                          setTrash((rows) => rows?.filter((row) => row !== item) ?? null);
                        });
                      }}
                    >
                      {t("notes.restore")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      {view === "note" && current !== null && (
        <div className="note-bar">
          <button
            ref={backButton}
            type="button"
            className="note-back"
            aria-label={t("notes.backToList")}
            title={t("notes.backToList")}
            onClick={() => void backToList(true)}
          >
            <ChevronIcon size={12} />
          </button>
          {renaming ? (
            <input
              className="note-rename"
              aria-label={t("notes.newTitle")}
              defaultValue={current.title}
              maxLength={200}
              autoFocus
              onFocus={(event) => {
                event.currentTarget.select();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitRename(event.currentTarget.value).then(focusEditor);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setRenaming(false);
                  focusEditor();
                }
              }}
              onBlur={(event) => {
                void commitRename(event.currentTarget.value);
              }}
            />
          ) : (
            <button
              type="button"
              className="note-title"
              disabled={current.id === null || paused}
              title={
                current.id === null || paused
                  ? undefined
                  : `${shownTitle}\n${t("notes.renameHint")}`
              }
              onClick={() => {
                setRenaming(true);
              }}
            >
              <span className={current.id === null && stats.autoTitle === null ? "muted" : ""}>
                {shownTitle}
              </span>
            </button>
          )}
          {stats.progress.total > 0 && (
            <span
              className={
                stats.progress.done === stats.progress.total
                  ? "note-progress complete"
                  : "note-progress"
              }
              title={progressText(stats.progress)}
            >
              <TaskIcon size={12} />
              <span aria-hidden="true">
                {stats.progress.done}/{stats.progress.total}
              </span>
              <span className="sr-only">{progressText(stats.progress)}</span>
            </span>
          )}
          <button
            ref={moreButton}
            type="button"
            className="icon-button"
            aria-label={t("notes.more")}
            title={t("notes.more")}
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "more"}
            disabled={current.id === null}
            onClick={() => {
              openMenu("more", moreButton.current);
            }}
          >
            <MoreIcon />
          </button>
        </div>
      )}

      {error && (
        <div className="notes-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="icon-button"
            aria-label={t("error.dismiss")}
            onClick={() => {
              setError(null);
            }}
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}

      {view === "note" && noteAppLineView}

      {view === "note" && paused && (
        <p className="notes-message muted" role="status">
          {t("sharedNotes.renewing")}
        </p>
      )}

      {view === "note" && currentOld && (
        <p className="notes-message muted" role="status">
          {t("sharedNotes.oldKey")}
        </p>
      )}

      {view === "note" && shownConflict !== null && (
        <div className="link-notice note-send-check" role="alert">
          <span>
            {t(
              shownConflict.version === null ? "notes.deletedElsewhere" : "notes.changedElsewhere",
            )}
          </span>
          <div className="link-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                answerOnce(takeTheirs);
              }}
            >
              {t(shownConflict.version === null ? "notes.discardMine" : "notes.reload")}
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                answerOnce(keepMine);
              }}
            >
              {t("notes.keepMine")}
            </button>
          </div>
        </div>
      )}

      <div className="note-body" hidden={view !== "note" || current === null}>
        {preview && (
          <div
            className="note-preview selectable"
            role="region"
            tabIndex={0}
            aria-label={t("notes.previewOf", { title: shownTitle })}
            onClick={onPreviewClick}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                props.onEscape();
              }
            }}
            // Safe: markdownPreview.ts renders with html: false, without links or images; the only
            // elements it adds are the task checkboxes.
            dangerouslySetInnerHTML={{ __html: previewHtml ?? "" }}
          />
        )}
        <div className="note-editor-host" hidden={preview}>
          <NoteEditor
            loadKey={loadKey}
            text={text}
            label={t("notes.editorLabel", { title: shownTitle })}
            onChange={onEditorChange}
            onSelection={setSelected}
            onLoaded={onEditorLoaded}
            onEscape={props.onEscape}
            editorRef={editor}
            readOnly={paused}
          />
        </div>
        {askedQuestion !== null && (
          <div
            className="link-notice note-send-check"
            role="alert"
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              answerSendCheck(false);
            }}
          >
            <span>{t(askedQuestion.text)}</span>
            <div className="link-actions">
              <button
                type="button"
                className="secondary-button"
                ref={sendCheckCancel}
                onClick={() => {
                  answerSendCheck(false);
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  answerSendCheck(true);
                }}
              >
                {t(askedQuestion.confirm)}
              </button>
            </div>
          </div>
        )}
        <div className="note-footer">
          <span className="note-words">{t("notes.words", { count: stats.words })}</span>
          <button
            type="button"
            className={preview ? "icon-button toggle on" : "icon-button toggle"}
            aria-pressed={preview}
            aria-label={t("notes.preview")}
            title={t("notes.preview")}
            disabled={current?.id == null}
            onClick={togglePreview}
          >
            <EyeIcon />
          </button>
          <div className="send-group">
            <button
              type="button"
              className="secondary-button send-button"
              disabled={!defaultTarget || stats.empty}
              title={defaultTarget ? `${sendLabel}\n${t("notes.sendHint")}` : sendLabel}
              onClick={() => {
                send(defaultTarget?.id ?? null);
              }}
            >
              <SendIcon size={14} />
              <span className="send-label">{sendLabel}</span>
            </button>
            {sessions.length > 1 && (
              <button
                ref={sendMenuButton}
                type="button"
                className="secondary-button send-pick"
                aria-label={t("notes.sendPick")}
                title={t("notes.sendPick")}
                aria-haspopup="menu"
                aria-expanded={menu?.kind === "send"}
                onClick={() => {
                  openMenu("send", sendMenuButton.current);
                }}
              >
                <ChevronIcon size={12} />
              </button>
            )}
          </div>
        </div>
      </div>

      {toast && (
        <div className="notes-toast" role="status">
          <span>{toast.message}</span>
          {toast.action && (
            <button type="button" className="secondary-button" onClick={toast.action.run}>
              {toast.action.label}
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={t("error.dismiss")}
            onClick={() => {
              setToast(null);
            }}
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}

      {menu && (menu.kind === "more" || menu.kind === "send" || menu.kind === "list") && (
        <PopupMenu
          items={
            menu.kind === "more" ? moreItems : menu.kind === "send" ? sendItems : listMoreItems
          }
          label={menu.kind === "send" ? t("notes.sendPick") : t("notes.more")}
          position={{ x: menu.x, y: menu.y }}
          anchor={
            menu.kind === "more"
              ? moreButton
              : menu.kind === "send"
                ? sendMenuButton
                : listMoreButton
          }
          onClose={(reason) => {
            const kind = menu.kind;
            setMenu(null);
            if (reason === "dismiss") {
              (kind === "more"
                ? moreButton
                : kind === "send"
                  ? sendMenuButton
                  : listMoreButton
              ).current?.focus();
            }
          }}
        />
      )}
      {menu && (menu.kind === "row" || menu.kind === "rowSend") && menuRow !== undefined && (
        <PopupMenu
          items={rowItems}
          label={
            menu.kind === "rowSend"
              ? t("notes.sendPick")
              : t("notes.rowMore", { title: menuRow.title })
          }
          position={{ x: menu.x, y: menu.y }}
          anchor={rowMenuAnchor}
          onClose={() => {
            const key = menu.key;
            setMenu(null);
            // Back to the row, unless the action moved the focus on (the editor, Hangar Note).
            requestAnimationFrame(() => {
              const active = document.activeElement;
              if (active === null || active === document.body || !active.isConnected) {
                rows.current.get(key)?.focus();
              }
            });
          }}
        />
      )}
      {dragGhost !== null &&
        // On the body: a transformed panel would otherwise carry the fixed ghost along.
        createPortal(
          <div
            ref={dragGhostRef}
            className="tree-drag-ghost note-drag-ghost"
            aria-hidden="true"
            style={{
              transform: `translate(${String(dragGhost.x)}px, ${String(dragGhost.y)}px)`,
            }}
          >
            {dragGhost.title}
          </div>,
          document.body,
        )}
      <div className="sr-only" role="status">
        {toast ? "" : announcement}
      </div>
      {sharedDialog && (
        <SharedNotesDialog
          mode={sharedDialog.mode}
          folder={sharedDialog.folder}
          project={teamName}
          onDone={(status) => {
            setSharedDialog(null);
            // The active session, and with it the shown project, may have changed meanwhile.
            if (projectId !== null && folderId(sharedDialog.folder) === projectId) {
              setShared({ project: projectId, status, team: sharedTeam });
            }
            // Turning team notes on or sharing with the team changes the team's facts too.
            if (sharedDialog.mode === "teamOn" || sharedDialog.mode === "shareTeam") loadShared();
            requestAnimationFrame(() => searchInput.current?.focus());
          }}
          onClose={() => {
            setSharedDialog(null);
            requestAnimationFrame(() => searchInput.current?.focus());
          }}
        />
      )}
    </div>
  );
}

/** Offset of the dragged title from the pointer, so it never hides the drop point. */
const GHOST_OFFSET_X = 14;
const GHOST_OFFSET_Y = 16;

/**
 * Dragging note rows onto a terminal pane with pointer events, as the Files tab drags its rows
 * (`useRowDrag` in FilesPanel.tsx); the steps are `noteDragStep`. While it runs the row holds the
 * pointer capture, so no terminal sees mouse motion with a pressed button.
 */
function useNoteDrag(onDrag: ((drag: NoteDrag) => void) | undefined) {
  const [ghost, setGhost] = useState<{ title: string; x: number; y: number } | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  /** Set from the drop until the click that follows it has passed. */
  const dropped = useRef(false);
  /** Ends a running drag; called when the panel goes away. */
  const stop = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      stop.current?.();
    },
    [],
  );

  const startDrag = (
    event: React.PointerEvent<HTMLElement>,
    title: string,
    text: () => Promise<string | null>,
  ) => {
    if (onDrag === undefined) return;
    if (event.button !== 0 || !event.isPrimary || stop.current !== null) return;
    const element = event.currentTarget;
    const pointer = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    let state: NoteDragState | null = { kind: "pressed", ...start };

    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      stop.current = null;
      if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer);
    };
    const step = (input: NoteDragInput, x: number, y: number) => {
      if (state === null) return;
      const before = state;
      const next = noteDragStep(before, input);
      state = next.state;
      if (before.kind === "pressed" && next.state?.kind === "dragging") {
        try {
          element.setPointerCapture(pointer);
        } catch {
          // The pointer is already gone; the drag ends with its pointerup or pointercancel.
        }
        setGhost({ title, x: x + GHOST_OFFSET_X, y: y + GHOST_OFFSET_Y });
      }
      if (next.phase === "move") {
        const node = ghostRef.current;
        if (node) {
          node.style.transform = `translate(${String(x + GHOST_OFFSET_X)}px, ${String(y + GHOST_OFFSET_Y)}px)`;
        }
        onDrag({ phase: "move", x, y, text });
      }
      if (state !== null) return;
      end();
      if (next.phase === null || next.phase === "move") return;
      setGhost(null);
      dropped.current = true;
      window.setTimeout(() => {
        dropped.current = false;
      }, 0);
      onDrag({ phase: next.phase, x, y, text });
    };
    const move = (moved: PointerEvent) => {
      if (moved.pointerId === pointer)
        step({ kind: "move", x: moved.clientX, y: moved.clientY }, moved.clientX, moved.clientY);
    };
    const up = (released: PointerEvent) => {
      if (released.pointerId === pointer) step({ kind: "up" }, released.clientX, released.clientY);
    };
    const cancel = (lost: PointerEvent) => {
      if (lost.pointerId === pointer) step({ kind: "cancel" }, lost.clientX, lost.clientY);
    };
    const key = (pressed: KeyboardEvent) => {
      if (pressed.key !== "Escape" || state?.kind !== "dragging") return;
      pressed.preventDefault();
      pressed.stopPropagation();
      step({ kind: "escape" }, start.x, start.y);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    stop.current = () => {
      step({ kind: "cancel" }, start.x, start.y);
    };
  };

  return {
    startDrag,
    ghost,
    ghostRef,
    /** The click after a drop belongs to the drag, not to the row. */
    justDropped: () => dropped.current,
  };
}
