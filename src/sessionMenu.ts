// Session menu (right click or context menu key on a session in the sidebar, the rail or a pane
// header). Pure: the entries depend only on the session's state; the caller attaches what each
// action does.

import type { AttentionState } from "./attention";
import type { Translate } from "./i18n";
import type { LinkOffer } from "./links";
import type { SessionView } from "./sessions";
import { canExportReport } from "./sessionReport";
import { selectClickLabel } from "./shortcuts";

export type SessionAction =
  | "rename"
  | "marker"
  | "pin"
  | "handover"
  | "partner"
  | "link"
  | "linkEdit"
  | "linkHistory"
  | "unlink"
  | "commands"
  | "seen"
  | "report"
  | "pullRequest"
  | "drive"
  | "note"
  | "setup"
  | "subAgents"
  | "crew"
  | "queue"
  | "discardQueue"
  | "peek"
  | "interrupt"
  | "restart"
  | "kill"
  | "close";

export type SessionMenuEntry =
  | {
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
  | { type: "separator"; key: string };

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

/**
 * Rename, marker, pin to the top of the group (or release it), hand over (only agent sessions,
 * `handover`), send to a partner project (only where the project has partners, `partner`), link
 * with other sessions or edit and unlink the session's group (`link`), then the program's commands (only while the session offers some,
 * agentCommands.ts), what the agent saw and export as report (only for programs whose transcript
 * Hangar reads), create a
 * pull request (only for an own worktree branch GitHub can take, `pullRequest`), back up
 * with Hangar Drive (only where it can take the folder and does not hold it yet), a new note in
 * Hangar Note (only while it is installed and the session has a local folder), set up the
 * project (only for a local project folder), then show
 * or hide the sub-agents (only for sessions that have them), then the stall hint's help (last
 * lines, Ctrl+C) and the queued message, then restart (ended) or end process (running), then
 * close. `subAgentsShown`: the sub-agent view of this session is open, so the entry hides it.
 */
export function sessionMenuEntries(
  session: Pick<SessionView, "status" | "subAgents" | "pinned">,
  t: Translate,
  subAgentsShown = false,
  extras: SessionMenuExtras = NO_EXTRAS,
): SessionMenuEntry[] {
  const exited = session.status === "exited";
  const subAgents: SessionMenuEntry[] =
    session.subAgents === true || subAgentsShown
      ? [
          { type: "separator", key: "sep-sub-agents" },
          {
            type: "action",
            key: "subAgents",
            label: subAgentsShown ? t("session.hideSubAgents") : t("session.showSubAgents"),
          },
          ...(session.subAgents === true && extras.crewShown !== undefined
            ? [
                {
                  type: "action",
                  key: "crew",
                  label: extras.crewShown ? t("crew.hide") : t("crew.show"),
                } as const,
              ]
            : []),
        ]
      : [];
  const stall: SessionMenuEntry[] = [];
  if (extras.stall !== null) {
    stall.push({ type: "separator", key: "sep-stall" });
    if (extras.stall.peek) stall.push({ type: "action", key: "peek", label: t("stall.peek") });
    stall.push({
      type: "action",
      key: "interrupt",
      label: t("stall.interrupt", { keys: `${t("key.ctrl")}+C` }),
    });
  }
  const queue: SessionMenuEntry[] =
    extras.queue === null
      ? []
      : extras.queue === "offer"
        ? [
            { type: "separator", key: "sep-queue" },
            { type: "action", key: "queue", label: t("queue.add") },
          ]
        : [
            { type: "separator", key: "sep-queue" },
            { type: "action", key: "queue", label: t("queue.edit") },
            { type: "action", key: "discardQueue", label: t("queue.discard") },
          ];
  return [
    { type: "action", key: "rename", label: t("session.rename") },
    { type: "action", key: "marker", label: t("menu.marker") },
    {
      type: "action",
      key: "pin",
      label: session.pinned === true ? t("session.unpin") : t("session.pin"),
    },
    ...(extras.handover === true
      ? [{ type: "action", key: "handover", label: t("handover.menu") } as const]
      : []),
    ...(extras.partner === true
      ? [{ type: "action", key: "partner", label: t("partner.menu") } as const]
      : []),
    // Ctrl+click beside "Link with …": the sidebar's quicker way to pick several sessions,
    // which nothing else on screen shows.
    ...(extras.link === "link" || extras.link === "grow"
      ? [
          {
            type: "action",
            key: "link",
            label: t("links.menu"),
            shortcut: selectClickLabel(t),
          } as const,
        ]
      : []),
    ...(extras.link === "member" || extras.link === "grow"
      ? [
          { type: "action", key: "linkEdit", label: t("links.edit") } as const,
          { type: "action", key: "linkHistory", label: t("links.history") } as const,
          { type: "action", key: "unlink", label: t("links.unlink") } as const,
        ]
      : []),
    ...(extras.commands === true
      ? [{ type: "action", key: "commands", label: t("agentCommand.menu") } as const]
      : []),
    // Same gate as the report: only where Hangar reads the agent's transcript.
    ...(canExportReport(session)
      ? [
          { type: "action", key: "seen", label: t("seen.menu") } as const,
          { type: "action", key: "report", label: t("session.exportReport") } as const,
        ]
      : []),
    ...(extras.pullRequest === true
      ? [{ type: "action", key: "pullRequest", label: t("github.prMenu") } as const]
      : []),
    ...(extras.drive === true
      ? [{ type: "action", key: "drive", label: t("drive.backUp"), icon: "hangarDrive" } as const]
      : []),
    ...(extras.note === true
      ? [
          {
            type: "action",
            key: "note",
            label: t("hangarNote.newNote"),
            icon: "hangarNote",
          } as const,
        ]
      : []),
    ...(extras.setup === true
      ? [{ type: "action", key: "setup", label: t("setup.menu") } as const]
      : []),
    ...subAgents,
    ...stall,
    ...queue,
    { type: "separator", key: "sep" },
    exited
      ? { type: "action", key: "restart", label: t("session.restart") }
      : { type: "action", key: "kill", label: t("session.kill") },
    {
      type: "action",
      key: "close",
      label: exited ? t("session.close") : t("session.killAndClose"),
    },
  ];
}
