import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";

import {
  api,
  type AgentCommand,
  type CloudProviderId,
  type Profile,
  type SessionModel,
} from "./api";
import { AppMenu } from "./AppMenu";
import { appMenuGroups, type AppMenuEntries } from "./appMenuGroups";
import type { AttentionReason, AttentionState } from "./attention";
import { Badge } from "./Badge";
import { costLimitNote, costNote } from "./costs";
import { FolderMenu } from "./FolderMenu";
import { distinctNames, elideMiddle, parentFolder } from "./folderSections";
import { folderName, type FolderPrefs } from "./folders";
import { SessionLook } from "./SessionLook";
import { exitDetail } from "./format";
import { gateHint } from "./gate";
import {
  foldedMembers,
  linkBoxSummary,
  linkRailEdges,
  linkRuns,
  runRowsShown,
  treeEndRow,
} from "./linkBoxes";
import type { PendingDelivery } from "./linkCards";
import { LeadCrown, LinkBox, LinkRailEdge, linkMarkText } from "./LinkMark";
import { toggleSelection, type LinkMark } from "./links";
import { LinkSelectionBar, type SelectionState } from "./LinkSelectionBar";
import { RelinkOfferBar, type RelinkOfferView } from "./RelinkOfferBar";
import { queuedPreview, type QueuedMessage } from "./messageQueue";
import type { RecentSession } from "./recentlyOpened";
import { RecentSessionList } from "./RecentSessionList";
import { WorkStateList } from "./WorkStateList";
import type { WorkState } from "./workStates";
import type { CardSend } from "./messageCard";
import type { WaitingMessage } from "./partnerInbox";
import { WaitingMessages } from "./WaitingMessages";
import { peekNotes } from "./peek";
import type { PeekContent } from "./peekStyle";
import { getCurrentLanguage, useT } from "./i18n";
import {
  AlertIcon,
  ArenaIcon,
  BranchIcon,
  BrainIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  CoinIcon,
  DownloadIcon,
  FolderIcon,
  GlobeIcon,
  HangarLogo,
  GaugeIcon,
  HomeIcon,
  IssueIcon,
  OverlapIcon,
  PlusIcon,
  RestartIcon,
  StopIcon,
  TeamIcon,
} from "./icons";
import type { ModelGroups } from "./modelGroups";
import { ProgramList, ProgramRow } from "./ProgramRow";
import { ProgramUpdateOffer } from "./ProgramUpdateOffer";
import { targetTooltip, type StartTarget, type WorktreeChance } from "./startTarget";
import { isTeamSession, listedFor, teamPossible, type StartMode } from "./startMode";
import {
  dragGroupHeights,
  fitGroupHeights,
  GROUP_HEIGHT,
  groupLimits,
  SIDEBAR_GROUPS,
  SIDEBAR_WIDTH,
  type GroupHeights,
  type SidebarGroup,
} from "./layout";
import type { BadgeLook } from "./programPrefs";
import type { SessionView } from "./sessions";
import { labelWithVersion, type ProgramVersions } from "./programs";
import { offerShowsInstalled, runnableUpdate, type ProgramUpdates } from "./programUpdates";
import { shownModel, modelSections, type InstallServer, type LocalLlmState } from "./localLlm";
import { RemoveModelDialog } from "./RemoveModelDialog";
import type { RemovableModel } from "./ModelMenu";
import { startLocalServer, useStartStatus } from "./useLocalLlm";
import { modelPresets } from "./modelPresets";
import { AddModelDialog } from "./AddModelDialog";
import { CloudModelPicker } from "./CloudModelPicker";
import { isCloudProvider, profileRemoteEfforts } from "./cloudModels";
import { openRanking, useProviderKeys, useRecentModels, useTopModels } from "./useCloudModels";
import { PopupMenu, type PopupItem } from "./PopupMenu";
import { markerColorText } from "./SessionMarker";
import { MarkerIcon, markerIconName } from "./markerIcons";
import { SessionPeek, useSessionPeek } from "./SessionPeek";
import type { WorkspaceTemplate } from "./templates";
import { TemplatesMenu } from "./TemplatesMenu";
import { revealInvisible } from "./invisible";
import type { EdgeHint } from "./waitingHint";
import { Revealed } from "./Revealed";
import type { DropLine } from "./sessionDrag";
import {
  formatShortcut,
  isSelectClick,
  rowMoveStep,
  selectClickLabel,
  SHORTCUT_LABELS,
} from "./shortcuts";
import { LayoutGlyph } from "./LayoutGlyph";
import { placementText, type PanePlacement } from "./paneGlyph";
import { Splitter } from "./Splitter";
import { useContentHeight, useGroupRoom } from "./useGroupRoom";
import {
  detailPlace,
  projectRowName,
  sessionLabels,
  statusSubject,
  type SessionLabel,
} from "./sessionLabel";
import { SidebarFooter } from "./SidebarFooter";
import {
  detailLine,
  statusLine,
  STATUS_TICK_MS,
  type Activity,
  type DetailLine,
  type StatusLine,
} from "./statusLine";
import type { Appearance, AppearanceSetting } from "./appearance";
import { edgeClass, rowEdge, rowLook, runsAgent, sessionChip, type ChipKind } from "./sessionChip";
import { RepoTeammates } from "./RepoTeammates";
import { lookClass } from "./stateLook";
import {
  agentGroups,
  groupStepIndex,
  SESSION_GROUPINGS,
  sessionGroupKey,
  shownSessions,
  type SessionGrouping,
} from "./sessionGroups";
import { StatusChip } from "./StatusChip";
import { SubAgentTree } from "./SubAgentTree";
import { SessionActionGuard } from "./timing";
import { pillProgress, updatePill, updatePillHint } from "./updatePill";
import { useClock } from "./useClock";
import { formatClock } from "./limitRescue";
import { DOWNLOAD_PAGE, type UpdateState } from "./useUpdater";
import { externalUpdateText } from "./updateStatus";
import { useWaitingEdges } from "./useWaitingEdges";
import { resourceParts } from "./resources";
import { contextHint, outputRateHint } from "./contextUsage";
import {
  isPlaced,
  loadSummary,
  planRow,
  ROW_LINE_COUNTS,
  rowAttributes,
  type RowLayout,
  type RowLineCount,
  type RowPlan,
} from "./rowLayout";
import { ROW_LINE_NAMES } from "./rowLines";
import { SessionRowBody } from "./SessionRow";
import { useSessionRecap } from "./recapStore";
import { recapNotes } from "./sessionRecap";
import {
  railCountId,
  RailSubAgentCount,
  SubAgentCountLabel,
  SubAgentCountMark,
  useRunningSubAgents,
} from "./SubAgentCount";
import { useSessionContext, useSessionOutputRate } from "./useContextUsage";
import { calmRowLayout, useCalm } from "./calm";
import { CompactAction } from "./CompactAction";
import { DriveMarkView } from "./DriveMark";
import {
  driveMarkAt,
  effectiveDrivePlace,
  headerDrive,
  type DriveMark,
  type DrivePlace,
} from "./hangarDrive";
import {
  effectiveNotePlace,
  headerNote,
  logoColumns,
  noteShownAt,
  type NotePlace,
} from "./hangarNote";
import { NoteMarkView } from "./NoteMark";
import { commandBusy, sessionCommands } from "./agentCommands";
import {
  useSessionCost,
  useSessionCostLimit,
  useSessionCostText,
  useSessionOverCostLimit,
} from "./useCosts";
import { useSessionResources } from "./useSessionResources";
import { useGpuColumn } from "./useSystemUsage";
import { SystemBar } from "./SystemBar";
import { TeamUnavailable } from "./TeamUnavailable";
import { isSignedIn } from "./account";
import { offersTeam, teamAccess } from "./teamPlan";
import { openPricing, TeamPlanNote } from "./TeamPlanNote";
import { useAccount } from "./useAccount";
import { litRows, TreeFlowElbow, TreeFlowRate, TreeFlowTrunk } from "./TreeFlowView";
import { useTreeFlow } from "./treeFlowStore";
import { displayVersion } from "./version";
import { VersionText } from "./VersionText";

/** One stable empty list for a group without messages on their way. */
const NO_PENDING: readonly PendingDelivery[] = [];

/** How long the selection bar says that a Ctrl or Cmd clicked session cannot be linked. */
const REFUSED_HINT_MS = 5000;

interface Props {
  sessions: SessionView[];
  activeId: number | null;
  profiles: Profile[];
  /** Version per profile ID; empty while the query runs or when it is turned off. */
  versions: ProgramVersions;
  /** New versions per profile ID; empty without a check. */
  updates: ProgramUpdates;
  /** The right panel shows the active session's folder as a file tree. */
  filesOpen: boolean;
  /** The folder button on the active row: shows or hides that file tree. */
  onToggleFiles: () => void;
  /** Launchable entries in the chosen order, hidden ones left out. */
  startable: Profile[];
  /** Installed entries exist, but all of them are hidden. */
  allHidden: boolean;
  /** Badge appearance per profile ID (user choice, program icon or letters). */
  badgeFor: (profileId: string) => BadgeLook;
  closedGroups: readonly SidebarGroup[];
  onToggleGroup: (group: SidebarGroup) => void;
  /**
   * Folded program groups of the session list (sessionGroups.ts agentGroupKey) and folded link
   * group boxes (linkBoxes.ts `linkBoxKey`).
   */
  closedAgentGroups: readonly string[];
  onToggleAgentGroup: (key: string) => void;
  /** After a mouse click on a header button: focus goes back to the terminal. */
  onFocusTerminal: () => void;
  /** Hangar's own version (as getVersion returns it), `null` until known. */
  version: string | null;
  /** The appearance on screen ("System" resolved), for the footer's quick menu. */
  appearance: Appearance;
  /** The stored appearance choice. */
  appearanceSetting: AppearanceSetting;
  /** What "System" would show right now, for the quick menu. */
  systemAppearance: Appearance;
  onAppearance: (setting: AppearanceSetting) => void;
  /** Opens Settings on the accent (Settings > Appearance). */
  onAppearanceSettings: () => void;
  /** Where the next session starts (startTarget.ts). */
  target: StartTarget;
  /** Project folders of the running sessions, for the folder menu. */
  runningProjects: readonly string[];
  /** Whether the target can get an own worktree, which a team session needs. */
  worktree: WorktreeChance;
  /** The mode chosen with the switch below the target (startMode.ts), before any fallback. */
  startMode: StartMode;
  onStartMode: (mode: StartMode) => void;
  collapsed: boolean;
  width: number;
  /** The remembered height of each group of the sidebar while it is open (layout.ts). */
  groupHeights: Readonly<Record<SidebarGroup, number>>;
  menu: AppMenuEntries;
  update: UpdateState;
  attention: ReadonlyMap<number, AttentionState>;
  /** Why a waiting session waits; only waiting sessions have an entry. */
  reasons: ReadonlyMap<number, AttentionReason>;
  /** Times of a session for its status line, sampled at `now` (outside React, cheap). */
  activityOf: (id: number, now: number) => Activity;
  /** Git branch per working folder; missing or `null`: none shown. */
  branches: ReadonlyMap<string, string | null>;
  /** Sessions that change a file another session changes too: the marker text (claims.ts). */
  overlaps: ReadonlyMap<number, string>;
  /**
   * What changed in a session while the window was away, as one sentence per session (the
   * awaySummary.ts texts); a session that has none is not in the map.
   */
  away: ReadonlyMap<number, string>;
  /**
   * The button above the list for the sessions that wait for an answer (waitingTour.ts): how
   * many, and the jump to the one that waited longest; `null` while none waits.
   */
  waitingJump: { count: number; onJump: () => void } | null;
  /** Sessions shown in a pane of a split layout: layout and zone, for the row's miniature. */
  placements: ReadonlyMap<number, PanePlacement>;
  /** Newest local dev server address per session (devServer.ts); missing: none. */
  devServers: ReadonlyMap<number, string>;
  /** UI language, for the compact durations. */
  language: string;
  /** Session whose name is being edited in the sidebar right now. */
  renamingId: number | null;
  onRenameStart: (id: number) => void;
  onRenameEnd: () => void;
  onWidth: (width: number) => void;
  /** Remembers the heights of the groups a splitter changed (layout.ts). */
  onGroupHeights: (heights: GroupHeights) => void;
  onToggleCollapsed: () => void;
  /** The home view (calendar) is on screen while sessions keep running in the background. */
  homeShown: boolean;
  /** Shows the home view, or the sessions again (Ctrl+Shift+H). */
  onHome: () => void;
  /**
   * The second brain (ADR 0040): whether its view is open and how to open or close it; `null`
   * where it is not offered (setting off, no WebGL2).
   */
  brain?: { shown: boolean; onToggle: () => void } | null;
  /**
   * The brain button in a row's hover actions: opens the second brain on that session's folder;
   * `null` where the second brain is not offered.
   */
  onOpenBrain?: ((id: number) => void) | null;
  /**
   * The docked minimap's section, above "Recently opened", at the height given while it is open;
   * `null` while not docked.
   */
  brainDock?: ((height: number | undefined) => React.ReactNode) | null;
  onMenuClose: () => void;
  onActivate: (id: number) => void;
  /**
   * Starts a program in the target, as the switch says (private or team session); `model`: with
   * that model instead of the program's default (ADR 0022).
   */
  onStart: (profile: Profile, model?: SessionModel) => void;
  /** A program row of "New session" was moved to `toIndex` among the shown ids. */
  onMoveProgram: (id: string, toIndex: number, shown: readonly string[]) => void;
  /** The local servers' state for the rows' model menus; `null` while unknown. */
  localLlm: LocalLlmState | null;
  /** Recently opened sessions not open now, most recent first (recentlyOpened.ts `shownRecent`). */
  recentSessions: readonly RecentSession[];
  /** Starts that session again: same program, folder, title and conversation. */
  onReopenRecent: (entry: RecentSession) => void;
  /** Takes the entry off the "Recently opened" list. */
  onRemoveRecent: (entry: RecentSession) => void;
  /** Work states not open now, most recent first (workStates.ts `shownWorkStates`). */
  workStates: readonly WorkState[];
  /** Opens that work state again: its sessions, panes and link group. */
  onOpenWorkState: (state: WorkState) => void;
  onRenameWorkState: (state: WorkState) => void;
  onRemoveWorkState: (state: WorkState) => void;
  /** Profile IDs whose update session runs right now. */
  updatingPrograms: ReadonlySet<string>;
  /** Program whose update waits for "Update anyway" (it is running), otherwise `null`. */
  confirmUpdate: string | null;
  /** "Update" clicked: the app runs it or asks first. */
  onRequestUpdate: (profileId: string) => void;
  onConfirmUpdate: (profileId: string) => void;
  onCancelUpdate: () => void;
  /** Opens the folder dialog; the folder applies to the next start. */
  onPickCwd: () => void;
  /** Favorite and recent folders for the folder menu. */
  folders: FolderPrefs;
  /** A folder from the menu: it applies to the next start. */
  onSelectCwd: (path: string) => void;
  /** Back from a chosen folder to the default target. */
  onResetTarget: () => void;
  onToggleFavorite: (path: string) => void;
  /** Takes a saved folder out of the folder menu. */
  onForgetFolder: (path: string) => void;
  /** Puts a favorite folder right before (or after) another one. */
  onMoveFavorite: (path: string, target: string, after: boolean) => void;
  /** Workspace templates; their button next to the folder card shows once one exists. */
  templates: readonly WorkspaceTemplate[];
  onStartTemplate: (id: string) => void;
  onRenameTemplate: (id: string) => void;
  onDeleteTemplate: (id: string) => void;
  /** "Save sessions as template"; `null` while no session runs. */
  onSaveTemplate: (() => void) | null;
  /** Opens the agent arena; `null` while fewer than two agents are installed and none runs. */
  onOpenArena: (() => void) | null;
  /**
   * Opens "Session from a GitHub issue"; `null` while the start folder's repository is not on
   * GitHub or the GitHub CLI is missing or signed out (ADR 0032).
   */
  onStartFromIssue?: (() => void) | null;
  /** Starts a session (the next program); the empty list offers it as its next step. */
  onNewSession?: (() => void) | null;
  /** Sessions grouped by program or by project folder. */
  grouping: SessionGrouping;
  onGrouping: (grouping: SessionGrouping) => void;
  onRestart: (id: number) => void;
  onKill: (id: number) => void;
  onClose: (id: number) => void;
  onRename: (id: number, title: string) => void;
  /** Right click or context menu key on a session: the session menu at this point. */
  onSessionMenu: (id: number, x: number, y: number) => void;
  /**
   * Hangar Drive's logo per session (hangarDrive.ts `driveMark`) for the folder the session menu
   * would hand over; a session without an entry shows none.
   */
  driveMarks: ReadonlyMap<number, DriveMark>;
  /** Where the sidebar shows the logo (settings `drivePlace`). */
  drivePlace: DrivePlace;
  /** The logo's "+": hands the session's project folder to Hangar Drive, as the menu does. */
  onBackUpWithDrive: (id: number) => void;
  /**
   * Per session the folder a new note in Hangar Note goes to (hangarNote.ts `noteFolder`), only
   * while Hangar Note is installed; a session without an entry shows no Hangar Note logo.
   */
  noteFolders: ReadonlyMap<number, string>;
  /** Where the sidebar shows Hangar Note's logo (settings `notePlace`). */
  notePlace: NotePlace;
  /** The logo's click: a new note in Hangar Note in the session's folder, as the menu does. */
  onNewHangarNote: (id: number) => void;
  /** The compact button of a row: types the program's compact command into that session. */
  onAgentCommand: (id: number, command: AgentCommand, at: number) => void;
  /** A session row is being dragged: which one, and where the drop line shows. */
  drag: { id: number; line: DropLine | null } | null;
  /** Mouse down on a session row: may become a drag (useSessionDrag). */
  onDragStart: (id: number, event: React.PointerEvent<HTMLElement>) => void;
  /** Alt+Up or Alt+Down on a row: the session moves to this place in the list. */
  onMove: (id: number, index: number) => void;
  onInstallUpdate: () => void;
  onDismissUpdate: () => void;
  /** Sessions come back after a restart (the update button's tooltip says so). */
  restoresSessions: boolean;
  /** The Team window is open (the footer's team pill shows it as expanded). */
  teamOpen: boolean;
  onToggleTeam: () => void;
  /** Settings on the Account section. */
  onOpenAccount: () => void;
  onOpenSettings: () => void;
  /**
   * Sub-agents of the active session for the tree below its row; `null`: none watched. `open`:
   * its rows show, else only its head line (folded per session, layout.ts).
   */
  subAgentTree: {
    sessionId: number;
    watchKey: string;
    hidden: ReadonlySet<string>;
    open: boolean;
  } | null;
  /** The tree's head line: folds or unfolds that session's tree. */
  onToggleSubAgentTree: (sessionId: number) => void;
  /** Session whose sub-agent view is open, otherwise `null`. */
  subAgentsOpen: number | null;
  /** Sub-agent shown in the open view. */
  subAgentPick: string | null;
  /** A tree row: shows this sub-agent (`null`: the list of all of them). */
  onShowSubAgent: (sessionId: number, agentId: string | null, byKeyboard: boolean) => void;
  /** Removes finished sub-agents from the tree (by keyboard: the focus stays in the tree). */
  onDismissSubAgents: (ids: readonly string[], byKeyboard: boolean) => void;
  /**
   * The last lines of a session's terminal for the peek beside its row; `null` when the session
   * has none to show, for instance because it is on screen.
   */
  peekLines: (id: number) => PeekContent | null;
  /** Queued message per session id (messageQueue.ts): a quiet clock on the row, the text in the peek. */
  queued: ReadonlyMap<number, QueuedMessage>;
  /** Messages agents of partner projects sent, per row that shows them (partnerInbox.ts). */
  inbox: ReadonlyMap<number, readonly WaitingMessage[]>;
  /** Waiting messages whose send from their card runs right now (messageCard.ts). */
  inboxSends: ReadonlyMap<number, CardSend>;
  /** Changes whenever any card appears or goes; every card arms anew on each change. */
  cardsKey: string;
  onInboxPaste: (sessionId: number, messageId: number, submit: boolean) => void;
  onInboxCancel: (messageId: number) => void;
  onInboxDiscard: (messageId: number) => void;
  /** Members of link groups: a box around their rows (links.ts `linkMarks`, linkBoxes.ts). */
  links: ReadonlyMap<number, LinkMark>;
  /** The box's name: opens the menu of link group `group` below `anchor`. */
  onLinkGroupMenu: (group: number, anchor: HTMLElement) => void;
  /** The link group whose menu is open, `null` when none is. */
  linkGroupMenuOpen: number | null;
  /** Each link group's messages on their way on their own (linkCards.ts `pendingByGroup`). */
  linkPending: ReadonlyMap<number, readonly PendingDelivery[]>;
  /**
   * Sessions a Ctrl or Cmd click selects (links.ts `selectableForLink`): those that can be linked,
   * and members, whose group the others then join or merge with.
   */
  linkable: ReadonlySet<number>;
  /** What "Link" would do with these selected sessions, or why not (links.ts `selectionVerdict`). */
  linkSelectionState: (ids: readonly number[]) => SelectionState;
  /**
   * Links the sessions selected with Ctrl or Cmd click, adds them to the group among them, or
   * merges the groups among them.
   */
  onLinkSessions: (ids: number[]) => void;
  /** A link group of the last run the person may link again (RelinkOfferBar.tsx), `null`: none. */
  relinkOffer: RelinkOfferView | null;
  /** The answer to `relinkOffer`: link it again (`true`) or forget it. */
  onRelink: (apply: boolean) => void;
  /** Link messages that wait for a click, per target row ("Ask before pasting", loop brake). */
  linkInbox: ReadonlyMap<number, readonly WaitingMessage[]>;
  /** Link messages whose send from their card runs right now (messageCard.ts). */
  linkSends: ReadonlyMap<number, CardSend>;
  onLinkPaste: (sessionId: number, messageId: number, submit: boolean) => void;
  onLinkCancel: (messageId: number) => void;
  onLinkDiscard: (messageId: number) => void;
  /** Texts Hangar Note sent that wait below their session for a click (noteSends.ts, ADR 0035). */
  noteSends: ReadonlyMap<number, readonly WaitingMessage[]>;
  /** Texts from Hangar Note whose paste from their card runs right now (messageCard.ts). */
  noteSendRuns: ReadonlyMap<number, CardSend>;
  /** Pastes a text from Hangar Note into session `sessionId`, never with Enter. */
  onNoteSendPaste: (sessionId: number, sendId: number) => void;
  onNoteSendCancel: (sendId: number) => void;
  onNoteSendDiscard: (sendId: number) => void;
  /** A message stack's "Send all": the messages one after another into session `sessionId`. */
  onLinkSendAll: (sessionId: number, messageIds: number[]) => void;
  onLinkDiscardAll: (messageIds: number[]) => void;
  /** Working agent sessions that showed nothing new for a while: since when (stall.ts). */
  stalls: ReadonlyMap<number, number>;
  /** Sessions that have waited for the person past the wait hint's threshold: since when (waitHint.ts). */
  longWaits: ReadonlyMap<number, number>;
  /**
   * The wait hint's threshold; a reported session has waited at least this long, also while the
   * sidebar's clock has not ticked since (it ticks every half minute).
   */
  waitThresholdMs: number | null;
  /**
   * "Show last lines" from the session menu: the peek of that row opens at once; a new `token`
   * opens it again. If the row is not in the list (a folded group), the session is shown instead.
   */
  peekRequest: { id: number; token: number } | null;
  /** How a session row lays out its facts: the layout of the shown line count (rowLines.ts). */
  rowLayout: RowLayout;
  /** How the model menu of a program row sets its groups apart (modelGroups.ts). */
  modelGroups: ModelGroups;
  /** The line count the rows show, checked in the group menu. */
  rowLines: RowLineCount;
  /** "4 lines" to "1 line" in the group menu: shows the layout of that count (rowLines.ts). */
  onRowLines: (count: RowLineCount) => void;
}

/** The peek's line about a queued message: when it goes out, then the text. */
function queuedNote(
  entry: QueuedMessage | undefined,
  asks: boolean,
  t: ReturnType<typeof useT>,
  now: number,
  language: string,
): string | null {
  if (entry === undefined) return null;
  const text = queuedPreview(entry.text);
  // A timed message (the start at a limit reset) says when.
  if (entry.startAt !== undefined) {
    return t("queue.noteStartsAt", { time: formatClock(entry.startAt, now, language), text });
  }
  if (asks || entry.waiting === true) return t("queue.noteAsks", { text });
  return entry.armed ? t("queue.note", { text }) : t("queue.noteRestored", { text });
}

export function Sidebar(props: Props) {
  const { sessions, activeId, profiles, versions, badgeFor, target, collapsed, update, attention } =
    props;
  const { startable } = props;
  const t = useT();
  const startStatus = useStartStatus();
  const accountStore = useAccount();
  /** Team functions only for people in a team (teamPlan.ts); otherwise Team explains the plan. */
  const teamOffered = offersTeam(teamAccess(accountStore.view, accountStore.projects));
  const signedIn = isSignedIn(accountStore.view);
  /** Signed out: the Team window holds the sign-in, as the footer's account button does. */
  const openTeamToSignIn = () => {
    if (!props.teamOpen) props.onToggleTeam();
  };
  const now = useClock(STATUS_TICK_MS);
  const root = useRef<HTMLElement>(null);
  /** The session list's box, which takes the height the open groups below leave. */
  const sessionGroups = useRef<HTMLDivElement>(null);
  const groupRoom = useGroupRoom(root, sessionGroups, !collapsed);
  /** Recently opened is never taller than its rows. */
  const [recentSection, recentContent] = useContentHeight();
  /**
   * A splitter drag in progress: the heights and room shown when it began, which its moves count
   * from, and the groups it has written so far.
   */
  const groupDrag = useRef<{
    group: SidebarGroup;
    start: GroupHeights;
    room: number;
    written: Set<SidebarGroup>;
  } | null>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  /** Collapsed or expanded via keyboard: focus moves to the matching button of the new view. */
  const refocusToggle = useRef(false);
  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const [guard] = useState(() => new SessionActionGuard());
  const newButton = useRef<HTMLButtonElement>(null);
  /** Program picker of the collapsed bar, open at this position. */
  const [programMenu, setProgramMenu] = useState<{ x: number; y: number } | null>(null);
  /** Rows selected with Ctrl or Cmd click, to link them (ADR 0014). */
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set());
  // Only what can still be linked counts: a session that ended or joined a group drops out.
  const linkPick = sessions.filter((s) => selected.has(s.id) && props.linkable.has(s.id));
  const chosenIds = new Set(linkPick.map((s) => s.id));
  /** A Ctrl or Cmd click went to a session that cannot be linked: the bar says so briefly. */
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (!refused) return;
    const timer = window.setTimeout(() => {
      setRefused(false);
    }, REFUSED_HINT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [refused]);
  const onSelectClick = (event: React.MouseEvent, id: number): boolean => {
    if (!isSelectClick(event)) {
      // A plain click opens the session and ends the selection.
      if (selected.size > 0) setSelected(new Set());
      setRefused(false);
      return false;
    }
    const next = toggleSelection(chosenIds, id, props.linkable.has(id));
    // A shell or an ended session: nothing is selected and nothing opens, the bar says why.
    setRefused(next === null);
    if (next !== null) setSelected(next);
    return true;
  };
  const cwdButton = useRef<HTMLButtonElement>(null);
  /** "Starts in" menu, open at this position (below the button, or above it if space is short). */
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; flipAbove: number } | null>(
    null,
  );
  // Cloud models (ADR 0038): stored keys, the models picked last, the top models and the open
  // search.
  const providerKeys = useProviderKeys();
  const { recent: recentModels, remember: rememberModel } = useRecentModels();
  const { top: topModels, ask: askTopModels } = useTopModels(providerKeys);
  // Models from Hugging Face: the open "Add model" dialog and the model asked to remove.
  const [addModel, setAddModel] = useState<InstallServer | null>(null);
  const [removeModel, setRemoveModel] = useState<RemovableModel | null>(null);
  const [cloudPicker, setCloudPicker] = useState<{
    profile: Profile;
    provider: CloudProviderId;
  } | null>(null);
  /**
   * Starts with `model`; a cloud model (picked lately or from the top list) moves to the top of
   * the models picked last, with the effort it starts with now.
   */
  const startWith = (profile: Profile, model?: SessionModel) => {
    if (model !== undefined && isCloudProvider(model.source)) {
      const known =
        recentModels[model.source].find((entry) => entry.id === model.id) ??
        topModels[model.source]?.models.find((entry) => entry.id === model.id);
      if (known !== undefined) {
        const plain = { id: known.id, label: known.label, reasoning: known.reasoning };
        rememberModel(
          model.source,
          model.effort === undefined ? plain : { ...plain, effort: model.effort },
        );
      }
    }
    props.onStart(profile, model);
  };
  const onClose = (id: number) => {
    if (!guard.allows()) return;
    guard.closed();
    props.onClose(id);
  };
  const onKill = (id: number) => {
    if (!guard.allows()) return;
    guard.killed(id);
    props.onKill(id);
  };
  const onRestart = (id: number) => {
    if (guard.allowsRestart(id)) props.onRestart(id);
  };
  const onRename = (id: number) => {
    if (guard.allows()) props.onRenameStart(id);
  };
  /**
   * Alt+Up / Alt+Down on a row: one place up or down within its group; the focus stays on the
   * moved row.
   */
  const onRowKey = (event: React.KeyboardEvent<HTMLElement>, id: number) => {
    const step = rowMoveStep(event);
    if (step === null) return;
    event.preventDefault();
    // A folded link group box is passed in one step, as it shows as one item.
    const folded = foldedMembers(props.links, (key) => !props.closedAgentGroups.includes(key));
    const target = groupStepIndex(sessions, id, step, props.grouping, folded);
    if (target === null) return;
    props.onMove(id, target);
    // React moves the row's element; moving a focused node in the DOM can drop its focus.
    requestAnimationFrame(() => {
      root.current
        ?.querySelector<HTMLElement>(`[data-session-row="${String(id)}"] button`)
        ?.focus();
    });
  };
  /** Classes of a row while a session is dragged: the dragged one fades, one shows the line. */
  const dragClass = (id: number) => {
    const drag = props.drag;
    if (drag === null) return "";
    if (drag.id === id) return "dragging";
    if (drag.line?.id === id) return `drop-${drag.line.edge}`;
    return "";
  };
  // No peek while a row is dragged or renamed: both need the mouse and the eye on the list.
  const peekState = useSessionPeek(props.drag === null && props.renamingId === null);
  const { peek } = peekState;
  const peekSession = peek === null ? undefined : sessions.find((s) => s.id === peek.id);
  /** A session on screen anyway (active or in a pane) peeks without its terminal lines. */
  const peekOnScreen =
    peekSession !== undefined &&
    (peekSession.id === activeId || props.placements.has(peekSession.id));
  /** The peeked session's numbers, for its outlier note; the row itself shows CPU, RAM and GPU. */
  const peekResources = useSessionResources(peekSession?.id ?? -1);
  const peekContext = useSessionContext(peekSession?.id ?? -1);
  // Once per layout, not per row and render.
  const calm = useCalm();
  const plan = useMemo(
    () => planRow(calm ? calmRowLayout(props.rowLayout) : props.rowLayout),
    [props.rowLayout, calm],
  );
  const peekCost = useSessionCost(peekSession?.id ?? -1);
  const peekOverLimit = useSessionOverCostLimit(peekSession?.id ?? -1);
  const costLimit = useSessionCostLimit();
  /** Mouse handlers of a session row for the peek. */
  const peekHandlers = (id: number): PeekEvents => ({
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => {
      peekState.enter(id, event.currentTarget);
    },
    onMouseLeave: peekState.leave,
    onPointerDownCapture: peekState.leave,
  });

  // "Show last lines" from the session menu, once per request.
  const peekRequest = props.peekRequest;
  const { show: showPeek } = peekState;
  const { onActivate } = props;
  useEffect(() => {
    if (peekRequest === null) return;
    const row = root.current?.querySelector<HTMLElement>(
      `[data-session-row="${String(peekRequest.id)}"]`,
    );
    if (row == null || !showPeek(peekRequest.id, row)) onActivate(peekRequest.id);
    // Only a new request opens it; a changed callback does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peekRequest]);

  useEffect(() => {
    if (!refocusToggle.current) return;
    refocusToggle.current = false;
    toggleButton.current?.focus();
  }, [collapsed]);

  // The active session stays in sight, also after switching by shortcut or from quick access.
  useEffect(() => {
    if (activeId === null) return;
    root.current
      ?.querySelector(`[data-session-row="${String(activeId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeId, collapsed]);

  // Sessions lead with their project folder; worktree rows keep their branch-named titles.
  const ordinary = sessions.filter((s) => s.worktree === undefined);
  const folderLabels = sessionLabels(ordinary, (id) => profileById.get(id)?.name);
  /** Both lines of a session's status; the same text for the row and the rail's tooltip. */
  const lines = (session: SessionView) => {
    const state = attention.get(session.id) ?? "idle";
    const label = folderLabels.get(session.id) ?? null;
    const waitingSince = props.longWaits.get(session.id) ?? null;
    const statusNow =
      waitingSince === null ? now : Math.max(now, waitingSince + (props.waitThresholdMs ?? 0));
    return {
      status: statusLine(
        statusSubject(label, profileById.get(session.profileId)?.name, session.title),
        session,
        state,
        props.activityOf(session.id, now),
        statusNow,
        t,
        props.language,
        props.reasons.get(session.id) ?? null,
        props.stalls.get(session.id) ?? null,
        waitingSince,
      ),
      // A worktree's folder name repeats its branch; the repository's name says more.
      detail: detailLine(
        session.worktree ? { ...session, cwd: session.worktree.repoRoot } : session,
        props.branches.get(session.cwd) ?? null,
        now,
        props.language,
      ),
    };
  };
  const waitingIn = (list: readonly SessionView[]) =>
    list.filter((s) => attention.get(s.id) === "attention").map((s) => s.id);
  const agentOpen = (key: string) => !props.closedAgentGroups.includes(key);
  const groups = agentGroups(sessions, props.grouping);
  /**
   * Each group's rows cut into runs: a link group's members that follow each other share a box
   * (linkBoxes.ts). A folded group shows none.
   */
  const runsOf = (group: (typeof groups)[number]) =>
    linkRuns(shownSessions(group.sessions, agentOpen(group.key)), props.links);
  /** Rows on screen: folded groups show none, folded link group boxes only their head. */
  const shown = groups.flatMap((group) => runRowsShown(runsOf(group), agentOpen));
  /** Group header menu (right click or context menu key): how to group, at this point. */
  const [groupingMenu, setGroupingMenu] = useState<{
    x: number;
    y: number;
    from: HTMLElement;
  } | null>(null);
  // Waiting sessions scrolled out of view: a calm hint at that edge of the list. Rows in a folded
  // program group are not there to scroll to; their group's header shows them instead.
  const sessionList = useRef<HTMLUListElement>(null);
  const edgeHints = useWaitingEdges(
    sessionList,
    shown.map((s) => s.id),
    waitingIn(shown),
    !collapsed,
  );
  const revealRow = (id: number) => {
    root.current
      ?.querySelector(`[data-session-row="${String(id)}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  };

  /** Folder menu of the rail, opened from the program picker's first row. */
  const [railFolderMenu, setRailFolderMenu] = useState<{ x: number; y: number } | null>(null);
  const chosen = target.source === "chosen";
  /** Team only where a worktree is possible; otherwise the next start is private. */
  const teamOff = !teamPossible(props.worktree);
  const mode: StartMode = teamOff ? "private" : props.startMode;
  /** Team chosen without a team to be in: the plan's note stands where the programs would. */
  const teamPlanShown = mode === "team" && !teamOffered;
  /** The rail's version of `TeamPlanNote`: the sentence, "See plans" and, signed out, "Sign in". */
  const teamPlanItems = (): PopupItem[] => [
    {
      type: "note",
      key: "team-plan",
      label: signedIn ? t("teamPlan.text") : `${t("teamPlan.text")} ${t("teamPlan.signedOut")}`,
      describes: "mode-team",
    },
    {
      type: "action",
      key: "team-plan-see",
      label: t("teamPlan.seePlans"),
      run: () => {
        void openPricing();
      },
    },
    ...(signedIn
      ? []
      : [
          {
            type: "action",
            key: "team-plan-sign-in",
            label: t("account.signIn"),
            run: openTeamToSignIn,
          } as const,
        ]),
  ];
  const targetTitle = targetTooltip(target, t);
  const targetName = target.path === null ? t("sidebar.pickCwd") : folderName(target.path);
  const targetParent = target.path === null ? null : parentFolder(target.path);
  /** Branch of the target, when a running session in that folder already told it; no extra git call. */
  const targetBranch = target.path === null ? null : (props.branches.get(target.path) ?? null);
  /** Props every folder menu shares; position, anchor and closing differ per place. */
  const folderMenuProps = {
    target: target.path,
    running: props.runningProjects,
    folders: props.folders,
    onSelect: props.onSelectCwd,
    onChoose: props.onPickCwd,
    onToggleFavorite: props.onToggleFavorite,
    onForget: props.onForgetFolder,
    onMoveFavorite: props.onMoveFavorite,
  };

  /** Mouse (detail > 0): focus to the terminal. Keyboard (detail 0): focus stays on the button. */
  const onToggleClick = (event: React.MouseEvent) => {
    if (event.detail > 0) {
      props.onToggleCollapsed();
      props.onFocusTerminal();
    } else {
      refocusToggle.current = true;
      props.onToggleCollapsed();
    }
  };
  const open = (group: SidebarGroup) => !props.closedGroups.includes(group);
  const waitingCount = sessions.filter((s) => attention.get(s.id) === "attention").length;
  const appVersion = props.version === null ? "" : displayVersion(props.version, t("version.beta"));
  const toggleKeys = formatShortcut(SHORTCUT_LABELS.toggleSidebar, t);
  const waitingText = t("sidebar.waitingCount", { count: waitingCount });
  const chipOf = (session: SessionView) =>
    sessionChip(
      session,
      attention.get(session.id) ?? "idle",
      props.reasons.get(session.id) ?? null,
      runsAgent(profileById.get(session.profileId)?.command, session.kind),
    );
  // The peek says the output rate in words (rows have no tooltip): live, or the last response's.
  const peekSpeed = useSessionOutputRate(peekSession?.id ?? -1);
  // Where the session stands, whole: the row cuts the task or leaves the recap out.
  const peekRecap = recapNotes(useSessionRecap(peekSession?.id ?? null), props.language, t);
  const toggleLabel = collapsed ? t("sidebar.expand") : t("sidebar.collapse");
  /** Round button on the sidebar's right edge; the same place collapsed and expanded. */
  const edgeToggle = (
    <button
      ref={toggleButton}
      type="button"
      className={collapsed ? "edge-toggle collapsed" : "edge-toggle"}
      aria-label={toggleLabel}
      aria-expanded={!collapsed}
      title={`${toggleLabel} (${toggleKeys})`}
      onClick={onToggleClick}
    >
      <ChevronIcon size={12} />
    </button>
  );
  const footer = (
    <SidebarFooter
      collapsed={collapsed}
      teamOpen={props.teamOpen}
      onToggleTeam={props.onToggleTeam}
      onOpenAccount={props.onOpenAccount}
      onOpenSettings={props.onOpenSettings}
      appearance={props.appearance}
      appearanceSetting={props.appearanceSetting}
      systemAppearance={props.systemAppearance}
      onAppearance={props.onAppearance}
      onAppearanceSettings={props.onAppearanceSettings}
    />
  );
  const peekView =
    peek === null || peekSession === undefined ? null : (
      <SessionPeek
        key={peek.id}
        anchor={peek}
        title={[
          peekSession.marker?.emoji,
          folderLabels.get(peekSession.id)?.primary ?? peekSession.title,
        ]
          .filter(Boolean)
          .join(" ")}
        status={lines(peekSession).status.full}
        // Rows have no tooltip: what they only hint at is spelled out here.
        notes={peekNotes({
          overlap: props.overlaps.get(peekSession.id),
          gateOff: gateHint(peekSession.gate, t),
          exit: exitDetail(peekSession, t),
          costLimit:
            peekOverLimit === null || costLimit === null
              ? null
              : costLimitNote(peekOverLimit, costLimit, props.language, t),
          recapQuestion: peekRecap.question,
          tests: peekRecap.tests,
          task: peekRecap.task,
          queued: queuedNote(
            props.queued.get(peekSession.id),
            chipOf(peekSession) === "asks",
            t,
            now,
            props.language,
          ),
          outlier: peekResources?.outlier === true ? t("session.outlier") : null,
          // Load and context the row leaves out are spelled out here.
          ...(plan.peekLoad
            ? {
                load:
                  peekResources === undefined || peekSession.status === "exited"
                    ? null
                    : loadSummary(resourceParts(peekResources, props.language), {
                        cpu: t("system.cpu"),
                        memory: t("system.memory"),
                        gpu: t("system.gpu"),
                      }),
              }
            : {}),
          ...(plan.peekContext
            ? {
                context:
                  peekContext === undefined ? null : contextHint(peekContext, props.language, t),
              }
            : {}),
          speed: peekSpeed === undefined ? null : outputRateHint(peekSpeed, props.language, t),
          cost: costNote(peekCost, props.language, t),
          devServer: props.devServers.get(peekSession.id),
          program: programLine(profileById.get(peekSession.profileId), versions),
          model:
            shownModel(
              peekSession.model,
              peekContext?.model,
              profileById.get(peekSession.profileId),
              t,
            )?.title ?? null,
          cwd: peekSession.cwd,
        })}
        badge={
          <SessionLook
            look={badgeFor(peekSession.profileId)}
            session={peekSession}
            programName={profileById.get(peekSession.profileId)?.name ?? peekSession.profileId}
          />
        }
        edge={edgeClass(
          rowEdge(peekSession, attention.get(peekSession.id) ?? "idle", chipOf(peekSession)),
        )}
        readLines={peekOnScreen ? null : () => props.peekLines(peekSession.id)}
      />
    );

  if (collapsed) {
    // First the target (opens the folder menu), then the programs, then runnable updates.
    const programItems: PopupItem[] = [
      {
        type: "action",
        key: "target",
        label: t("start.inFolder", { folder: targetName }),
        ...(chosen ? { detail: t("start.sourceChosen") } : {}),
        title: targetTitle,
        icon: <FolderIcon size={14} />,
        run: () => {
          // Opens where the program picker was.
          setRailFolderMenu(programMenu);
        },
      },
      { type: "separator", key: "sep-mode" },
      // The switch of the expanded sidebar as two entries; choosing one closes the menu.
      {
        type: "action",
        key: "mode-private",
        label: t("start.private"),
        title: t("start.privateHint"),
        current: mode === "private",
        run: () => {
          props.onStartMode("private");
        },
      },
      {
        type: "action",
        key: "mode-team",
        label: t("start.team"),
        title: teamOff ? t("start.teamNoRepo") : t("start.teamHint"),
        icon: <TeamIcon size={14} />,
        current: mode === "team",
        disabled: teamOff,
        run: () => {
          props.onStartMode("team");
        },
      },
      ...(teamOff
        ? [
            {
              type: "note",
              key: "no-team",
              label: t("start.teamNoRepo"),
              describes: "mode-team",
            } as const,
          ]
        : []),
      { type: "separator", key: "sep-programs" },
      ...(teamPlanShown ? teamPlanItems() : []),
      ...startable
        .filter((profile) => !teamPlanShown && listedFor(mode, profile))
        .map((profile): PopupItem => {
          const version = versions.get(profile.id);
          return {
            type: "action",
            key: profile.id,
            label: profile.name,
            ...(version === undefined ? {} : { detail: version }),
            icon: <Badge look={badgeFor(profile.id)} />,
            run: () => {
              props.onStart(profile);
            },
          };
        }),
    ];
    const updatable = startable.filter((profile) => runnableUpdate(props.updates, profile.id));
    if (updatable.length > 0) {
      programItems.push({ type: "separator", key: "sep-updates" });
      for (const profile of updatable) {
        const entry = props.updates.get(profile.id);
        const latest = entry?.latest ?? "";
        const installed = entry?.installed ?? "?";
        programItems.push({
          type: "action",
          key: `update:${profile.id}`,
          label: t("update.runFor", { name: profile.name }),
          detail: props.updatingPrograms.has(profile.id)
            ? t("update.running")
            : `${installed} → ${latest}`,
          title: [
            t("update.runFromTo", { name: profile.name, installed, latest }),
            entry?.needsAdmin === true ? t("update.needsAdmin") : "",
          ]
            .filter(Boolean)
            .join("\n"),
          icon: <DownloadIcon size={14} />,
          run: () => {
            props.onRequestUpdate(profile.id);
          },
        });
      }
    }
    const newKeys = formatShortcut(SHORTCUT_LABELS.newSession, t);
    /** The rail lists every session; a run of a link group stops at a group's divider. */
    const railEdges = linkRailEdges(
      sessions.map((s) => ({ id: s.id, section: sessionGroupKey(s, props.grouping) })),
      props.links,
    );
    return (
      <aside className="sidebar collapsed" ref={root} onScrollCapture={peekState.leave}>
        {/* The menu sits in a head as tall as the expanded header, so the line below it and the
            round toggle on it stay at the same height in both states. */}
        <div className="rail-head">
          <AppMenu groups={appMenuGroups(props.menu, t)} onClose={props.onMenuClose} />
        </div>
        <div className="sidebar-rule" aria-hidden="true" />
        <div className="rail-top">
          <span className="rail-logo" title={`Hangar ${appVersion}`.trim()}>
            <HangarLogo size={20} />
          </span>
          {sessions.length > 0 && <HomeButton shown={props.homeShown} onHome={props.onHome} />}
          {props.brain != null && <BrainButton {...props.brain} />}
          {/* Number of waiting sessions, also when the list scrolls; a ring, not color alone. */}
          {waitingCount > 0 && (
            <span className="rail-waiting" title={waitingText}>
              <span className="dot attention" aria-hidden="true" />
              <span className="rail-waiting-count" aria-hidden="true">
                {waitingCount > 9 ? "9+" : waitingCount}
              </span>
              <span className="sr-only">{waitingText}</span>
            </span>
          )}
        </div>
        {edgeToggle}
        <ul className="rail-sessions" data-session-list="">
          {sessions.map((session, index) => {
            // The same name as the expanded row's title; the status names the program after it:
            // "hangar · Claude Code is working".
            const label = folderLabels.get(session.id);
            const name = label?.byFolder === true ? label.primary : session.title;
            const state = attention.get(session.id) ?? "idle";
            const status = lines(session).status.full;
            const chip = chipOf(session);
            const placement = props.placements.get(session.id);
            const placeText = placement === undefined ? "" : placementText(t, placement);
            // Messages from partner projects wait on the row; collapsed, only this mark shows it.
            const waitingCount =
              (props.inbox.get(session.id)?.length ?? 0) +
              (props.linkInbox.get(session.id)?.length ?? 0) +
              (props.noteSends.get(session.id)?.length ?? 0);
            const link = props.links.get(session.id);
            const railPiece = railEdges.get(session.id);
            const className = [
              "rail-session",
              session.id === activeId ? "active" : "",
              state === "attention" ? "attention" : "",
              lookClass(rowLook(session, state, chip)),
            ];
            const group = sessionGroupKey(session, props.grouping);
            const previous = sessions[index - 1];
            // A thin line where the next group's sessions begin, as its header does expanded.
            const divider =
              previous !== undefined && sessionGroupKey(previous, props.grouping) !== group;
            return (
              <Fragment key={session.id}>
                {divider && <li className="rail-divider" aria-hidden="true" />}
                <li
                  data-session-row={session.id}
                  data-session-group={group}
                  {...peekHandlers(session.id)}
                  className={[
                    dragClass(session.id),
                    session.worktree === undefined ? "" : "rail-worktree",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <button
                    type="button"
                    className={className.filter(Boolean).join(" ")}
                    aria-label={[
                      session.marker?.emoji,
                      session.marker?.icon == null
                        ? ""
                        : markerIconName(session.marker.icon, getCurrentLanguage()),
                      name,
                      status,
                      props.overlaps.get(session.id),
                      props.queued.has(session.id) ? t("queue.marker") : "",
                      waitingCount > 0 ? t("inbox.marker", { count: waitingCount }) : "",
                      link === undefined ? "" : linkMarkText(link, t),
                      placeText,
                      markerColorText(session.marker, t),
                    ]
                      .filter(Boolean)
                      .join(", ")}
                    aria-current={session.id === activeId ? "true" : undefined}
                    // The aria-label hides the button's content: the sub-agent count is read
                    // from its own text, which exists only while sub-agents run.
                    aria-describedby={railCountId(session.id)}
                    onClick={() => {
                      props.onActivate(session.id);
                    }}
                    onPointerDown={(event) => {
                      props.onDragStart(session.id, event);
                    }}
                    onKeyDown={(event) => {
                      onRowKey(event, session.id);
                    }}
                    onContextMenu={(event) => {
                      openSessionMenu(event, session.id, props.onSessionMenu);
                    }}
                  >
                    <span className="row-pulse" aria-hidden="true" />
                    <SessionLook look={badgeFor(session.profileId)} session={session} crop="full" />
                    {session.marker?.color != null && (
                      <span
                        className="rail-marker"
                        style={{ background: session.marker.color }}
                        aria-hidden="true"
                      />
                    )}
                    {session.marker?.icon != null && (
                      <span
                        className="rail-emoji rail-icon"
                        style={
                          session.marker.color === null
                            ? undefined
                            : { color: session.marker.color }
                        }
                        aria-hidden="true"
                      >
                        <MarkerIcon id={session.marker.icon} size={11} />
                      </span>
                    )}
                    {session.marker?.emoji != null && (
                      <span className="rail-emoji" aria-hidden="true">
                        {session.marker.emoji}
                      </span>
                    )}
                    <RailSubAgentCount
                      sessionId={session.id}
                      cliSessionId={session.cliSessionId ?? null}
                      exited={session.status === "exited"}
                    />
                    {waitingCount > 0 && (
                      <span className="rail-waiting" aria-hidden="true">
                        {waitingCount}
                      </span>
                    )}
                    {props.overlaps.has(session.id) && (
                      <span className="rail-overlap" aria-hidden="true">
                        <OverlapIcon size={10} />
                      </span>
                    )}
                    {railShowsChip(chip) ? (
                      <span className="rail-chip">
                        <StatusChip kind={chip} compact />
                      </span>
                    ) : (
                      <span
                        className={`rail-dot dot ${state === "attention" ? "attention" : session.status}`}
                      />
                    )}
                  </button>
                  {/* A link group's run: a colored edge beside the badges; the button names it. */}
                  {railPiece !== undefined && <LinkRailEdge piece={railPiece} />}
                </li>
              </Fragment>
            );
          })}
        </ul>
        {startable.length > 0 && (
          <button
            ref={newButton}
            type="button"
            className="icon-button rail-new"
            aria-label={t("sidebar.newSession")}
            aria-haspopup="menu"
            aria-expanded={programMenu !== null}
            title={`${t("sidebar.newSession")} (${newKeys})`}
            onClick={(event) => {
              if (programMenu !== null) {
                setProgramMenu(null);
                return;
              }
              const rect = event.currentTarget.getBoundingClientRect();
              setProgramMenu({ x: rect.right + 6, y: rect.top });
            }}
          >
            <PlusIcon />
          </button>
        )}
        {programMenu !== null && (
          <PopupMenu
            items={programItems}
            label={t("sidebar.newSession")}
            position={programMenu}
            anchor={newButton}
            onClose={() => {
              setProgramMenu(null);
              // Focus goes to the terminal only if nothing else took it (the folder menu).
              props.onMenuClose();
            }}
          />
        )}
        {railFolderMenu !== null && (
          <FolderMenu
            {...folderMenuProps}
            position={railFolderMenu}
            anchor={newButton}
            onClose={(reason) => {
              setRailFolderMenu(null);
              if (reason === "dismiss") newButton.current?.focus();
              else props.onMenuClose();
            }}
          />
        )}
        <div className="rail-bottom">
          {update.kind === "available" && (
            <button
              type="button"
              className="icon-button rail-update"
              aria-label={t("update.available", {
                version: displayVersion(update.update.version, t("version.beta")),
              })}
              title={t("update.available", {
                version: displayVersion(update.update.version, t("version.beta")),
              })}
              onClick={props.onToggleCollapsed}
            >
              <DownloadIcon />
            </button>
          )}
          {footer}
        </div>
        {peekView}
      </aside>
    );
  }

  const newSessionOpen = open("newSession");
  // The open groups below the sessions keep their own heights, fitted to the sidebar's room.
  const wantedHeights: GroupHeights = {};
  if (props.brainDock != null && open("secondBrain")) {
    wantedHeights.secondBrain = props.groupHeights.secondBrain;
  }
  const recentCount = props.recentSessions.length + props.workStates.length;
  if (recentCount > 0 && open("recentlyOpened")) {
    wantedHeights.recentlyOpened = props.groupHeights.recentlyOpened;
  }
  if (newSessionOpen) wantedHeights.newSession = props.groupHeights.newSession;
  const groupCaps: GroupHeights =
    recentContent === undefined ? {} : { recentlyOpened: recentContent };
  const shownHeights = fitGroupHeights(wantedHeights, groupRoom, groupCaps);
  /**
   * Moves the line on `group`'s top edge by `delta` from where the drag began (layout.ts
   * dragGroupHeights) and remembers what changed: the groups whose height moved, and any group a
   * short window holds below its remembered height, so the next fit shows the same. A move that
   * changes nothing writes nothing.
   */
  const moveGroupLine = (
    drag: { group: SidebarGroup; start: GroupHeights; room: number; written: Set<SidebarGroup> },
    delta: number,
  ) => {
    const next = dragGroupHeights(drag.group, drag.start, delta, drag.room, groupCaps);
    const moved = SIDEBAR_GROUPS.filter((group) => next[group] !== drag.start[group]);
    if (moved.length === 0 && drag.written.size === 0) return;
    const store: GroupHeights = {};
    for (const group of SIDEBAR_GROUPS) {
      const height = next[group];
      if (height === undefined) continue;
      const { min, max } = groupLimits(group, groupCaps);
      const held = Math.min(Math.max(props.groupHeights[group], min), max) !== drag.start[group];
      if (moved.includes(group) || drag.written.has(group) || held) {
        store[group] = height;
        drag.written.add(group);
      }
    }
    props.onGroupHeights(store);
  };
  /** A keyboard step or the reset: a drag of its own from the heights shown now. */
  const stepGroupLine = (group: SidebarGroup, delta: number) => {
    moveGroupLine({ group, start: shownHeights, room: groupRoom, written: new Set() }, delta);
  };
  /** The splitter on an open group's top edge; dragging it up makes the group taller. */
  const groupSplitter = (group: SidebarGroup, label: string) => {
    const height = shownHeights[group];
    if (height === undefined) return null;
    return (
      <Splitter
        orientation="horizontal"
        value={height}
        direction={-1}
        label={label}
        onDragStart={() => {
          groupDrag.current = { group, start: shownHeights, room: groupRoom, written: new Set() };
        }}
        onDragEnd={() => {
          groupDrag.current = null;
        }}
        onChange={(next) => {
          // The splitter counts a drag from the height it began at, as the snapshot does.
          const drag = groupDrag.current;
          if (drag?.group === group) moveGroupLine(drag, next - (drag.start[group] ?? next));
          else stepGroupLine(group, next - height);
        }}
        onReset={() => {
          const reset = GROUP_HEIGHT[group].default;
          stepGroupLine(group, reset - height);
          // Recently opened shows no more than its rows, yet remembers the default, so it grows
          // back to it as rows come. It gives way first, so the fit never takes this from others.
          if (groupLimits(group, groupCaps).max < reset) props.onGroupHeights({ [group]: reset });
        }}
      />
    );
  };
  const subAgentTree = props.subAgentTree;
  // Project groups are named by their folder, with parent folders where two would read the same.
  const projectPaths = groups.flatMap((group) => (group.path === null ? [] : [group.path]));
  const projectNames = new Map(
    distinctNames(projectPaths).map((name, index) => [projectPaths[index] ?? "", name]),
  );
  const openGroupingMenu = (event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    const from = event.currentTarget;
    if (event.button === 2 || event.clientX !== 0 || event.clientY !== 0) {
      setGroupingMenu({ x: event.clientX, y: event.clientY, from });
      return;
    }
    const rect = from.getBoundingClientRect();
    setGroupingMenu({ x: rect.left + 24, y: rect.bottom, from });
  };
  /**
   * Hangar Drive's and Hangar Note's logos at the end of a project group's header
   * (hangarDrive.ts `headerDrive`, hangarNote.ts `headerNote`).
   */
  const groupDrive = (groupSessions: readonly SessionView[]) => {
    const shown = headerDrive(
      props.drivePlace,
      groupSessions.map((session) => session.id),
      props.driveMarks,
    );
    const noteId = headerNote(
      props.notePlace,
      groupSessions.map((session) => session.id),
      props.noteFolders,
    );
    if (shown === null && noteId === null) return null;
    return (
      <>
        {shown !== null && (
          <DriveMarkView
            mark={shown.mark}
            className="in-header"
            onBackUp={() => {
              props.onBackUpWithDrive(shown.id);
            }}
          />
        )}
        {noteId !== null && (
          <NoteMarkView
            className="in-header"
            onNewNote={() => {
              props.onNewHangarNote(noteId);
            }}
          />
        )}
      </>
    );
  };
  /** A session's items in its group: its row, the messages waiting below it, its sub-agent tree. */
  const sessionItems = (
    session: SessionView,
    groupKey: string,
    project: string | null,
    last: boolean,
    flow: { live: readonly number[]; end: number | null },
  ) => {
    const tree = subAgentTree?.sessionId === session.id ? subAgentTree : null;
    // With a tree below the row, "drop after" draws its line below the tree.
    const drag = dragClass(session.id);
    const rowDrag = tree !== null && drag === "drop-after" ? "" : drag;
    const treeDrag = tree !== null && drag !== "drop-before" ? drag : "";
    return (
      <Fragment key={session.id}>
        <SessionItem
          lines={lines(session)}
          label={folderLabels.get(session.id) ?? null}
          session={session}
          groupKey={groupKey}
          last={last}
          badge={project === null ? null : badgeFor(session.profileId)}
          active={session.id === activeId}
          state={attention.get(session.id) ?? "idle"}
          chip={chipOf(session)}
          editing={props.renamingId === session.id}
          dragClass={rowDrag}
          flow={{ live: flow.live.includes(session.id), end: flow.end === session.id }}
          placement={props.placements.get(session.id) ?? null}
          peekEvents={peekHandlers(session.id)}
          selected={chosenIds.has(session.id)}
          onSelectClick={onSelectClick}
          {...props}
          onClose={onClose}
          onKill={onKill}
          onRestart={onRestart}
          onRenameStart={onRename}
          onRowKey={onRowKey}
          plan={plan}
        />
        {/* Messages from partner projects wait below the row, as an item of their own so the
            row's layout and its hover actions stay as they are. */}
        {props.inbox.has(session.id) && props.renamingId !== session.id && (
          <li className="waiting-messages-row">
            <WaitingMessages
              messages={props.inbox.get(session.id) ?? []}
              sends={props.inboxSends}
              generation={props.cardsKey}
              language={props.language}
              session={session.id}
              onSend={(messageId, submit) => {
                props.onInboxPaste(session.id, messageId, submit);
              }}
              onCancel={props.onInboxCancel}
              onDiscard={props.onInboxDiscard}
            />
          </li>
        )}
        {/* Messages from members of its link group that wait for a click. */}
        {props.linkInbox.has(session.id) && props.renamingId !== session.id && (
          <li className="waiting-messages-row">
            <WaitingMessages
              messages={props.linkInbox.get(session.id) ?? []}
              sends={props.linkSends}
              generation={props.cardsKey}
              language={props.language}
              session={session.id}
              pasteOnly={false}
              stack={{
                onSendAll: (messageIds) => {
                  props.onLinkSendAll(session.id, messageIds);
                },
                onDiscardAll: props.onLinkDiscardAll,
              }}
              onSend={(messageId, submit) => {
                props.onLinkPaste(session.id, messageId, submit);
              }}
              onCancel={props.onLinkCancel}
              onDiscard={props.onLinkDiscard}
            />
          </li>
        )}
        {/* Texts Hangar Note sent into this session: "Paste" only, never Enter. */}
        {props.noteSends.has(session.id) && props.renamingId !== session.id && (
          <li className="waiting-messages-row">
            <WaitingMessages
              messages={props.noteSends.get(session.id) ?? []}
              sends={props.noteSendRuns}
              generation={props.cardsKey}
              language={props.language}
              session={session.id}
              enter={false}
              onSend={(sendId) => {
                props.onNoteSendPaste(session.id, sendId);
              }}
              onCancel={props.onNoteSendCancel}
              onDiscard={props.onNoteSendDiscard}
            />
          </li>
        )}
        {/* The tree belongs to the row above it; as its own item, the row's layout stays. Below a
            middle row, the program group's guide line runs on past it. */}
        {tree !== null && (
          <li
            className={["subagent-tree-row", last ? "" : "tree-continues", treeDrag]
              .filter(Boolean)
              .join(" ")}
          >
            <SubAgentTree
              sessionId={session.id}
              sessionTitle={session.title}
              cwd={session.cwd}
              watchKey={tree.watchKey}
              picked={props.subAgentsOpen === session.id ? props.subAgentPick : null}
              hidden={tree.hidden}
              open={tree.open}
              onToggle={props.onToggleSubAgentTree}
              onShow={props.onShowSubAgent}
              onDismiss={props.onDismissSubAgents}
            />
          </li>
        )}
      </Fragment>
    );
  };
  /** Messages below a session's row that wait for a click. */
  const messagesBelow = (id: number) =>
    (props.inbox.get(id)?.length ?? 0) +
    (props.linkInbox.get(id)?.length ?? 0) +
    (props.noteSends.get(id)?.length ?? 0);
  /**
   * The sessions, one group per program or project folder whose rows hang off its header like a
   * tree; the sub-agent tree hangs below the active row. A link group's members that follow each
   * other sit in a box in the group's color (LinkMark.tsx `LinkBox`); the tree runs on through it.
   */
  const programGroups = () =>
    groups.map((agents) => {
      const open = agentOpen(agents.key);
      const groupRows = shownSessions(agents.sessions, open);
      const shownIds = new Set(groupRows.map((s) => s.id));
      const hiddenWaiting = waitingIn(agents.sessions.filter((s) => !shownIds.has(s.id))).length;
      const groupProfile = profileById.get(agents.profileId);
      const project = agents.path;
      const runs = runsOf(agents);
      const rowsShown = runRowsShown(runs, agentOpen);
      // The tree ends at the last row on screen, or at the head of a folded box after it.
      const lastRun = runs[runs.length - 1];
      const lastId = treeEndRow(runs, agentOpen);
      // Tree flow: the way from the header to every working session lights up (TreeFlowView.tsx).
      const flow = litRows(
        `group:${agents.key}`,
        rowsShown,
        (s) => s.id,
        (s) => chipOf(s) === "working",
      );
      const items = (session: SessionView) =>
        sessionItems(session, agents.key, project, session.id === lastId, flow);
      return (
        <AgentGroupSection
          key={agents.key}
          groupKey={agents.key}
          name={
            project !== null
              ? (projectNames.get(project) ?? folderName(project))
              : (groupProfile?.name ?? agents.sessions[0]?.title ?? agents.profileId)
          }
          look={project === null ? badgeFor(agents.profileId) : null}
          {...(project === null ? {} : { path: project })}
          count={agents.sessions.length}
          open={open}
          hasRows={groupRows.length > 0}
          hiddenWaiting={hiddenWaiting}
          holdsActive={!open && agents.sessions.some((s) => s.id === activeId)}
          onToggle={props.onToggleAgentGroup}
          onMenu={openGroupingMenu}
          drive={project === null ? null : groupDrive(agents.sessions)}
        >
          {flow.end !== null && <TreeFlowTrunk live={flow.live} />}
          {runs.map((run) => {
            if (run.kind === "row") return items(run.row);
            const boxRows = run.rows;
            return (
              <LinkBox
                key={`link-${String(run.group)}-${String(boxRows[0]?.id ?? 0)}`}
                group={run.group}
                color={run.color}
                members={run.members}
                braked={run.braked}
                pending={props.linkPending.get(run.group) ?? NO_PENDING}
                menuOpen={props.linkGroupMenuOpen === run.group}
                onMenu={props.onLinkGroupMenu}
                open={agentOpen(run.key)}
                onToggle={() => {
                  props.onToggleAgentGroup(run.key);
                }}
                summary={linkBoxSummary(
                  boxRows.map((s) => s.id),
                  (id) => {
                    const session = boxRows.find((s) => s.id === id);
                    return {
                      waiting: attention.get(id) === "attention",
                      working: session !== undefined && chipOf(session) === "working",
                      messages: messagesBelow(id),
                    };
                  },
                  activeId,
                )}
                treeLast={run === lastRun}
              >
                {boxRows.map(items)}
              </LinkBox>
            );
          })}
        </AgentGroupSection>
      );
    });

  return (
    <aside className="sidebar" ref={root} onScrollCapture={peekState.leave}>
      <div className="sidebar-header">
        <AppMenu groups={appMenuGroups(props.menu, t)} onClose={props.onMenuClose} />
        <span className="brand">
          <HangarLogo />
          <span className="brand-name">Hangar</span>
          {props.version !== null && (
            <VersionText version={props.version} className="brand-version" />
          )}
        </span>
        {sessions.length > 0 && <HomeButton shown={props.homeShown} onHome={props.onHome} />}
        {props.brain != null && <BrainButton {...props.brain} />}
        <UpdatePillButton
          state={update}
          running={sessions.filter((s) => s.status !== "exited").length}
          restoresSessions={props.restoresSessions}
          onInstall={props.onInstallUpdate}
        />
      </div>
      {edgeToggle}
      {/* Decorative: separates the app's own controls from the sessions below. */}
      <div className="sidebar-rule" aria-hidden="true" />
      {props.waitingJump !== null && <WaitingJump {...props.waitingJump} />}

      {/* One group per program or project folder, top to bottom; together they take the free
          height and scroll. */}
      <div
        ref={sessionGroups}
        className="session-groups"
        {...rowAttributes(plan)}
        // Rows on one line (whatever the count): group headers set close as well (styles.css).
        data-one-line={plan.lines.length <= 1 ? "" : undefined}
      >
        <WaitingEdge edge="above" hint={edgeHints.above} onReveal={revealRow} />
        <ul
          className="session-list"
          data-session-list=""
          aria-label={t("sidebar.sessions")}
          ref={sessionList}
        >
          {sessions.length === 0 && (
            <li className="hint empty-hint">
              <span>{t("sidebar.noSessions")}</span>
              {props.onNewSession != null && (
                <button type="button" className="secondary-button" onClick={props.onNewSession}>
                  {t("menu.newSession")}
                </button>
              )}
            </li>
          )}
          {programGroups()}
        </ul>
        <WaitingEdge edge="below" hint={edgeHints.below} onReveal={revealRow} />
      </div>
      {/* A link group of the last run: link it again, or forget it. */}
      {props.relinkOffer !== null && (
        <RelinkOfferBar offer={props.relinkOffer} onDecide={props.onRelink} />
      )}
      {/* Rows selected with Ctrl or Cmd click: link them, or end the selection. */}
      {(linkPick.length > 0 || refused) && (
        <LinkSelectionBar
          count={linkPick.length}
          state={props.linkSelectionState(linkPick.map((s) => s.id))}
          refused={refused}
          clickLabel={selectClickLabel(t)}
          onLink={() => {
            props.onLinkSessions(linkPick.map((s) => s.id));
            setSelected(new Set());
          }}
          onClear={() => {
            setSelected(new Set());
            setRefused(false);
          }}
        />
      )}
      {groupingMenu !== null && (
        <PopupMenu
          items={[
            { type: "heading", key: "heading", label: t("sidebar.groupBy") },
            ...SESSION_GROUPINGS.map((by): PopupItem => ({
              type: "action",
              key: by,
              label: t(by === "program" ? "sidebar.groupByProgram" : "sidebar.groupByProject"),
              current: props.grouping === by,
              run: () => {
                props.onGrouping(by);
              },
            })),
            { type: "separator", key: "row-lines-separator" },
            { type: "heading", key: "row-lines", label: t("rowLines.label") },
            ...ROW_LINE_COUNTS.map((count): PopupItem => ({
              type: "action",
              key: `row-lines-${String(count)}`,
              label: t(ROW_LINE_NAMES[count]),
              current: props.rowLines === count,
              run: () => {
                props.onRowLines(count);
              },
            })),
          ]}
          label={t("sidebar.groupMenu")}
          position={groupingMenu}
          onClose={(reason) => {
            const from = groupingMenu.from;
            setGroupingMenu(null);
            // The header may have moved or gone after regrouping; then the terminal takes it.
            if (reason === "dismiss" && from.isConnected) from.focus();
            else props.onMenuClose();
          }}
        />
      )}

      <UpdateNotice state={update} onDismiss={props.onDismissUpdate} />

      {/* The machine's load, one row above New session; gone while the setting is off. */}
      {!calm && <SystemBar language={props.language} />}

      {/* Each open group below has a splitter on its top edge and a height of its own; the
          sessions take what they leave. */}
      {props.brainDock != null && (
        <>
          {groupSplitter("secondBrain", t("sidebar.brainHeight"))}
          {props.brainDock(shownHeights.secondBrain)}
        </>
      )}

      {recentCount > 0 && (
        <>
          {groupSplitter("recentlyOpened", t("sidebar.recentHeight"))}
          <GroupSection
            group="recentlyOpened"
            title={t("recentlyOpened.title")}
            open={open("recentlyOpened")}
            className="recent-group"
            sectionRef={recentSection}
            height={shownHeights.recentlyOpened}
            onToggle={props.onToggleGroup}
          >
            <WorkStateList
              entries={props.workStates}
              badgeFor={badgeFor}
              programName={(id) => profileById.get(id)?.name ?? id}
              language={props.language}
              now={now}
              onOpen={props.onOpenWorkState}
              onRename={props.onRenameWorkState}
              onRemove={(state) => {
                if (recentCount === 1) props.onMenuClose();
                props.onRemoveWorkState(state);
              }}
            />
            <RecentSessionList
              entries={props.recentSessions}
              badgeFor={badgeFor}
              programName={(id) => profileById.get(id)?.name ?? id}
              profileFor={(id) => profileById.get(id)}
              language={props.language}
              now={now}
              onReopen={props.onReopenRecent}
              onRemove={(entry) => {
                // The last one takes the group with it: the focus goes back to the terminal.
                if (recentCount === 1) props.onMenuClose();
                props.onRemoveRecent(entry);
              }}
            />
          </GroupSection>
        </>
      )}

      {groupSplitter("newSession", t("sidebar.footerHeight"))}
      <GroupSection
        group="newSession"
        title={t("sidebar.newSession")}
        open={newSessionOpen}
        className={newSessionOpen ? "new-session" : "new-session closed"}
        height={shownHeights.newSession}
        onToggle={props.onToggleGroup}
      >
        <div className={chosen ? "cwd-row chosen" : "cwd-row"}>
          <button
            ref={cwdButton}
            type="button"
            className="cwd"
            title={targetTitle}
            aria-haspopup="menu"
            aria-expanded={folderMenu !== null}
            onClick={(event) => {
              if (folderMenu !== null) {
                setFolderMenu(null);
                return;
              }
              const rect = event.currentTarget.getBoundingClientRect();
              setFolderMenu({ x: rect.left, y: rect.bottom + 4, flipAbove: rect.top - 4 });
            }}
          >
            <span className="cwd-icon" aria-hidden="true">
              <FolderIcon size={16} />
            </span>
            <span className="cwd-text">
              {/* The card says what it is by its look; the word stays for screen readers. */}
              <span className="sr-only">{t("sidebar.projectFolder")}</span>
              <span className="cwd-name">{targetName}</span>
              {(targetParent !== null || targetBranch !== null) && (
                <span className="cwd-sub">
                  {targetParent !== null && (
                    <span className="cwd-parent">{elideMiddle(targetParent, 34)}</span>
                  )}
                  {targetBranch !== null && (
                    <span className="cwd-branch">
                      <BranchIcon size={11} />
                      <span className="sr-only">
                        {t("session.branch", { branch: revealInvisible(targetBranch) })}
                      </span>
                      <span className="cwd-branch-name" aria-hidden="true">
                        <Revealed text={targetBranch} />
                      </span>
                    </span>
                  )}
                </span>
              )}
            </span>
            <span className="cwd-chevron" aria-hidden="true">
              <ChevronIcon size={12} />
            </span>
          </button>
          {chosen && (
            <button
              type="button"
              className="icon-button cwd-reset"
              aria-label={t("start.reset")}
              title={t("start.reset")}
              onClick={props.onResetTarget}
            >
              <CloseIcon size={12} />
            </button>
          )}
          <TemplatesMenu
            templates={props.templates}
            onStart={props.onStartTemplate}
            onRename={props.onRenameTemplate}
            onDelete={props.onDeleteTemplate}
            onSave={props.onSaveTemplate}
            onAction={props.onMenuClose}
          />
          {props.onOpenArena !== null && (
            <button
              type="button"
              className="icon-button cwd-templates"
              aria-label={t("arena.title")}
              title={`${t("arena.title")}: ${t("arena.hint")}`}
              onClick={props.onOpenArena}
            >
              <ArenaIcon size={15} />
            </button>
          )}
          {props.onStartFromIssue != null && (
            <button
              type="button"
              className="icon-button cwd-templates"
              aria-label={t("github.issueTitle")}
              title={`${t("github.issueTitle")}: ${t("github.issueButtonHint")}`}
              onClick={props.onStartFromIssue}
            >
              <IssueIcon size={15} />
            </button>
          )}
        </div>
        {addModel !== null && (
          <AddModelDialog
            server={addModel}
            onClose={() => {
              setAddModel(null);
              props.onMenuClose();
            }}
          />
        )}
        {removeModel !== null && (
          <RemoveModelDialog
            server={removeModel.server}
            model={removeModel.id}
            onRemoved={() => {
              setRemoveModel(null);
              props.onMenuClose();
            }}
            onClose={() => {
              setRemoveModel(null);
              props.onMenuClose();
            }}
          />
        )}
        {cloudPicker !== null && (
          <CloudModelPicker
            provider={cloudPicker.provider}
            program={cloudPicker.profile.name}
            efforts={profileRemoteEfforts(cloudPicker.profile)}
            top={topModels[cloudPicker.provider]?.models ?? []}
            onPick={(model, effort) => {
              const { profile, provider } = cloudPicker;
              setCloudPicker(null);
              rememberModel(provider, effort === undefined ? model : { ...model, effort });
              props.onStart(
                profile,
                effort === undefined
                  ? { source: provider, id: model.id }
                  : { source: provider, id: model.id, effort },
              );
            }}
            onClose={() => {
              setCloudPicker(null);
              props.onMenuClose();
            }}
          />
        )}
        {folderMenu !== null && (
          <FolderMenu
            {...folderMenuProps}
            position={folderMenu}
            flipAbove={folderMenu.flipAbove}
            anchor={cwdButton}
            onClose={(reason) => {
              setFolderMenu(null);
              // Escape returns to the button; a chosen folder returns to the terminal.
              if (reason === "dismiss") cwdButton.current?.focus();
              else props.onMenuClose();
            }}
          />
        )}
        <StartModeSwitch
          chosen={props.startMode}
          chance={props.worktree}
          onChange={props.onStartMode}
        />
        {teamPlanShown && <TeamPlanNote onSignIn={signedIn ? undefined : openTeamToSignIn} />}
        {props.allHidden && !teamPlanShown && (
          <p className="hint group-hint">{t("sidebar.allHidden")}</p>
        )}
        {mode === "team" &&
          !teamPlanShown &&
          !props.allHidden &&
          !startable.some((profile) => listedFor(mode, profile)) && (
            <p className="hint group-hint">{t("start.noTeamAgents")}</p>
          )}
        <ProgramList onMove={props.onMoveProgram}>
          {startable
            .filter((profile) => !teamPlanShown && listedFor(mode, profile))
            .map((profile) => {
              const version = versions.get(profile.id);
              const programUpdate = props.updates.get(profile.id);
              const models = modelSections(profile, props.localLlm, {
                keys: providerKeys,
                recent: recentModels,
                top: topModels,
              });
              return (
                <ProgramRow
                  key={profile.id}
                  id={profile.id}
                  name={profile.name}
                  commandLine={[profile.command, ...profile.args].join(" ")}
                  badge={badgeFor(profile.id)}
                  version={version && !offerShowsInstalled(programUpdate) ? version : null}
                  updateAvailable={programUpdate?.updateAvailable === true}
                  models={models}
                  groups={props.modelGroups}
                  presets={modelPresets(profile.id, models)}
                  cloud={{
                    onSearch: (provider) => {
                      setCloudPicker({ profile, provider });
                    },
                    onOpenRanking: openRanking,
                    language: props.language,
                    onShown: askTopModels,
                    onAddModel: setAddModel,
                    onStartServer: (server) => {
                      void startLocalServer(server);
                    },
                    startStatus: (server) => startStatus[server],
                    onRemoveModel: setRemoveModel,
                  }}
                  onStart={(model) => {
                    startWith(profile, model);
                  }}
                  onMenuClose={props.onMenuClose}
                >
                  {programUpdate !== undefined && (
                    <ProgramUpdateOffer
                      className="in-sidebar"
                      name={profile.name}
                      update={programUpdate}
                      updating={props.updatingPrograms.has(profile.id)}
                      confirming={props.confirmUpdate === profile.id}
                      onRequest={() => {
                        props.onRequestUpdate(profile.id);
                      }}
                      onConfirm={() => {
                        props.onConfirmUpdate(profile.id);
                      }}
                      onCancel={props.onCancelUpdate}
                    />
                  )}
                </ProgramRow>
              );
            })}
        </ProgramList>
        {mode === "team" && !teamPlanShown && <TeamUnavailable profiles={startable} />}
      </GroupSection>

      {footer}

      <Splitter
        orientation="vertical"
        className="sidebar-edge"
        value={props.width}
        direction={1}
        label={t("sidebar.width")}
        onChange={props.onWidth}
        onReset={() => {
          props.onWidth(SIDEBAR_WIDTH.default);
        }}
      />
      {peekView}
    </aside>
  );
}

/**
 * Collapsible group of the sidebar (new session, more later). The title is a
 * button (Enter, Space); when collapsed, only the title row remains. The content stays in the DOM
 * (hidden) so that aria-controls always points at an element.
 */
function GroupSection({
  group,
  title,
  open,
  className,
  sectionRef,
  height,
  marker,
  onToggle,
  children,
}: {
  group: SidebarGroup;
  title: string;
  open: boolean;
  className: string;
  /** Gets the section element, e.g. to measure its content. */
  sectionRef?: ((element: HTMLElement | null) => void) | undefined;
  /** Height while open (layout.ts fitGroupHeights); without one the group takes what it needs. */
  height?: number | undefined;
  /** Extra text after the title, e.g. the hint about waiting sessions. */
  marker?: React.ReactNode;
  onToggle: (group: SidebarGroup) => void;
  children: React.ReactNode;
}) {
  const bodyId = useId();
  return (
    <section
      ref={sectionRef}
      className={`sidebar-group ${className}`}
      style={height === undefined ? undefined : { height }}
      // Its height is set here: the room measure (useGroupRoom.ts) leaves it out of the fixed parts.
      data-sized={height === undefined ? undefined : ""}
    >
      <h2 className="section-title group-title">
        <button
          type="button"
          className="group-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => {
            onToggle(group);
          }}
        >
          <ChevronIcon size={12} />
          <span className="group-label">{title}</span>
          {marker}
        </button>
      </h2>
      <div id={bodyId} className="group-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/**
 * The sessions of one program or one project folder, worktree or not: a header like the other
 * groups' (chevron, small capitals) with the program's badge or a folder tile and the
 * number of sessions, its rows hanging below like a tree. Folded, the header names the waiting
 * sessions it hides and whether the active session is among them. Right click or the context
 * menu key on the header offers the other grouping.
 */
export function AgentGroupSection({
  groupKey,
  name,
  look,
  path,
  count,
  open,
  hasRows,
  hiddenWaiting,
  holdsActive,
  onToggle,
  onMenu,
  drive = null,
  children,
}: {
  groupKey: string;
  name: string;
  /** The program's badge; `null` for a project group, which shows a folder instead. */
  look: BadgeLook | null;
  /** A project group's folder, for the tooltip. */
  path?: string;
  count: number;
  open: boolean;
  hasRows: boolean;
  /** Waiting sessions whose rows the fold hides. */
  hiddenWaiting: number;
  /** Folded with the active session inside: the header stands in for its row. */
  holdsActive: boolean;
  onToggle: (key: string) => void;
  onMenu: (event: React.MouseEvent<HTMLElement>) => void;
  /** Hangar Drive's logo at the header's right end (DriveMark.tsx); `null`: none. */
  drive?: React.ReactNode;
  children: React.ReactNode;
}) {
  const t = useT();
  const bodyId = useId();
  const countText = t("sidebar.agentGroupCount", { count });
  const waitingText = t("sidebar.waitingCount", { count: hiddenWaiting });
  const activeText = t("sidebar.agentGroupHoldsActive");
  return (
    <li className={open ? "agent-group" : "agent-group closed"}>
      <h2
        className={
          drive === null
            ? "section-title group-title agent-group-title"
            : "section-title group-title agent-group-title has-drive"
        }
      >
        <button
          type="button"
          className={
            holdsActive
              ? "group-toggle agent-group-toggle holds-active"
              : "group-toggle agent-group-toggle"
          }
          aria-expanded={open}
          aria-controls={bodyId}
          title={[
            `${name} · ${countText}`,
            path ?? "",
            holdsActive ? activeText : "",
            hiddenWaiting > 0 ? waitingText : "",
          ]
            .filter(Boolean)
            .join("\n")}
          onClick={() => {
            onToggle(groupKey);
          }}
          onContextMenu={onMenu}
        >
          <ChevronIcon size={12} />
          {look === null ? (
            <span className="agent-group-folder" aria-hidden="true">
              <FolderIcon size={12} />
            </span>
          ) : (
            <Badge look={look} />
          )}
          <span className="group-label">{name}</span>
          <span className="agent-group-count" aria-hidden="true">
            {count}
          </span>
          <span className="sr-only">{countText}</span>
          {holdsActive && <span className="sr-only">{activeText}</span>}
          {hiddenWaiting > 0 && (
            <span className="group-waiting agent-group-waiting">
              <span className="dot attention" aria-hidden="true" />
              <span className="sr-only">{waitingText}</span>
            </span>
          )}
        </button>
        {drive}
      </h2>
      <ul id={bodyId} className="agent-rows" hidden={!hasRows}>
        {children}
      </ul>
    </li>
  );
}

/** "1 waiting" above or below the session list while such a session is out of view. */
function WaitingEdge({
  edge,
  hint,
  onReveal,
}: {
  edge: "above" | "below";
  hint: EdgeHint | null;
  onReveal: (id: number) => void;
}) {
  const t = useT();
  if (hint === null) return null;
  const text = t(edge === "above" ? "sidebar.waitingAbove" : "sidebar.waitingBelow", {
    count: hint.count,
  });
  return (
    <button
      type="button"
      className={`waiting-edge ${edge}`}
      title={t("sidebar.waitingReveal")}
      onClick={() => {
        onReveal(hint.targetId);
      }}
    >
      <span className="dot attention" aria-hidden="true" />
      <span>{text}</span>
      <ChevronIcon size={12} />
    </button>
  );
}

function reducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * The answers to a manual check (checking, up to date, failed), an update Hangar could not install
 * itself, and one whose installation takes long. An available update shows only as the button in
 * the header.
 */
function UpdateNotice({ state, onDismiss }: { state: UpdateState; onDismiss: () => void }) {
  const t = useT();

  switch (state.kind) {
    case "checking":
      return state.manual ? (
        <div className="notice">
          <span className="notice-text">{t("update.checking")}</span>
        </div>
      ) : null;
    case "current": {
      const text = t("update.current", {
        version: displayVersion(state.version, t("version.beta")),
      });
      return (
        <div className="notice">
          <span className="notice-text" title={text}>
            {text}
          </span>
          <button type="button" className="link-button" onClick={onDismiss}>
            {t("common.ok")}
          </button>
        </div>
      );
    }
    case "installing":
      return state.waiting ? (
        <div className="notice wrap-notice" role="status">
          <span className="notice-text">{t("update.waiting")}</span>
        </div>
      ) : null;
    case "external":
      return (
        <div className="notice wrap-notice" role="status">
          <span className="notice-text">{externalUpdateText(state, t)}</span>
          {state.how !== "managed" && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                void api.openWebUrl(DOWNLOAD_PAGE).catch(() => undefined);
                onDismiss();
              }}
            >
              {t("update.openDownloads")}
            </button>
          )}
          <button type="button" className="link-button" onClick={onDismiss}>
            {t("common.ok")}
          </button>
        </div>
      );
    case "error":
      return (
        <div className="notice error-notice" role="alert">
          <span className="notice-text" title={state.message}>
            {state.message}
          </span>
          <button type="button" className="link-button" onClick={onDismiss}>
            {t("common.ok")}
          </button>
        </div>
      );
    default:
      return null;
  }
}

/** Home view and back; pressed while the sessions are aside. */
function HomeButton({ shown, onHome }: { shown: boolean; onHome: () => void }) {
  const t = useT();
  const label = shown ? t("home.showSessions") : t("home.show");
  return (
    <button
      type="button"
      className="icon-button sidebar-home"
      aria-pressed={shown}
      aria-label={label}
      title={`${label} (${formatShortcut(SHORTCUT_LABELS.home, t)})`}
      onClick={onHome}
    >
      <HomeIcon size={15} />
    </button>
  );
}

/**
 * "N waiting": jumps to the session that has waited longest, and on every further press to the
 * next one (waitingTour.ts). Only while a session waits for an answer, so it never stands idle.
 */
export function WaitingJump({ count, onJump }: { count: number; onJump: () => void }) {
  const t = useT();
  const keys = formatShortcut(SHORTCUT_LABELS.nextWaiting, t);
  return (
    <button
      type="button"
      className="waiting-jump"
      title={t("waiting.jumpTitle", { keys })}
      onClick={onJump}
    >
      <span className="dot attention" aria-hidden="true" />
      <span className="waiting-jump-text">{t("sidebar.waitingCount", { count })}</span>
      <span className="waiting-jump-keys" aria-hidden="true">
        {keys}
      </span>
      <span className="sr-only">{t("waiting.jumpTitle", { keys })}</span>
    </button>
  );
}

/** The second brain's view and back, beside the home button; pressed while it shows. */
function BrainButton({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  const t = useT();
  const label = shown ? t("brain.close") : t("brain.openView");
  return (
    <button
      type="button"
      className="icon-button sidebar-home sidebar-brain"
      aria-pressed={shown}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      <BrainIcon size={15} />
    </button>
  );
}

/**
 * "Update" at the top right of the sidebar, nothing else: one click installs. While installing,
 * the same pill fills with the progress (a shimmer while the size is unknown) and is disabled.
 * The tooltip names the version and what happens to running sessions.
 */
function UpdatePillButton({
  state,
  running,
  restoresSessions,
  onInstall,
}: {
  state: UpdateState;
  running: number;
  restoresSessions: boolean;
  onInstall: () => void;
}) {
  const t = useT();
  const pill = updatePill(state);
  if (pill === null) return null;
  const hint = updatePillHint(pill, running, restoresSessions, t);
  const progress = pillProgress(pill);
  return (
    <button
      type="button"
      className={pill.installing ? "update-pill installing" : "update-pill"}
      title={hint}
      aria-label={`${t("update.pill")}: ${hint}`}
      disabled={pill.installing}
      onClick={onInstall}
    >
      {pill.installing && (
        <span
          className={progress === null ? "update-pill-fill unknown" : "update-pill-fill"}
          style={progress === null ? undefined : { width: `${String(progress)}%` }}
          aria-hidden="true"
        />
      )}
      <span className="update-pill-label">{t("update.pill")}</span>
    </button>
  );
}

/** "PowerShell 7 · 7.6.9" for the peek; nothing without a known version. */
function programLine(profile: Profile | undefined, versions: ProgramVersions): string {
  const version = profile ? versions.get(profile.id) : undefined;
  return profile && version ? labelWithVersion(profile.name, version) : "";
}

/** Mouse handlers of a session row for the peek (useSessionPeek). */
interface PeekEvents {
  onMouseEnter: (event: React.MouseEvent<HTMLElement>) => void;
  onMouseLeave: () => void;
  onPointerDownCapture: () => void;
}

interface ItemProps extends Props {
  peekEvents: PeekEvents;
  session: SessionView;
  /** Group of the row (sessionGroupKey), for dragging within it. */
  groupKey: string;
  /** Last row of its agent group: the tree's guide line ends at it. */
  last: boolean;
  lines: { status: StatusLine; detail: DetailLine };
  /** Folder-first naming of a Sessions row (sessionLabel.ts); `null` keeps title and folder. */
  label: SessionLabel | null;
  /**
   * The program's badge on a row in a project group, whose header names the folder instead of
   * the program; `null` in a program group.
   */
  badge: BadgeLook | null;
  active: boolean;
  state: AttentionState;
  chip: ChipKind | null;
  editing: boolean;
  /** "dragging", "drop-before", "drop-after" or empty. */
  dragClass: string;
  /** Tree flow: the row's way is lit (`live`), and its elbow ends the group's lit trunk. */
  flow: { live: boolean; end: boolean };
  /** Where the session is shown in a split layout; `null` in single view or when hidden. */
  placement: PanePlacement | null;
  onRowKey: (event: React.KeyboardEvent<HTMLElement>, id: number) => void;
  /** The row layout, made ready once for every row (rowLayout.ts planRow). */
  plan: RowPlan;
  /** Selected with Ctrl or Cmd click, for linking. */
  selected: boolean;
  /** A click on the row: `true` when it changed the selection instead of opening the session. */
  onSelectClick: (event: React.MouseEvent, id: number) => boolean;
}

function SessionItem({
  session,
  groupKey,
  last,
  lines,
  label,
  badge,
  active,
  state,
  chip,
  editing,
  dragClass,
  flow,
  placement,
  onRowKey,
  peekEvents,
  onDragStart,
  onActivate,
  onRestart,
  onKill,
  onClose,
  onRename,
  onRenameStart,
  onRenameEnd,
  onSessionMenu,
  overlaps,
  away,
  filesOpen,
  onToggleFiles,
  onOpenBrain,
  devServers,
  language,
  queued: queuedMessages,
  profiles,
  reasons,
  onAgentCommand,
  plan,
  badgeFor,
  links,
  selected,
  onSelectClick,
  driveMarks,
  drivePlace,
  onBackUpWithDrive,
  noteFolders,
  notePlace,
  onNewHangarNote,
}: ItemProps) {
  const t = useT();
  // Read here rather than in the context line: the ring and the small bars show it too. Only this
  // row re-renders when this session's numbers change.
  const context = useSessionContext(session.id);
  const exited = session.status === "exited";
  const subAgents = useRunningSubAgents(session.id, session.cliSessionId ?? null, exited);
  const waiting = state === "attention";
  const line = lines.status;
  const where = lines.detail;
  // In a project group the header names the folder: the row's title leads with the program
  // instead. The second line names the folder in every row, so rows read alike.
  const inProject = badge !== null;
  const name = inProject ? projectRowName(label, session.title) : (label?.primary ?? session.title);
  const place = detailPlace(label, where.folder);
  // A team session's worktree branch, with its short name on screen.
  const teamBranch =
    session.worktree && isTeamSession(session) ? (where.branch ?? session.worktree.branch) : null;
  const overlap = overlaps.get(session.id);
  const gateOff = gateHint(session.gate, t);
  const devServer = devServers.get(session.id);
  const queued = queuedMessages.has(session.id);
  const profile = profiles.find((each) => each.id === session.profileId);
  const programName = profile?.name ?? session.profileId;
  // Only while the setting is on and the window visible; the third line shows the numbers, the
  // title line a mark for an outlier, the peek says why.
  const resources = useSessionResources(session.id);
  const outlier = resources?.outlier === true ? t("session.outlier") : null;
  // A quiet mark once the session's cost passed the person's limit; the agent is not interrupted.
  const overLimit = useSessionOverCostLimit(session.id);
  const rowCostLimit = useSessionCostLimit();
  const costLimitText =
    overLimit === null || rowCostLimit === null
      ? null
      : costLimitNote(overLimit, rowCostLimit, language, t);
  const usage = resources === undefined || exited ? null : resourceParts(resources, language);
  const gpuColumn = useGpuColumn();
  // The tree flow's rate on the row: a cell kept while the session runs, the numbers while it works.
  const showRate = useTreeFlow()?.showRate === true && !exited;
  const link = links.get(session.id);
  // Read only where the row shows it, so other rows never re-render for a new cost.
  const cost = useSessionCostText(isPlaced(plan.layout, "cost") ? session.id : -1, language);
  // Always once measured: live while responses end, then the last one, quieter (RowSpeed).
  const speed = useSessionOutputRate(isPlaced(plan.layout, "speed") ? session.id : -1) ?? null;
  // Read only where the row shows the test light or the recap.
  const recap = useSessionRecap(
    isPlaced(plan.layout, "tests") || isPlaced(plan.layout, "recap") ? session.id : null,
  );
  // Hangar Drive's logo where the setting puts it on or beside this row; the header's is the
  // group's (AgentGroupSection).
  const driveMark = driveMarks.get(session.id) ?? null;
  const rowDrivePlace = effectiveDrivePlace(drivePlace, isPlaced(plan.layout, "folder"));
  const backUp = () => {
    onBackUpWithDrive(session.id);
  };
  // Hangar Note's logo the same way, after Hangar Drive's where both show (hangarNote.ts).
  const noteFolder = noteFolders.get(session.id) ?? null;
  const rowNotePlace = effectiveNotePlace(notePlace, isPlaced(plan.layout, "folder"));
  const newNote = () => {
    onNewHangarNote(session.id);
  };
  // Outside the row both logos share one holder: stacked beside a row of several lines, side by
  // side beside a row of one (hangarNote.ts `logoColumns`).
  const stackedLogos = plan.lines.length > 1;
  /** The logos the place `at` shows, Hangar Drive's first; `null` for none. */
  const logosAt = (at: DrivePlace, className: string, inRow = false) => {
    const mark = driveMarkAt(rowDrivePlace, at, driveMark);
    const note = noteShownAt(rowNotePlace, at, noteFolder);
    if (mark === null && !note) return null;
    const outside = at === "leftGutter" || at === "besideCard";
    const logos = (
      <>
        {mark !== null && (
          <DriveMarkView
            mark={mark}
            onBackUp={backUp}
            inRow={inRow}
            className={outside ? "outside" : className}
          />
        )}
        {note && (
          <NoteMarkView
            onNewNote={newNote}
            inRow={inRow}
            className={outside ? "outside" : className}
          />
        )}
      </>
    );
    if (!outside) return logos;
    return (
      <span className={["row-logos", className, stackedLogos ? "stacked" : ""].join(" ").trim()}>
        {logos}
      </span>
    );
  };
  // Beside the rows, every row leaves the logos' columns free, so the rows stay one width.
  const besideColumns = logoColumns(
    plan.lines.length,
    (rowDrivePlace === "besideCard" && driveMarks.size > 0 ? 1 : 0) +
      (rowNotePlace === "besideCard" && noteFolders.size > 0 ? 1 : 0),
  );
  // The chosen model, else the one the transcript showed (already read for the meter).
  const modelFact = shownModel(session.model, context?.model, profile, t);
  const className = [
    "session",
    active ? "active" : "",
    selected ? "selected" : "",
    exited ? "exited" : "",
    waiting ? "attention" : "",
    // Waited past the wait hint's threshold: the dot pulses softly (styles.css "Wait hint").
    waiting && line.waitedLong === true ? "waited-long" : "",
    lookClass(rowLook(session, state, chip)),
    edgeClass(rowEdge(session, state, chip)),
    last ? "tree-last" : "",
    besideColumns > 0 ? `logos-beside-${String(besideColumns)}` : "",
    dragClass,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li
      className={className}
      data-session-row={session.id}
      data-session-group={groupKey}
      {...peekEvents}
    >
      {/* The breathing tint of a waiting row (styles.css .row-pulse); hidden on other rows. */}
      <span className="row-pulse" aria-hidden="true" />
      {/* Guide line and elbow from the agent group's header, drawn like the sub-agent tree's. */}
      <span className="tree-guide" aria-hidden="true">
        <TreeFlowElbow sessionId={session.id} live={flow.live} end={flow.end} />
      </span>
      {logosAt("leftGutter", "left-gutter")}
      {editing ? (
        <div className="session-main">
          <input
            className="rename"
            aria-label={t("session.newName")}
            defaultValue={session.title}
            autoFocus
            onFocus={(event) => {
              event.currentTarget.select();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                // Without saving: reset the value so onBlur applies nothing.
                event.currentTarget.value = session.title;
                event.currentTarget.blur();
              }
            }}
            onBlur={(event) => {
              const title = event.currentTarget.value.trim();
              if (title && title !== session.title) onRename(session.id, title);
              onRenameEnd();
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          className="session-main"
          aria-current={active ? "true" : undefined}
          aria-pressed={selected ? true : undefined}
          onClick={(event) => {
            if (onSelectClick(event, session.id)) return;
            onActivate(session.id);
          }}
          onDoubleClick={() => {
            onRenameStart(session.id);
          }}
          onPointerDown={(event) => {
            onDragStart(session.id, event);
          }}
          onKeyDown={(event) => {
            onRowKey(event, session.id);
          }}
          onContextMenu={(event) => {
            openSessionMenu(event, session.id, onSessionMenu);
          }}
        >
          <SessionRowBody
            plan={plan}
            name={name}
            badge={badge}
            program={badgeFor(session.profileId)}
            session={session}
            programName={programName}
            marker={session.marker}
            pinned={session.pinned === true}
            away={away.get(session.id) ?? null}
            beforeTitle={link?.lead === true ? <LeadCrown color={link.color} /> : null}
            titleNote={link === undefined ? null : linkMarkText(link, t)}
            line={line}
            waiting={waiting}
            chip={chip}
            place={place}
            branch={teamBranch ?? where.branch}
            team={teamBranch !== null}
            usage={usage}
            gpuColumn={gpuColumn}
            runtime={where.runtime}
            context={context}
            cost={cost}
            speed={speed}
            model={modelFact}
            recap={recap}
            language={language}
            drive={logosAt("sessionCard", "in-card", true)}
            titleCount={
              subAgents > 0 ? <SubAgentCountMark running={subAgents} place="title" /> : null
            }
            rate={
              showRate ? (
                <TreeFlowRate sessionId={session.id} live={flow.live} language={language} />
              ) : null
            }
            signs={
              (gateOff !== null ||
                overlap !== undefined ||
                outlier !== null ||
                costLimitText !== null ||
                queued ||
                placement !== null ||
                devServer !== undefined ||
                session.worktree !== undefined) && (
                <span className="session-signs">
                  {/* Problems first: no state reports (rare, lasting), then work overlapping
                      another session's files, then a load outlier; after them where it shows,
                      a running dev server and the teammates in the same repository. */}
                  {gateOff !== null && (
                    <span className="session-gate-off">
                      <AlertIcon size={12} />
                      <span className="sr-only">{gateOff}</span>
                    </span>
                  )}
                  {overlap !== undefined && (
                    <span className="session-overlap">
                      <OverlapIcon size={12} />
                      <span className="sr-only">{overlap}</span>
                    </span>
                  )}
                  {outlier !== null && (
                    <span className="session-outlier">
                      <GaugeIcon size={12} />
                      <span className="sr-only">{outlier}</span>
                    </span>
                  )}
                  {costLimitText !== null && (
                    <span className="session-cost-limit">
                      <CoinIcon size={12} />
                      <span className="sr-only">{costLimitText}</span>
                    </span>
                  )}
                  {/* A queued message: a quiet clock, the text is in the peek. */}
                  {queued && (
                    <span className="session-queued">
                      <ClockIcon size={12} />
                      <span className="sr-only">{t("queue.marker")}</span>
                    </span>
                  )}
                  {placement !== null && <LayoutGlyph placement={placement} />}
                  {/* A quiet sign that a dev server runs; the globe in the actions opens it. */}
                  {devServer !== undefined && (
                    <span className="session-dev-server" aria-hidden="true">
                      <GlobeIcon size={12} />
                    </span>
                  )}
                  {session.worktree && <RepoTeammates sessionId={session.id} />}
                </span>
              )
            }
          />
          {/* Last in the button: the row's own text first, then how many sub-agents run. */}
          <SubAgentCountLabel running={subAgents} />
        </button>
      )}
      <div className="session-actions">
        <span className="row-pulse" aria-hidden="true" />
        {!editing && (
          <CompactAction
            sessionId={session.id}
            commands={sessionCommands(session, profiles)}
            busy={commandBusy(state, reasons.get(session.id) ?? null)}
            onRun={onAgentCommand}
          />
        )}
        {onOpenBrain && !editing && session.kind !== "update" && (
          <RowBrainButton sessionId={session.id} onOpen={onOpenBrain} />
        )}
        {active && !editing && (
          <button
            type="button"
            className="icon-button session-files"
            aria-label={t("files.show")}
            aria-pressed={filesOpen}
            title={t("files.show")}
            onClick={onToggleFiles}
          >
            <FolderIcon />
          </button>
        )}
        {exited ? (
          <IconButton
            label={t("session.restart")}
            onClick={() => {
              onRestart(session.id);
            }}
          >
            <RestartIcon />
          </IconButton>
        ) : (
          <IconButton
            label={t("session.kill")}
            onClick={() => {
              onKill(session.id);
            }}
          >
            <StopIcon />
          </IconButton>
        )}
        <IconButton
          label={exited ? t("session.close") : t("session.killAndClose")}
          onClick={() => {
            onClose(session.id);
          }}
        >
          <CloseIcon />
        </IconButton>
      </div>
      {logosAt("besideCard", "beside-card")}
    </li>
  );
}

/**
 * Every chip but an ordinary end trades the rail's dot for its shape, so working, pause and
 * waiting differ there by shape as well; an ended session keeps its quiet dot.
 */
function railShowsChip(chip: ChipKind | null): chip is Exclude<ChipKind, "ended"> {
  return chip !== null && chip !== "ended";
}

/**
 * "Private | Team" below the target (startMode.ts); each half's tooltip says what the mode means.
 * Outside a git repository Team is greyed out and its tooltip says why; the start then is private.
 */
export function StartModeSwitch({
  chosen,
  chance,
  onChange,
}: {
  chosen: StartMode;
  chance: WorktreeChance;
  onChange: (mode: StartMode) => void;
}) {
  const t = useT();
  const name = useId();
  const teamOff = !teamPossible(chance);
  const mode = teamOff ? "private" : chosen;
  const options: { value: StartMode; label: string; title: string; disabled: boolean }[] = [
    {
      value: "private",
      label: t("start.private"),
      title: t("start.privateHint"),
      disabled: false,
    },
    {
      value: "team",
      label: t("start.team"),
      title: teamOff ? t("start.teamNoRepo") : t("start.teamHint"),
      disabled: teamOff,
    },
  ];
  return (
    <div className="start-mode">
      <div className="segmented" role="radiogroup" aria-label={t("start.mode")}>
        {options.map((option) => (
          <label
            key={option.value}
            className={option.disabled ? "segment disabled" : "segment"}
            title={option.title}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={mode === option.value}
              disabled={option.disabled}
              onChange={() => {
                onChange(option.value);
              }}
            />
            {option.value === "team" && <TeamIcon size={12} />}
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * Session menu at the mouse; via the context menu key (no mouse position) below the row.
 */
function openSessionMenu(
  event: React.MouseEvent<HTMLElement>,
  id: number,
  open: (id: number, x: number, y: number) => void,
) {
  event.preventDefault();
  if (event.button === 2 || event.clientX !== 0 || event.clientY !== 0) {
    open(id, event.clientX, event.clientY);
    return;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  open(id, rect.left + 24, rect.bottom);
}

/**
 * The brain in a row's hover actions: opens the second brain on this session's project. It sits
 * outside the row's own button, so a click never activates, drags or renames the row.
 */
export function RowBrainButton({
  sessionId,
  onOpen,
}: {
  sessionId: number;
  onOpen: (id: number) => void;
}) {
  const t = useT();
  return (
    <IconButton
      label={t("brain.openProject")}
      onClick={() => {
        onOpen(sessionId);
      }}
    >
      <BrainIcon />
    </IconButton>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
