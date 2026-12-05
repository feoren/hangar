import { useId, type CSSProperties, type ReactNode } from "react";

import { useT, type Translate } from "./i18n";
import { ChevronIcon, CommentIcon, CrownIcon, LinkIcon } from "./icons";
import type { LinkBoxSummary, RailEdgePiece } from "./linkBoxes";
import type { PendingDelivery } from "./linkCards";
import { historyPreview, linkColor, type LinkMark } from "./links";

/** What a member row says about its link: the member's name, that messages wait while the brake
 * holds, or that the member leads the group. */
export function linkMarkText(mark: LinkMark, t: Translate): string {
  if (mark.braked) return t("links.brakedMarker", { name: mark.name });
  return mark.lead
    ? t("links.leadMarker", { name: mark.name })
    : t("links.marker", { name: mark.name });
}

type LinkStyle = CSSProperties & { "--link-color": string };

/** The group's color for the box, its head, the rail's edge and the crown (styles.css "Link box"). */
function linkStyle(color: number): LinkStyle {
  return { "--link-color": linkColor(color) };
}

/** Characters of a message's first line in the tooltip of the messages on their way. */
const PENDING_PREVIEW_CHARS = 60;

/** One line per message on its way, for the head's tooltip: "app to web: first line". */
export function pendingLines(pending: readonly PendingDelivery[], t: Translate): string[] {
  return pending.map((entry) => {
    const route = t("links.historyRoute", {
      from: entry.fromName ?? t("links.hangar"),
      to: entry.toName,
    });
    const line = historyPreview(entry.text);
    const chars = Array.from(line);
    const short =
      chars.length > PENDING_PREVIEW_CHARS
        ? `${chars.slice(0, PENDING_PREVIEW_CHARS - 1).join("")}…`
        : line;
    return short === "" ? route : `${route}: ${short}`;
  });
}

/** What a folded box says about the rows it hides, one sentence per fact, for the tooltip. */
export function summaryLines(summary: LinkBoxSummary, t: Translate): string[] {
  return [
    summary.waiting > 0 ? t("sidebar.waitingCount", { count: summary.waiting }) : "",
    summary.working > 0 ? t("links.boxWorking", { count: summary.working }) : "",
    summary.messages > 0 ? t("links.boxMessages", { count: summary.messages }) : "",
    summary.holdsActive ? t("sidebar.agentGroupHoldsActive") : "",
  ].filter(Boolean);
}

/**
 * The facts of a folded box in short, after its name: a ring with the number of sessions that
 * wait for the person, a dot with the number that work (both in their state colors, the ring and
 * the dot apart by shape as on the rows), and the messages that wait for a click. A waiting
 * session never folds away unseen.
 */
function BoxSummary({ summary, id }: { summary: LinkBoxSummary; id: string }) {
  const t = useT();
  const lines = summaryLines(summary, t);
  if (summary.waiting === 0 && summary.working === 0 && summary.messages === 0) {
    return summary.holdsActive ? (
      <span id={id} className="sr-only">
        {lines.join(", ")}
      </span>
    ) : null;
  }
  return (
    <span className="link-box-summary" title={lines.join("\n")}>
      {summary.waiting > 0 && (
        <span className="link-box-count waiting" aria-hidden="true">
          <span className="dot attention" />
          {summary.waiting}
        </span>
      )}
      {summary.working > 0 && (
        <span className="link-box-count working" aria-hidden="true">
          <span className="dot" />
          {summary.working}
        </span>
      )}
      {summary.messages > 0 && (
        <span className="link-box-count messages" aria-hidden="true">
          <CommentIcon size={11} />
          {summary.messages}
        </span>
      )}
      <span id={id} className="sr-only">
        {lines.join(", ")}
      </span>
    </span>
  );
}

/**
 * A run of one link group's members (linkBoxes.ts `linkRuns`): a box in the group's color whose
 * head names the group and its size, "2 on the way" while messages go on their own (the tooltip
 * lists them), and a chevron at its right that folds the box. A click on the name opens the
 * group's menu (lead, brake, history, unlink). While the loop brake holds, the frame is dashed:
 * shape, not color alone. Folded, the head stands in for the rows: it says in short what waits
 * and works there, and whether the session on screen is among them.
 */
export function LinkBox({
  group,
  color,
  members,
  braked,
  pending,
  menuOpen,
  onMenu,
  open,
  onToggle,
  summary,
  treeLast = false,
  children,
}: {
  group: number;
  color: number;
  /** How many sessions the whole group has. */
  members: number;
  braked: boolean;
  /** The group's messages on their way (linkCards.ts `pendingByGroup`). */
  pending: readonly PendingDelivery[];
  menuOpen: boolean;
  onMenu: (group: number, anchor: HTMLElement) => void;
  open: boolean;
  onToggle: () => void;
  /** What the rows of this box hold, for the folded head. */
  summary: LinkBoxSummary;
  /** Folded at the end of its sidebar group: the tree's guide ends at the head. */
  treeLast?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const listId = useId();
  const rowsId = useId();
  const labelId = useId();
  const summaryId = useId();
  // Folded, the chevron is described by what the box hides, so the keyboard hears it there too.
  const described = !open && summaryLines(summary, t).length > 0;
  const sized = t("links.boxMenu", { count: members });
  const name = braked ? `${sized}, ${t("links.boxBraked")}` : sized;
  const lines = pendingLines(pending, t);
  const count = lines.length > 0 ? t("links.pending", { count: lines.length }) : null;
  const tooltip = [name, ...lines].join("\n");
  const holdsActive = !open && summary.holdsActive;
  const className = [
    "link-box",
    open ? "" : "closed",
    braked ? "braked" : "",
    !open && treeLast ? "tree-last" : "",
  ]
    .filter(Boolean)
    .join(" ");
  // The visible label starts the button's name, so voice control finds it by what it shows.
  return (
    <li className={className} style={linkStyle(color)}>
      <div className={holdsActive ? "link-box-head holds-active" : "link-box-head"}>
        {/* Folded, the head hangs off the group's guide like a row. */}
        <span className="link-box-elbow" aria-hidden="true" />
        <button
          type="button"
          className="link-box-name"
          title={tooltip}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-describedby={lines.length > 0 ? listId : undefined}
          onClick={(event) => {
            onMenu(group, event.currentTarget);
          }}
        >
          <LinkIcon size={12} />
          <span id={labelId} className="link-box-label">
            {t("links.box", { count: members })}
          </span>
          {count !== null && <span className="link-box-pending">{count}</span>}
          <span className="sr-only">: {name}</span>
        </button>
        {lines.length > 0 && (
          <span id={listId} className="sr-only">
            {lines.join("; ")}
          </span>
        )}
        {!open && <BoxSummary summary={summary} id={summaryId} />}
        <button
          type="button"
          className="link-box-toggle"
          aria-label={t("links.boxToggle")}
          aria-expanded={open}
          aria-controls={rowsId}
          aria-describedby={described ? summaryId : undefined}
          title={t(open ? "links.boxCollapse" : "links.boxExpand")}
          onClick={onToggle}
        >
          <ChevronIcon size={12} />
        </button>
      </div>
      {/* Named by the head's label, so a screen reader announces the list as the link group. */}
      <ul id={rowsId} className="link-box-rows" aria-labelledby={labelId} hidden={!open}>
        {open ? children : null}
      </ul>
    </li>
  );
}

/** The collapsed sidebar's form: a colored edge beside the badge, run by run. */
export function LinkRailEdge({ piece }: { piece: RailEdgePiece }) {
  const className = [
    "rail-link-edge",
    piece.first ? "start" : "",
    piece.last ? "end" : "",
    piece.braked ? "braked" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return <span className={className} style={linkStyle(piece.color)} aria-hidden="true" />;
}

/** The small crown before the lead's title; its row names the lead for screen readers. */
export function LeadCrown({ color }: { color: number }) {
  const t = useT();
  return (
    <span
      className="session-crown"
      style={linkStyle(color)}
      title={t("links.leads")}
      aria-hidden="true"
    >
      <CrownIcon size={11} />
    </span>
  );
}
