// Hangar Note's logo in the sidebar (ADR 0026, hangarNote.ts): a click starts a new note in
// Hangar Note in the session's working folder. It shows only while Hangar Note is installed; the
// session menu offers the same.

import { AppLogo, LogoButton, logoShapes } from "./AppLogo";
import noteSvg from "./assets/hangar-note/hangar-note.svg?raw";
import { useT } from "./i18n";

/** The logo's shapes, read from the bundled file (NOTICE.md there). */
const SHAPES = logoShapes(noteSvg);

/** Hangar Note's logo, in its own colors: the amber N on its dark tile. Decorative. */
export function HangarNoteLogo({ size = 14 }: { size?: number }) {
  return <AppLogo shapes={SHAPES} size={size} className="hangar-note-logo" />;
}

/** The logo as a button; `className` names where it sits (styles.css, "Hangar Note logo"). */
export function NoteMarkView({
  onNewNote,
  inRow = false,
  size = 14,
  className = "",
}: {
  /** Starts a new note in Hangar Note, once per click or key. */
  onNewNote: () => void;
  inRow?: boolean;
  size?: number;
  className?: string;
}) {
  const t = useT();
  return (
    <LogoButton
      label={t("hangarNote.newNote")}
      inRow={inRow}
      className={["note-mark", inRow ? "" : "icon-button", className].filter(Boolean).join(" ")}
      onPress={onNewNote}
    >
      <HangarNoteLogo size={size} />
    </LogoButton>
  );
}
