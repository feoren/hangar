// The second brain docked in the sidebar above "Recently opened" (ADR 0040): a section with a head
// like the other groups (fold, title, the project's name) and a button to take it out again; its
// body is the minimap, loaded on demand, as tall as the splitter above the section sets it. While
// the big view or a pane of the split view (ADR 0044) shows the brain, the minimap rests and the
// section says so, so only one WebGL context runs at a time.

import { lazy, Suspense, useId } from "react";

import type { BrainDesign } from "./brainDesign";
import type { BrainPlace } from "./brainDock";
import type { BrainDrawing } from "./brainDrawing";
import type { BrainShape } from "./brainShape";
import type { BrainViewSession } from "./BrainView";
import type { ClaimsSnapshot } from "./claims";
import { useT } from "./i18n";
import { ChevronIcon, CloseIcon } from "./icons";
import type { Theme } from "./theme";

const BrainMinimap = lazy(() =>
  import("./BrainView").then((module) => ({ default: module.BrainMinimap })),
);

export interface BrainDockSectionProps {
  place: BrainPlace;
  /** `aside`: the big view or a pane shows the brain, the minimap rests. */
  state: "aside" | "live";
  /** The brain rests because a pane of the split view shows it, not the big view (ADR 0044). */
  asideInPane?: boolean;
  open: boolean;
  /** Height while open, from the splitter on its top edge (layout.ts fitGroupHeights). */
  height?: number | undefined;
  onToggle: () => void;
  onOpen: () => void;
  onUndock: () => void;
  sessions: readonly BrainViewSession[];
  claims: ClaimsSnapshot;
  finished: ReadonlyMap<number, number>;
  theme: Theme;
  shape: BrainShape;
  design: BrainDesign;
  drawing: BrainDrawing;
  spin: boolean;
  spinSpeed: number;
}

export function BrainDockSection(props: BrainDockSectionProps) {
  const t = useT();
  const bodyId = useId();
  return (
    <section
      className="sidebar-group brain-dock-group"
      style={props.height === undefined ? undefined : { height: props.height }}
      // Its height is set by the sidebar: the room measure (useGroupRoom.ts) leaves it out.
      data-sized={props.height === undefined ? undefined : ""}
    >
      <h2 className="section-title group-title brain-dock-head">
        <button
          type="button"
          className="group-toggle"
          aria-expanded={props.open}
          aria-controls={bodyId}
          onClick={props.onToggle}
        >
          <ChevronIcon size={12} />
          <span className="group-label">{t("brain.title")}</span>
          <span className="brain-dock-project" title={props.place.cwd}>
            {props.place.name}
          </span>
        </button>
        <button
          type="button"
          className="icon-button brain-dock-close"
          aria-label={t("brain.undock")}
          title={t("brain.undock")}
          onClick={props.onUndock}
        >
          <CloseIcon size={12} />
        </button>
      </h2>
      <div id={bodyId} className="group-body brain-dock-body" hidden={!props.open}>
        {props.open &&
          (props.state === "aside" ? (
            <p className="brain-dock-aside">
              {t(props.asideInPane === true ? "brain.openedInPane" : "brain.openedLarge")}
            </p>
          ) : (
            <Suspense fallback={<div className="brain-minimap" aria-hidden="true" />}>
              <BrainMinimap
                place={props.place}
                sessions={props.sessions}
                claims={props.claims}
                finished={props.finished}
                theme={props.theme}
                shape={props.shape}
                design={props.design}
                drawing={props.drawing}
                spin={props.spin}
                spinSpeed={props.spinSpeed}
                onOpen={props.onOpen}
              />
            </Suspense>
          ))}
      </div>
    </section>
  );
}
