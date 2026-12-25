import { Fragment, useEffect, useRef } from "react";

import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { useT, type MessageKey } from "./i18n";
import { SNIPPET_VARIABLES, usedVariables, type SnippetVariable } from "./snippetVariables";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, StarIcon, TrashIcon } from "./icons";
import { Advanced } from "./SettingsParts";
import { formatShortcut, SHORTCUT_LABELS } from "./shortcuts";
import {
  moveSnippet,
  newSnippetId,
  SNIPPET_LIMIT,
  SNIPPET_MAX_LENGTH,
  SNIPPET_NAME_MAX,
  snippetLabel,
  type Snippet,
} from "./snippets";

const VARIABLE_HELP: Record<SnippetVariable, MessageKey> = {
  file: "snippets.varFile",
  branch: "snippets.varBranch",
  selection: "snippets.varSelection",
  diff: "snippets.varDiff",
  folder: "snippets.varFolder",
};

interface Props {
  snippets: Snippet[];
  onChange: (snippets: Snippet[]) => void;
}

/**
 * Settings, Snippets: a name and a text per snippet, saved while typing; pin, move up, move down and
 * delete as small icon buttons. Adding puts the cursor into the new field. The variables a
 * snippet may use stay folded below the list until asked for.
 */
export function SnippetsSettings({ snippets, onChange }: Props) {
  const t = useT();
  const fields = useRef(new Map<string, HTMLTextAreaElement>());
  /** Field that gets the focus after the next render (added, deleted, moved to an edge). */
  const pendingFocus = useRef<string | null>(null);
  const setFocusId = (id: string) => {
    pendingFocus.current = id;
  };

  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    pendingFocus.current = null;
    fields.current.get(id)?.focus();
  });

  const update = (id: string, change: Partial<Omit<Snippet, "id">>) => {
    onChange(snippets.map((snippet) => (snippet.id === id ? { ...snippet, ...change } : snippet)));
  };

  const add = () => {
    const id = newSnippetId(snippets);
    onChange([...snippets, { id, text: "" }]);
    setFocusId(id);
  };

  const remove = (index: number) => {
    const next = snippets.filter((_, position) => position !== index);
    onChange(next);
    // Focus to the neighbour, so the keyboard does not fall out of the dialog.
    const neighbour = next[index] ?? next[index - 1];
    if (neighbour) setFocusId(neighbour.id);
  };

  return (
    <>
      <p className="muted settings-intro">
        {t("snippets.help", { keys: formatShortcut(SHORTCUT_LABELS.snippets, t) })}
      </p>
      {snippets.length === 0 ? (
        <p className="muted snippet-empty">{t("snippets.empty")}</p>
      ) : (
        <ol className="snippet-list">
          {snippets.map((snippet, index) => {
            const label = t("snippets.text", { number: index + 1 });
            // Not an error: unknown names are sent as written, the hint only catches typos.
            const unknown = usedVariables(snippet.text).unknown;
            const hintId = `snippet-unknown-${snippet.id}`;
            return (
              <li key={snippet.id} className="snippet-row">
                <div className="snippet-field">
                  <input
                    type="text"
                    className="text-input"
                    aria-label={`${t("snippets.name")}: ${label}`}
                    maxLength={SNIPPET_NAME_MAX}
                    // Without a name the first line stands in, so the field shows what menus show.
                    placeholder={snippetLabel({ text: snippet.text }) || t("snippets.name")}
                    value={snippet.name ?? ""}
                    onChange={(event) => {
                      update(snippet.id, { name: event.currentTarget.value });
                    }}
                  />
                  <AutoGrowTextarea
                    ref={(element) => {
                      if (element) fields.current.set(snippet.id, element);
                      else fields.current.delete(snippet.id);
                    }}
                    className="text-input snippet-text"
                    aria-label={label}
                    aria-describedby={unknown.length > 0 ? hintId : undefined}
                    rows={2}
                    maxLength={SNIPPET_MAX_LENGTH}
                    value={snippet.text}
                    spellCheck={false}
                    onChange={(event) => {
                      update(snippet.id, { text: event.currentTarget.value });
                    }}
                  />
                  {unknown.length > 0 && (
                    <p id={hintId} className="muted snippet-unknown">
                      {t("snippets.unknownHint", {
                        names: unknown.map((name) => `{{${name}}}`).join(", "),
                      })}
                    </p>
                  )}
                </div>
                <div className="snippet-actions">
                  <button
                    type="button"
                    className={`icon-button snippet-pin${snippet.pinned === true ? " pinned" : ""}`}
                    aria-label={`${t("snippets.pin")}: ${label}`}
                    aria-pressed={snippet.pinned === true}
                    title={t(snippet.pinned === true ? "snippets.unpin" : "snippets.pin")}
                    onClick={() => {
                      update(snippet.id, { pinned: snippet.pinned !== true });
                    }}
                  >
                    <StarIcon filled={snippet.pinned === true} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`${t("snippets.moveUp")}: ${label}`}
                    title={t("snippets.moveUp")}
                    disabled={index === 0}
                    onClick={() => {
                      onChange(moveSnippet(snippets, snippet.id, -1));
                      // At the top the button turns off; the keyboard moves to the text instead.
                      if (index === 1) setFocusId(snippet.id);
                    }}
                  >
                    <ArrowUpIcon />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`${t("snippets.moveDown")}: ${label}`}
                    title={t("snippets.moveDown")}
                    disabled={index === snippets.length - 1}
                    onClick={() => {
                      onChange(moveSnippet(snippets, snippet.id, 1));
                      if (index === snippets.length - 2) setFocusId(snippet.id);
                    }}
                  >
                    <ArrowDownIcon />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`${t("snippets.delete")}: ${label}`}
                    title={t("snippets.delete")}
                    onClick={() => {
                      remove(index);
                    }}
                  >
                    <TrashIcon />
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="settings-row snippet-add">
        <button
          type="button"
          className="secondary-button with-icon"
          disabled={snippets.length >= SNIPPET_LIMIT}
          onClick={add}
        >
          <PlusIcon />
          {t("snippets.add")}
        </button>
      </div>
      <Advanced summary={t("snippets.variables")}>
        <div className="snippet-variables">
          <p className="muted">{t("snippets.variablesHelp")}</p>
          <dl>
            {SNIPPET_VARIABLES.map((name) => (
              <Fragment key={name}>
                <dt>
                  <code>{`{{${name}}}`}</code>
                </dt>
                <dd className="muted">{t(VARIABLE_HELP[name])}</dd>
              </Fragment>
            ))}
            <dt>
              <code>{`{{?${t("snippets.gapExample")}}}`}</code>
            </dt>
            <dd className="muted">{t("snippets.varGap")}</dd>
          </dl>
        </div>
      </Advanced>
    </>
  );
}
