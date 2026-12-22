// Session menu (right click or context menu key on a session in the sidebar, the rail or a pane
// header). Pure: the entries depend only on the session's state; the caller attaches what each
// action does.

import { tidyDividers } from "./appMenuGroups";
import type { AttentionState } from "./attention";
import type { MessageKey, Translate } from "./i18n";
import type { LinkOffer } from "./links";
import type { SessionView } from "./sessions";
import { canExportReport } from "./sessionReport";
import { selectClickLabel } from "./shortcuts";

/** A line between two parts of the menu. */
const DIVIDER = "divider";

/**
 * What stands where, as data like the app menu's (appMenuGroups.ts). The first level holds what is
 * needed often or in a hurry: naming and finding the session, help while it hangs, the waiting
 * message, the program's commands (a menu of their own) and its end. The rest sits in three
 * submenus by what it is about: other sessions and agents, the agent's own work, the project.
 */
const SESSION_MENU_LAYOUT = [
  "rename",
  "marker",
  "pin",
  DIVIDER,
  "peek",
  "interrupt",
  "queue",
  "discardQueue",
  DIVIDER,
  "commands",
  {
    submenu: "collaboration",
    label: "session.collaboration",
    slots: ["link", "linkEdit", "linkHistory", "unlink", DIVIDER, "partner", "handover"],
  },
  {
    submenu: "agent",
    label: "providers.matrixAgent",
    slots: ["subAgents", "crew", DIVIDER, "seen", "report"],
  },
  {
    submenu: "project",
    label: "brain.project",
    slots: ["pullRequest", "setup", DIVIDER, "drive", "note"],
  },
  DIVIDER,
  "restart",
  "kill",
  "close",
] as const satisfies readonly (string | Submenu)[];

interface Submenu {
  submenu: string;
  label: MessageKey;
  slots: readonly string[];
}

type SlotOf<Layout> = Layout extends readonly (infer S)[] ? S : never;
type ActionOf<S> = S extends string
  ? Exclude<S, typeof DIVIDER>
  : S extends { slots: infer Inner }
    ? ActionOf<SlotOf<Inner>>
    : never;

/** Every action the menu has a place for; App.tsx has to say what each one does. */
export type SessionAction = ActionOf<SlotOf<typeof SESSION_MENU_LAYOUT>>;

export interface SessionMenuAction {
  type: "action";
  key: SessionAction;
  label: string;
  /** Dimmed at the row's end: the quicker way to the same thing ("Ctrl+click"). */
  shortcut?: string;
  /**
   * A leading icon that marks the entry out, the same one the sidebar shows for it
   * ("hangarDrive": Hangar Drive's logo, DriveMark.tsx; "hangarNote": Hangar Note's,
   * NoteMark.tsx); the caller draws it.
   */
  icon?: "hangarDrive" | "hangarNote";
}

export interface SessionMenuSeparator {
  type: "separator";
  key: string;
}

/** What a submenu holds; submenus do not nest further. */
export type SessionMenuLeaf = SessionMenuAction | SessionMenuSeparator;

export type SessionMenuEntry =
  SessionMenuLeaf | { type: "submenu"; key: string; label: string; items: SessionMenuLeaf[] };

/** What the queued-message entries offer: queue one, edit or discard it, or nothing. */
export type QueueOffer = "offer" | "queued" | null;

/**
 * "Queue message" only where Hangar can tell when the session is done: a running agent session
 * (no plain shell) with attention detection on, while it works. A queued message can always be
 * edited or discarded, also once the session waits, asks or ended.
 */
export function queueOffer(input: {
  status: SessionView["status"];
  agent: boolean;
  attentionEnabled: boolean;
  state: AttentionState;
  queued: boolean;
}): QueueOffer {
  if (input.queued) return "queued";
  const detected = input.agent && input.attentionEnabled && input.status === "running";
  return detected && input.state === "working" ? "offer" : null;
}

/** The stall hint's entries; `peek` only where the hover peek can show lines (not on screen). */
export interface StallOffer {
  peek: boolean;
}

/**
 * The stall hint's entries while the hint shows; `null` otherwise. The last lines only for a
 * session that is not on screen anyway (its own terminal shows more).
 */
export function stallOffer(stalled: boolean, onScreen: boolean): StallOffer | null {
  return stalled ? { peek: !onScreen } : null;
}

export interface SessionMenuExtras {
  queue: QueueOffer;
  stall: StallOffer | null;
  /** The session offers program commands (agentCommands.ts), so "Commands" opens them. */
  commands?: boolean;
  /** An agent session another installed agent can take over (handover.ts canHandOver). */
  handover?: boolean;
  /** The session's project has partner projects (partners.ts), so a message can go there. */
  partner?: boolean;
  /**
   * Link groups (links.ts `linkOffer`): "Link with …" where another session could join, "Edit
   * group" and "Unlink" for a member, both for a member whose group can grow, nothing otherwise.
   */
  link?: LinkOffer;
  /**
   * Whether the crew column beside the terminal is on (crew.ts); offered only for sessions that
   * have sub-agents, so it can be hidden and shown again where it is seen.
   */
  crewShown?: boolean;
  /**
   * Hangar Drive can take the session's folder and does not hold it yet (hangarDrive.ts
   * `canBackUp`), so "Back up with Hangar Drive" hands it over.
   */
  drive?: boolean;
  /**
   * Hangar Note is installed and the session has a local folder for a note (hangarNote.ts
   * `noteFolder`), so "New note in Hangar Note" starts one there.
   */
  note?: boolean;
  /**
   * The session's own worktree branch has commits ahead of its base and GitHub works for its
   * repository (github.ts, `usePrOffers`), so "Create pull request …" opens the dialog.
   */
  pullRequest?: boolean;
  /**
   * The session has a local project folder (projectSetup.ts `setupFolder`), so "Set up project"
   * opens the setup dialog there; also once the project has a setup, to add what is missing.
   */
  setup?: boolean;
}

const NO_EXTRAS: SessionMenuExtras = { queue: null, stall: null };

/** What each action shows right now; `null` leaves it out (hidden, not greyed out). */
type ActionView = Omit<SessionMenuAction, "type" | "key"> | null;

/**
 * What the session offers right now: hand over only for agent sessions (`handover`), send to a
 * partner only where the project has partners (`partner`), link with other sessions or edit and
 * unlink the session's group (`link`), the program's commands only while the session offers some
 * (agentCommands.ts), what the agent saw and the report only for programs whose transcript Hangar
 * reads, a pull request only for an own worktree branch GitHub can take, Hangar Drive only where
 * it can take the folder and does not hold it yet, a note only while Hangar Note is installed and
 * the session has a local folder, set up only for a local project folder, the sub-agents only for
 * sessions that have them (an open view can always be closed), restart once ended, else end.
 */
function actionViews(
  session: Pick<SessionView, "status" | "subAgents" | "pinned">,
  t: Translate,
  subAgentsShown: boolean,
  extras: SessionMenuExtras,
): Readonly<Record<SessionAction, ActionView>> {
  const exited = session.status === "exited";
  const when = (offered: boolean | undefined, view: ActionView) => (offered === true ? view : null);
  const hasSubAgents = session.subAgents === true;
  const member = extras.link === "member" || extras.link === "grow";
  const transcript = canExportReport(session);
  return {
    rename: { label: t("session.rename") },
    marker: { label: t("menu.marker") },
    pin: { label: session.pinned === true ? t("session.unpin") : t("session.pin") },
    peek: when(extras.stall?.peek, { label: t("stall.peek") }),
    interrupt: when(extras.stall !== null, {
      label: t("stall.interrupt", { keys: `${t("key.ctrl")}+C` }),
    }),
    queue: when(extras.queue !== null, {
      label: extras.queue === "queued" ? t("queue.edit") : t("queue.add"),
    }),
    discardQueue: when(extras.queue === "queued", { label: t("queue.discard") }),
    commands: when(extras.commands, { label: t("agentCommand.menu") }),
    // Ctrl+click beside "Link with …": the sidebar's quicker way to pick several sessions,
    // which nothing else on screen shows.
    link: when(extras.link === "link" || extras.link === "grow", {
      label: t("links.menu"),
      shortcut: selectClickLabel(t),
    }),
    linkEdit: when(member, { label: t("links.edit") }),
    linkHistory: when(member, { label: t("links.history") }),
    unlink: when(member, { label: t("links.unlink") }),
    partner: when(extras.partner, { label: t("partner.menu") }),
    handover: when(extras.handover, { label: t("handover.menu") }),
    subAgents: when(hasSubAgents || subAgentsShown, {
      label: subAgentsShown ? t("session.hideSubAgents") : t("session.showSubAgents"),
    }),
    crew: when(hasSubAgents && extras.crewShown !== undefined, {
      label: extras.crewShown === true ? t("crew.hide") : t("crew.show"),
    }),
    // Same gate as the report: only where Hangar reads the agent's transcript.
    seen: when(transcript, { label: t("seen.menu") }),
    report: when(transcript, { label: t("session.exportReport") }),
    pullRequest: when(extras.pullRequest, { label: t("github.prMenu") }),
    setup: when(extras.setup, { label: t("setup.menu") }),
    drive: when(extras.drive, { label: t("drive.backUp"), icon: "hangarDrive" }),
    note: when(extras.note, { label: t("hangarNote.newNote"), icon: "hangarNote" }),
    restart: when(exited, { label: t("session.restart") }),
    kill: when(!exited, { label: t("session.kill") }),
    close: { label: exited ? t("session.close") : t("session.killAndClose") },
  };
}

/**
 * The menu of a session as it is right now. What it does not offer leaves no gap, no double divider
 * and no empty submenu behind, and a submenu with a single entry shows that entry in its place.
 * `subAgentsShown`: the sub-agent view of this session is open, so its entry hides it.
 */
export function sessionMenuEntries(
  session: Pick<SessionView, "status" | "subAgents" | "pinned">,
  t: Translate,
  subAgentsShown = false,
  extras: SessionMenuExtras = NO_EXTRAS,
): SessionMenuEntry[] {
  const views = actionViews(session, t, subAgentsShown, extras);
  const leaf = (slot: SessionAction | typeof DIVIDER, index: number): SessionMenuLeaf[] => {
    if (slot === DIVIDER) return [{ type: "separator", key: `sep-${String(index)}` }];
    const view = views[slot];
    return view === null ? [] : [{ type: "action", key: slot, ...view }];
  };
  return tidyDividers(
    SESSION_MENU_LAYOUT.flatMap((slot, index): SessionMenuEntry[] => {
      if (typeof slot === "string") return leaf(slot, index);
      const items = tidyDividers(slot.slots.flatMap(leaf));
      return items.length > 1
        ? [{ type: "submenu", key: slot.submenu, label: t(slot.label), items }]
        : items;
    }),
  );
}
