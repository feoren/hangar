// The turning of the second brain in the big view's head (ADR 0040): a button that stops it or lets
// it go on, and while it turns the slider for its speed. Both choices live in the settings.

import { useT } from "./i18n";
import { PauseIcon, PlayIcon } from "./icons";
import { rangeFillStyle } from "./rangeFill";
import { BRAIN_SPIN, clampBrainSpin } from "./settings";

export function BrainSpinControl(props: {
  on: boolean;
  speed: number;
  onToggle: (on: boolean) => void;
  onSpeed: (percent: number) => void;
}) {
  const t = useT();
  const label = t(props.on ? "brain.spinStop" : "brain.spinStart");
  const percent = t("settings.percent", { count: props.speed });
  return (
    <div className="brain-spin">
      <button
        type="button"
        className="icon-button"
        aria-label={label}
        title={label}
        onClick={() => {
          props.onToggle(!props.on);
        }}
      >
        {props.on ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
      </button>
      {props.on && (
        <input
          type="range"
          min={BRAIN_SPIN.min}
          max={BRAIN_SPIN.max}
          step={BRAIN_SPIN.step}
          value={props.speed}
          style={rangeFillStyle(props.speed, BRAIN_SPIN.min, BRAIN_SPIN.max)}
          aria-label={t("brain.spinSpeed")}
          aria-valuetext={percent}
          title={`${t("brain.spinSpeed")}: ${percent}`}
          onChange={(event) => {
            props.onSpeed(clampBrainSpin(Number(event.currentTarget.value)));
          }}
        />
      )}
    </div>
  );
}
