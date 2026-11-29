// Hangar Drive's logo in the sidebar (ADR 0024): with a small "+" it backs the project up, with a
// check it says Hangar Drive holds the project (a pause or stop sign while it is paused or
// stopped). Nothing shows where Hangar Drive cannot take the folder (hangarDrive.ts `driveMark`);
// the session menu offers the same hand-over.

import { AppLogo, LogoButton, logoShapes } from "./AppLogo";
import logoSvg from "./assets/hangar-drive/hangar-drive.svg?raw";
import { driveMarkKey, type DriveMark, type DriveState } from "./hangarDrive";
import { useT } from "./i18n";

/** The logo's shapes, read from the bundled file (NOTICE.md there). */
const SHAPES = logoShapes(logoSvg);

/** Hangar Drive's logo, in its own colors: the folded D on its dark tile. Decorative. */
export function HangarDriveLogo({ size = 14 }: { size?: number }) {
  return <AppLogo shapes={SHAPES} size={size} className="hangar-drive-logo" />;
}

type BadgeKind = "add" | DriveState;

/** The small sign on the logo's corner: plus, check, pause or stop, drawn in an 8 px circle. */
function Badge({ kind }: { kind: BadgeKind }) {
  const look = kind === "add" ? "add" : kind === "paused" || kind === "stopped" ? "quiet" : "ok";
  return (
    <span className={`drive-badge ${look}`} aria-hidden="true">
      <svg
        viewBox="0 0 8 8"
        width="8"
        height="8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {kind === "add" && <path d="M4 2v4M2 4h4" />}
        {kind === "paused" && <path d="M3 2.4v3.2M5 2.4v3.2" />}
        {kind === "stopped" && <rect x="2.6" y="2.6" width="2.8" height="2.8" rx="0.4" />}
        {(kind === "active" || kind === "other") && <path d="M2.2 4.2l1.2 1.1 2.4-2.6" />}
      </svg>
    </span>
  );
}

/** The logo with its badge, sized for where it sits. */
function Sign({ kind, size }: { kind: BadgeKind; size: number }) {
  return (
    <span className="drive-sign">
      <HangarDriveLogo size={size} />
      <Badge kind={kind} />
    </span>
  );
}

/**
 * The logo for `mark`. `inRow`: it sits inside the session row's own button (AppLogo.tsx
 * `LogoButton`); elsewhere it is a real icon button.
 */
export function DriveMarkView({
  mark,
  onBackUp,
  inRow = false,
  size = 14,
  className = "",
}: {
  mark: DriveMark;
  /** Hands the folder to Hangar Drive, once per click; Hangar Drive asks the person to confirm. */
  onBackUp: () => void;
  inRow?: boolean;
  size?: number;
  /** Where it sits, for the layout (styles.css, "Hangar Drive logo"). */
  className?: string;
}) {
  const t = useT();
  const classes = (kind: string) => ["drive-mark", kind, className].filter(Boolean).join(" ");
  if (mark.kind === "held") {
    const text = t(driveMarkKey(mark.state));
    return (
      <span className={classes(`held ${mark.state}`)} title={text}>
        <Sign kind={mark.state} size={size} />
        <span className="sr-only">{text}</span>
      </span>
    );
  }
  return (
    <LogoButton
      label={t("drive.backUp")}
      inRow={inRow}
      className={classes(inRow ? "offer" : "offer icon-button")}
      onPress={onBackUp}
    >
      <Sign kind="add" size={size} />
    </LogoButton>
  );
}
