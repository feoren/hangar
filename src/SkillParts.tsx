// Small parts of Settings, Skills that both the list and one skill's row use: the form for a
// group's name and a button that opens a menu.

import { useId, useRef, useState, type ReactNode } from "react";

import { useT } from "./i18n";
import { PopupMenu, type PopupItem } from "./PopupMenu";

/** A group's name: the field with its problem as text the field points to, and a way out. */
export function NameForm({
  value,
  problem,
  submitLabel,
  onChange,
  onSubmit,
  onCancel,
}: {
  value: string;
  problem: string | null;
  submitLabel: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const problemId = useId();
  return (
    <form
      className="skills-name-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem === null && value.trim() !== "") onSubmit();
      }}
    >
      <input
        className="text-input"
        autoFocus
        aria-label={t("skills.groupNameLabel")}
        placeholder={t("skills.groupNameLabel")}
        aria-invalid={problem !== null}
        aria-describedby={problem === null ? undefined : problemId}
        value={value}
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <button
        type="submit"
        className="primary-button"
        disabled={problem !== null || value.trim() === ""}
      >
        {submitLabel}
      </button>
      <button type="button" className="secondary-button" onClick={onCancel}>
        {t("common.cancel")}
      </button>
      {problem !== null && (
        <span id={problemId} className="error-text">
          {problem}
        </span>
      )}
    </form>
  );
}

/** A button that opens a menu; `label` names both, `children` is what the button shows. */
export function MenuButton({
  className,
  label,
  items,
  children,
}: {
  className: string;
  label: string;
  items: readonly PopupItem[];
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number; above: number } | null>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={label}
        title={label}
        onClick={() => {
          if (at !== null) {
            setAt(null);
            return;
          }
          const rect = button.current?.getBoundingClientRect();
          if (rect !== undefined) setAt({ x: rect.left, y: rect.bottom, above: rect.top });
        }}
      >
        {children}
      </button>
      {at !== null && (
        <PopupMenu
          items={items}
          label={label}
          position={{ x: at.x, y: at.y }}
          flipAbove={at.above}
          anchor={button}
          onClose={(reason) => {
            setAt(null);
            if (reason === "dismiss") button.current?.focus();
          }}
        />
      )}
    </>
  );
}
