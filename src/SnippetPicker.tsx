import { useEffect, useId, useMemo, useRef, useState } from "react";

import { Dialog } from "./Dialog";
import { highlightRuns } from "./fuzzy";
import { useT } from "./i18n";
import { StarIcon } from "./icons";
import { findSnippets, type SnippetUses } from "./snippetUse";
import type { Snippet } from "./snippets";

interface Props {
  snippets: readonly Snippet[];
  uses: SnippetUses;
  /** Whether a session can take the text right now; otherwise the footer says why not. */
  canInsert: boolean;
  onInsert: (snippet: Snippet) => void;
  /** Ctrl+Enter: insert and send. Missing where picking only fills a field. */
  onSend?: (snippet: Snippet) => void;
  onPin: (id: string, pinned: boolean) => void;
  /** Settings at the snippets, to write, name and order them; missing: no such button. */
  onManage?: () => void;
  onClose: () => void;
}

/**
 * Snippet picker (Ctrl+Shift+E): every snippet in a list that scrolls, the whole text of the
 * chosen one beside it. Typing filters names and texts, Enter or a click inserts without sending,
 * Ctrl+Enter sends as well.
 * Combobox pattern as in quick access: the focus stays in the field.
 */
export function SnippetPicker({
  snippets,
  uses,
  canInsert,
  onInsert,
  onSend,
  onPin,
  onManage,
  onClose,
}: Props) {
  const t = useT();
  const id = useId();
  const [query, setQuery] = useState("");
  // Pinning reorders the list; the choice follows the snippet, not the row.
  const [chosen, setChosen] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => findSnippets(snippets, uses, query), [snippets, uses, query]);
  const selected = Math.max(
    0,
    hits.findIndex((hit) => hit.snippet.id === chosen),
  );
  const current = hits[selected];
  const optionId = (index: number) => `${id}-option-${String(index)}`;

  useEffect(() => {
    list.current
      ?.querySelector('[role="option"][aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [current?.snippet.id]);

  const insert = (snippet: Snippet | undefined) => {
    if (snippet !== undefined && canInsert) onInsert(snippet);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Enter and the arrows belong to the input method while it composes (Japanese, Chinese).
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = hits[(selected + step + hits.length) % hits.length];
      if (next) setChosen(next.snippet.id);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (event.ctrlKey && onSend !== undefined) {
        // A held key repeats: one press sends once.
        if (current !== undefined && canInsert && !event.repeat) onSend(current.snippet);
      } else insert(current?.snippet);
    }
  };

  // Marking text in the preview takes the focus out of the field. The next key brings it back and
  // counts there, so the keyboard never goes dead; Ctrl+C still copies the marked text.
  const latest = useRef(onKeyDown);
  useEffect(() => {
    latest.current = onKeyDown;
  });
  useEffect(() => {
    const onDocumentKey = (event: KeyboardEvent) => {
      const sends = event.key === "Enter" && event.ctrlKey;
      if ((event.ctrlKey && !sends) || event.altKey || event.metaKey) return;
      if (event.key === "Escape" || event.key === "Tab" || event.key === "Shift") return;
      const { target } = event;
      // Only from where a click leaves the focus: the window's frame or nothing at all. The size
      // grip, the buttons and a long preview that scrolls keep their own keys.
      const lost =
        target === document.body ||
        (target instanceof Element && target.getAttribute("role") === "dialog");
      if (!lost) return;
      field.current?.focus();
      latest.current(event);
    };
    document.addEventListener("keydown", onDocumentKey);
    return () => {
      document.removeEventListener("keydown", onDocumentKey);
    };
  }, []);

  return (
    <Dialog labelledBy={`${id}-title`} className="launcher snippet-picker" onClose={onClose}>
      <h2 id={`${id}-title`} className="sr-only">
        {t("snippets.insert")}
      </h2>
      <input
        ref={field}
        className="launcher-input"
        type="text"
        role="combobox"
        aria-expanded={hits.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={current ? optionId(selected) : undefined}
        aria-describedby={current ? `${id}-preview` : undefined}
        aria-label={t("snippets.search")}
        placeholder={t("snippets.search")}
        value={query}
        spellCheck={false}
        autoComplete="off"
        data-autofocus
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setChosen(null);
        }}
        onKeyDown={(event) => {
          onKeyDown(event.nativeEvent);
        }}
      />
      {current === undefined ? (
        <p className="launcher-none">
          {t(snippets.length === 0 ? "snippets.empty" : "launcher.none")}
        </p>
      ) : (
        <div className="snippet-picker-body">
          <div
            ref={list}
            id={`${id}-list`}
            className="launcher-list"
            role="listbox"
            aria-label={t("settings.snippets")}
          >
            {hits.map(({ snippet, label, positions }, index) => (
              <div key={snippet.id} className="snippet-picker-row" role="presentation">
                <div
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === selected}
                  className={`launcher-option${index === selected ? " selected" : ""}`}
                  onPointerMove={() => {
                    if (index !== selected) setChosen(snippet.id);
                  }}
                  onMouseDown={(event) => {
                    // Keep the focus in the field.
                    event.preventDefault();
                  }}
                  onClick={() => {
                    insert(snippet);
                  }}
                >
                  <span className="launcher-label">
                    {highlightRuns(label, positions).map((segment, part) =>
                      segment.match ? (
                        <mark key={part}>{segment.text}</mark>
                      ) : (
                        <span key={part}>{segment.text}</span>
                      ),
                    )}
                  </span>
                </div>
                {/* A shortcut for the mouse; the settings have the same switch for the keyboard. */}
                <button
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  className={`icon-button snippet-pin${snippet.pinned === true ? " pinned" : ""}`}
                  title={t(snippet.pinned === true ? "snippets.unpin" : "snippets.pin")}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                  onClick={() => {
                    setChosen(snippet.id);
                    onPin(snippet.id, snippet.pinned !== true);
                  }}
                >
                  <StarIcon size={14} filled={snippet.pinned === true} />
                </button>
              </div>
            ))}
          </div>
          <pre id={`${id}-preview`} className="snippet-preview">
            {current.snippet.text}
          </pre>
        </div>
      )}
      <div className="snippet-picker-foot">
        <p className="launcher-hint">
          {t(
            !canInsert
              ? "launcher.noSession"
              : onSend === undefined
                ? "snippets.pickerHint"
                : "snippets.pickerSendHint",
          )}
        </p>
        {onManage !== undefined && (
          <button type="button" className="link-button" onClick={onManage}>
            {t("snippets.edit")}
          </button>
        )}
      </div>
    </Dialog>
  );
}
