import { useT, type MessageKey } from "./i18n";
import { CheckIcon } from "./icons";
import { MODEL_GROUPS, type GroupTone, type ModelGroups } from "./modelGroups";
import { WideRow } from "./SettingsParts";

const NAMES: Record<ModelGroups, MessageKey> = {
  bar: "settings.modelGroups.bar",
  boxes: "settings.modelGroups.boxes",
  colors: "settings.modelGroups.colors",
};

/** The groups each preview draws: enough to see where one ends and the next begins. */
const PREVIEW_GROUPS: readonly GroupTone[] = ["provider", "magnitude"];

/**
 * Settings > Appearance: how the model choice of an agent sets its groups apart, as three cards
 * with a small picture of the menu in the colors on screen.
 */
export function ModelGroupsSetting(props: {
  value: ModelGroups;
  onChange: (value: ModelGroups) => void;
}) {
  const t = useT();
  return (
    <WideRow
      setting="modelGroups"
      label={t("settings.modelGroups")}
      help={t("settings.modelGroupsHelp")}
    >
      {({ labelId, helpId }) => (
        <div
          className="appearance-grid"
          role="radiogroup"
          aria-labelledby={labelId}
          aria-describedby={helpId}
        >
          {MODEL_GROUPS.map((look) => (
            <label key={look} className="appearance-option">
              <input
                type="radio"
                name="model-groups"
                value={look}
                checked={props.value === look}
                onChange={() => {
                  props.onChange(look);
                }}
              />
              <span className={`groups-preview groups-${look}`} aria-hidden="true">
                {PREVIEW_GROUPS.map((tone) => (
                  <span key={tone} className="groups-preview-group" data-tone={tone}>
                    <span className="groups-preview-head">
                      <span className="groups-preview-name" />
                    </span>
                    <span className="groups-preview-row" />
                    <span className="groups-preview-row short" />
                  </span>
                ))}
              </span>
              <span className="appearance-option-name">{t(NAMES[look])}</span>
              <span className="appearance-option-check">
                <CheckIcon size={14} />
              </span>
            </label>
          ))}
        </div>
      )}
    </WideRow>
  );
}
