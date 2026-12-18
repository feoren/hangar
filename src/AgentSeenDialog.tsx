import { useEffect, useState } from "react";

import { api } from "./api";
import {
  accessLabel,
  filterSeen,
  groupSeen,
  openable,
  parseSeenReport,
  summaryText,
  warningTexts,
  type SeenItem,
  type SeenReport,
} from "./agentSeen";
import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";

interface Props {
  /** The session whose conversation is read. */
  sessionId: number;
  title: string;
  /** Opens a file of the project in the viewer (a path relative to the project). */
  onOpenFile: (path: string) => void;
  onClose: () => void;
}

/** The list is read again while the dialog is open, so a working agent's calls appear. */
const REFRESH_MS = 5000;
/** Rows drawn per group; the search narrows the rest. */
const MAX_ROWS = 200;

type Load =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; report: SeenReport };

function Row({ entry, onOpenFile }: { entry: SeenItem; onOpenFile: (path: string) => void }) {
  const t = useT();
  const marks = warningTexts(entry, t);
  const body = (
    <>
      <span className="seen-access">{accessLabel(entry.access, t)}</span>
      <span className="seen-target">{entry.target}</span>
      {entry.count > 1 && <span className="seen-count">{`\u00d7${String(entry.count)}`}</span>}
    </>
  );
  return (
    <li className="seen-row">
      {openable(entry) ? (
        <button
          type="button"
          className="seen-entry seen-open"
          title={t("seen.open")}
          onClick={() => {
            onOpenFile(entry.target);
          }}
        >
          {body}
        </button>
      ) : (
        <div className="seen-entry">{body}</div>
      )}
      {marks.length > 0 && <p className="seen-marks">{marks.join(" \u00b7 ")}</p>}
    </li>
  );
}

function Group({
  id,
  heading,
  entries,
  onOpenFile,
  warning = false,
}: {
  id: string;
  heading: string;
  entries: readonly SeenItem[];
  onOpenFile: (path: string) => void;
  warning?: boolean;
}) {
  const t = useT();
  if (entries.length === 0) return null;
  const shown = entries.slice(0, MAX_ROWS);
  return (
    <section className={warning ? "seen-group seen-group-warn" : "seen-group"} aria-labelledby={id}>
      <h3 id={id} className="settings-subhead">
        {heading}
      </h3>
      <ul className="seen-list">
        {shown.map((entry) => (
          <Row
            key={`${entry.kind}:${entry.access}:${entry.target}`}
            entry={entry}
            onOpenFile={onOpenFile}
          />
        ))}
      </ul>
      {entries.length > shown.length && (
        <p className="muted seen-more">
          {t("seen.more", { count: String(entries.length - shown.length) })}
        </p>
      )}
    </section>
  );
}

/**
 * "What did the agent see?": what the session's conversation sent to its provider, read from the
 * agent's own transcript on this computer (ADR 0047). Warnings first, then files, commands and web
 * addresses; a click on a file of the project opens it in the viewer. Nothing is stored or sent.
 */
export function AgentSeenDialog({ sessionId, title, onOpenFile, onClose }: Props) {
  const t = useT();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [query, setQuery] = useState("");

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    // The next read is planned when the last one ended, so reads never overlap.
    const read = () => {
      api
        .sessionSeen(sessionId)
        .then((value) => {
          if (!alive) return;
          const report = parseSeenReport(value);
          setLoad(
            report === null
              ? { state: "failed", error: t("seen.unreadable") }
              : { state: "ready", report },
          );
        })
        .catch((error: unknown) => {
          if (alive) setLoad({ state: "failed", error: String(error) });
        })
        .finally(() => {
          if (alive) timer = window.setTimeout(read, REFRESH_MS);
        });
    };
    read();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [sessionId, t]);

  const report = load.state === "ready" ? load.report : null;
  const groups = report === null ? null : groupSeen(filterSeen(report.items, query));
  const summary = report === null ? "" : summaryText(report.summary, t);
  const nothing = report !== null && report.items.length === 0;

  return (
    <Dialog labelledBy="seen-title" className="seen-dialog" onClose={onClose}>
      <div className="dialog-header">
        <h2 id="seen-title">
          {t("seen.title")}
          <span className="marker-dialog-session">{title}</span>
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
          data-autofocus
        >
          <CloseIcon />
        </button>
      </div>

      {load.state === "loading" && <p className="muted seen-status">{t("seen.loading")}</p>}
      {load.state === "failed" && (
        <p className="seen-status seen-problem">{t("seen.failed", { error: load.error })}</p>
      )}
      {report !== null && !report.located && (
        <p className="muted seen-status">{t("seen.notFound")}</p>
      )}
      {report !== null && report.located && nothing && (
        <p className="muted seen-status">{t("seen.empty")}</p>
      )}

      {report !== null && groups !== null && report.items.length > 0 && (
        <>
          <p className="seen-summary">{summary}</p>
          <input
            className="text-input seen-search"
            type="search"
            placeholder={t("seen.search")}
            aria-label={t("seen.search")}
            value={query}
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
            }}
          />
          <div className="seen-body">
            <Group
              id="seen-warnings"
              heading={t("seen.groupWarnings")}
              entries={groups.warnings}
              onOpenFile={onOpenFile}
              warning
            />
            <Group
              id="seen-files"
              heading={t("seen.groupFiles")}
              entries={groups.files}
              onOpenFile={onOpenFile}
            />
            <Group
              id="seen-commands"
              heading={t("seen.groupCommands")}
              entries={groups.commands}
              onOpenFile={onOpenFile}
            />
            <Group
              id="seen-web"
              heading={t("seen.groupWeb")}
              entries={groups.web}
              onOpenFile={onOpenFile}
            />
            {query.trim() !== "" &&
              groups.warnings.length +
                groups.files.length +
                groups.commands.length +
                groups.web.length ===
                0 && <p className="muted seen-status">{t("seen.noMatch")}</p>}
          </div>
        </>
      )}

      {report?.partial === true && <p className="muted seen-note">{t("seen.partial")}</p>}
      <p className="muted seen-note">{t("seen.privacy")}</p>
    </Dialog>
  );
}
