import { useId, useState } from "react";

import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import { GAP_VALUE_MAX, gapNames, gapsFilled, type GapValues } from "./snippetVariables";
import { snippetLabel, type Snippet } from "./snippets";

interface FieldsProps {
  names: readonly string[];
  values: GapValues;
  onChange: (values: GapValues) => void;
  onKeyDown?: (event: React.KeyboardEvent) => void;
  /** The first field gets the focus when the dialog around it opens. */
  autoFocus?: boolean;
}

/** One field per gap of a text, in the order of the text. */
export function GapFields({ names, values, onChange, onKeyDown, autoFocus = false }: FieldsProps) {
  return names.map((name, index) => (
    <label key={name} className="template-name">
      <span>{name}</span>
      <input
        type="text"
        className="text-input"
        maxLength={GAP_VALUE_MAX}
        value={values.get(name) ?? ""}
        spellCheck={false}
        autoComplete="off"
        data-autofocus={autoFocus && index === 0 ? true : undefined}
        onKeyDown={onKeyDown}
        onChange={(event) => {
          onChange(new Map(values).set(name, event.currentTarget.value));
        }}
      />
    </label>
  ));
}

interface Props {
  snippet: Snippet;
  /** The snippet was picked with Ctrl+Enter: Enter sends here too. */
  send: boolean;
  onConfirm: (values: GapValues, send: boolean) => void;
  onClose: () => void;
}

/**
 * Asks for the gaps of a snippet (`{{?Topic}}`) before it goes into the session. Enter does what
 * the snippet was picked for, Ctrl+Enter always sends.
 */
export function SnippetGapsDialog({ snippet, send, onConfirm, onClose }: Props) {
  const t = useT();
  const id = useId();
  const [values, setValues] = useState<GapValues>(() => new Map());
  const names = gapNames(snippet.text);
  const ready = gapsFilled(names, values);
  const confirm = (sends: boolean) => {
    if (ready) onConfirm(values, sends);
  };

  return (
    <Dialog labelledBy={`${id}-title`} className="template-dialog" onClose={onClose}>
      <div className="dialog-header">
        <h2 id={`${id}-title`}>{snippetLabel(snippet)}</h2>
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
      <form
        onSubmit={(event) => {
          event.preventDefault();
          confirm(send);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !event.ctrlKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) confirm(true);
        }}
      >
        <GapFields names={names} values={values} onChange={setValues} autoFocus />
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="primary-button" disabled={!ready}>
            {t(send ? "broadcast.send" : "snippets.insertButton")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
