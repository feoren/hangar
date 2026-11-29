// The logos of the Hangar family's apps, drawn inline from their bundled, unchanged SVG files
// (NOTICE.md next to each): only their `rect` and `path` shapes with their own sizes and colors.
// Also the button a logo in the sidebar is, inside a session row or on its own.

import type { KeyboardEvent, ReactNode, SyntheticEvent } from "react";

interface Shape {
  kind: "rect" | "path";
  attributes: Readonly<Record<string, string>>;
}

export type LogoShapes = readonly Shape[];

/** The shapes of an app icon with their own attributes, read from its SVG text. */
export function logoShapes(svg: string): LogoShapes {
  return [...svg.matchAll(/<(rect|path)\s([^>]*?)\/>/g)].map((match) => ({
    kind: match[1] === "rect" ? "rect" : "path",
    attributes: Object.fromEntries(
      [...(match[2] ?? "").matchAll(/([a-z-]+)="([^"]*)"/g)].map((pair) => [
        pair[1] ?? "",
        pair[2] ?? "",
      ]),
    ),
  }));
}

/** An app icon of 256 by 256 units at `size` pixels. Decorative: the name always stands next to it. */
export function AppLogo({
  shapes,
  size,
  className,
}: {
  shapes: LogoShapes;
  size: number;
  className: string;
}) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 256 256" aria-hidden="true">
      {shapes.map((shape, index) => {
        const a = shape.attributes;
        return shape.kind === "rect" ? (
          <rect key={index} width={a.width} height={a.height} rx={a.rx} fill={a.fill} />
        ) : (
          <path
            key={index}
            d={a.d}
            fill={a.fill}
            fillRule={a["fill-rule"] === "evenodd" ? "evenodd" : undefined}
          />
        );
      })}
    </svg>
  );
}

/** Keeps an event from reaching the session row around the logo (activate, drag, rename). */
function stop(event: SyntheticEvent) {
  event.stopPropagation();
}

/**
 * A logo that does something on a click. `inRow`: it sits inside the session row's own button,
 * where HTML allows no second button, so it is a focusable element with the button role that
 * keeps every click and key from the row; elsewhere it is a real icon button.
 */
export function LogoButton({
  label,
  inRow,
  className,
  onPress,
  children,
}: {
  /** Its accessible name and tooltip. */
  label: string;
  inRow: boolean;
  /** All its classes; outside a row the caller adds `icon-button`. */
  className: string;
  /** Once per click or key, never on its own. */
  onPress: () => void;
  children: ReactNode;
}) {
  if (!inRow) {
    return (
      <button
        type="button"
        className={className}
        aria-label={label}
        title={label}
        onClick={onPress}
      >
        {children}
      </button>
    );
  }
  return (
    <span
      role="button"
      tabIndex={0}
      className={className}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        onPress();
      }}
      onPointerDown={stop}
      onMouseDown={stop}
      onDoubleClick={stop}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.stopPropagation();
        event.preventDefault();
        if (!event.repeat) onPress();
      }}
      onKeyUp={(event: KeyboardEvent) => {
        // The row's button would take a released space as its own click.
        if (event.key === " ") {
          event.stopPropagation();
          event.preventDefault();
        }
      }}
    >
      {children}
    </span>
  );
}
