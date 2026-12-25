import { useRef, useState } from "react";

import { canBroadcast } from "./broadcast";
import { Dialog } from "./Dialog";
import { shortPath } from "./format";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import type { BadgeLook } from "./programPrefs";
import { SessionLook } from "./SessionLook";
import { SessionMarker } from "./SessionMarker";
import type { SessionView } from "./sessions";
import { GapFields } from "./SnippetGapsDialog";
import { SnippetPicker } from "./SnippetPicker";
import type { SnippetUses } from "./snippetUse";
import { gapNames, gapsFilled, type GapValues } from "./snippetVariables";
import type { Snippet } from "./snippets";

interface Props {
  /** Running sessions that can receive the text (`broadcastCandidates`). */
  candidates: readonly SessionView[];
  /** Checked at the start (`defaultTargets`). */
  initial: readonly number[];
  badgeFor: (profileId: string) => BadgeLook;
  /** Snippets for the text; their variables are filled per session on sending. */
  snippets: readonly Snippet[];
  uses: SnippetUses;
  onPin: (id: string, pinned: boolean) => void;
  /** A snippet went into the text; it counts as used. */
  onPicked: (snippet: Snippet) => void;
  /**
   * Sends and closes, or answers why nothing was sent (a variable without a value in one of the
   * sessions); the dialog then stays open and shows it.
   */
  onSend: (text: string, ids: number[], gaps: GapValues) => Promise<string | null>;
  onClose: () => void;
}

/**
 * "Send to several": one text, a check box per running session, one button. Each chosen session
 * gets the text as a bracketed paste followed by Enter; afterwards the split view shows them.
 * Snippets come from the same picker as in the terminal, at the cursor; gaps in the text
 * (`{{?Topic}}`) get a field each, once for all sessions.
 */
export function BroadcastDialog({
  candidates,
  initial,
  badgeFor,
  snippets,
  uses,
  onPin,
  onPicked,
  onSend,
  onClose,
}: Props) {
  const t = useT();
  const [text, setText] = useState("");
  const [gaps, setGaps] = useState<GapValues>(() => new Map());
  const [picking, setPicking] = useState(false);
  /** Marked part of the text, kept while the picker stands in for this window. */
  const marked = useRef({ start: 0, end: 0 });
  const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set(initial));
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // In sidebar order, only sessions that still run.
  const targets = candidates.filter((session) => chosen.has(session.id)).map((s) => s.id);
  const names = gapNames(text);
  const ready = canBroadcast(text, targets) && gapsFilled(names, gaps) && !sending;

  const send = () => {
    if (!ready) return;
    setSending(true);
    setProblem(null);
    void onSend(text, targets, gaps).then((answer) => {
      setSending(false);
      setProblem(answer);
    });
  };

  /**
   * Ctrl+Enter sends, as in chat tools; Enter alone makes a new line. A held key does not count:
   * the press that picked a snippet would otherwise go on here and send the text unread.
   */
  const sendOnCtrlEnter = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter" || !event.ctrlKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!event.repeat) send();
  };

  // In place of this window, not on top of it: one window, one focus trap.
  if (picking) {
    const back = () => {
      setPicking(false);
    };
    return (
      <SnippetPicker
        snippets={snippets}
        uses={uses}
        canInsert
        onInsert={(snippet) => {
          const { start, end } = marked.current;
          setText(text.slice(0, start) + snippet.text + text.slice(end));
          const cursor = start + snippet.text.length;
          marked.current = { start: cursor, end: cursor };
          setProblem(null);
          onPicked(snippet);
          back();
        }}
        onPin={onPin}
        onClose={back}
      />
    );
  }

  return (
    <Dialog labelledBy="broadcast-title" className="broadcast" onClose={onClose}>
      <div className="dialog-header">
        <h2 id="broadcast-title">{t("broadcast.title")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <textarea
        className="text-input broadcast-text"
        aria-label={t("broadcast.textLabel")}
        aria-describedby="broadcast-help"
        placeholder={t("broadcast.placeholder")}
        rows={4}
        value={text}
        spellCheck={false}
        data-autofocus
        onFocus={(event) => {
          // Back from the picker the field is new: the cursor returns to where it was.
          event.currentTarget.setSelectionRange(marked.current.start, marked.current.end);
        }}
        onSelect={(event) => {
          const { selectionStart: start, selectionEnd: end } = event.currentTarget;
          marked.current = { start, end };
        }}
        onChange={(event) => {
          setText(event.currentTarget.value);
          const { selectionStart: start, selectionEnd: end } = event.currentTarget;
          marked.current = { start, end };
          setProblem(null);
        }}
        onKeyDown={sendOnCtrlEnter}
      />
      <div className="broadcast-help-row">
        <p id="broadcast-help" className="muted">
          {t("broadcast.help")}
        </p>
        {snippets.length > 0 && (
          <button
            type="button"
            className="secondary-button broadcast-snippet"
            onClick={() => {
              setPicking(true);
            }}
          >
            {t("snippets.insert")} …
          </button>
        )}
      </div>
      <GapFields
        names={names}
        values={gaps}
        onChange={(next) => {
          setGaps(next);
          setProblem(null);
        }}
        onKeyDown={sendOnCtrlEnter}
      />
      {problem !== null && (
        <p className="broadcast-problem" role="alert">
          {problem}
        </p>
      )}
      <fieldset className="settings-group broadcast-sessions">
        <legend>{t("sidebar.sessions")}</legend>
        {candidates.length === 0 ? (
          <p className="muted">{t("broadcast.none")}</p>
        ) : (
          <ul className="broadcast-list">
            {candidates.map((session) => (
              <li key={session.id}>
                <label className="check broadcast-session" title={session.cwd}>
                  <input
                    type="checkbox"
                    checked={chosen.has(session.id)}
                    onChange={(event) => {
                      const on = event.currentTarget.checked;
                      setChosen((current) => {
                        const next = new Set(current);
                        if (on) next.add(session.id);
                        else next.delete(session.id);
                        return next;
                      });
                    }}
                  />
                  <SessionLook look={badgeFor(session.profileId)} session={session} crop="full" />
                  <SessionMarker marker={session.marker} />
                  <span className="broadcast-title">{session.title}</span>
                  <span className="broadcast-path">{shortPath(session.cwd)}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <div className="dialog-actions">
        <button type="button" className="secondary-button" onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button type="button" className="primary-button" disabled={!ready} onClick={send}>
          {t("broadcast.send")}
        </button>
      </div>
    </Dialog>
  );
}
