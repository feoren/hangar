import { useRef, useState } from "react";

import { appearanceMode, type Appearance, type AppearanceSetting } from "./appearance";
import { APPEARANCE_NAMES, appearanceChoices } from "./appearanceMenu";
import { useT } from "./i18n";
import { MoonIcon, SunIcon } from "./icons";
import { PopupMenu, type PopupItem } from "./PopupMenu";

/**
 * The sun (or moon) in the sidebar's last row: a small menu with every appearance and "System",
 * one click switches; the last entry opens Settings > Appearance for the accent and the system
 * pair. The icon shows the way out of the current mode, as the light and dark switch did.
 */
export function AppearanceQuickMenu(props: {
  /** What is on screen ("System" resolved). */
  appearance: Appearance;
  /** What is stored. */
  setting: AppearanceSetting;
  /** What "System" would show right now, named beside it in the menu. */
  systemAppearance: Appearance;
  onChoose: (setting: AppearanceSetting) => void;
  onMore: () => void;
}) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<{ x: number; y: number; flipAbove: number } | null>(null);
  const label = t("appearance.named", { name: t(APPEARANCE_NAMES[props.appearance]) });

  const items: PopupItem[] = [
    ...appearanceChoices(t, props.setting, props.systemAppearance).map((choice): PopupItem => ({
      type: "action",
      key: choice.setting,
      label: choice.name,
      ...(choice.detail === undefined ? {} : { detail: choice.detail }),
      current: choice.current,
      run: () => {
        props.onChoose(choice.setting);
      },
    })),
    { type: "separator", key: "more-separator" },
    { type: "action", key: "more", label: t("appearance.more"), run: props.onMore },
  ];
  // "System" stands apart from the fixed appearances.
  items.splice(1, 0, { type: "separator", key: "system-separator" });

  return (
    <>
      <button
        ref={button}
        type="button"
        className="icon-button footer-theme"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={place !== null}
        title={label}
        onClick={(event) => {
          if (place !== null) {
            setPlace(null);
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          setPlace({ x: rect.left, y: rect.bottom + 4, flipAbove: rect.top - 4 });
        }}
      >
        {appearanceMode(props.appearance) === "dark" ? <SunIcon /> : <MoonIcon />}
      </button>
      {place !== null && (
        <PopupMenu
          items={items}
          label={t("settings.theme")}
          position={place}
          flipAbove={place.flipAbove}
          className="appearance-menu"
          anchor={button}
          onClose={() => {
            setPlace(null);
            // Back on the button, also after a choice: another one is one Enter away. "More"
            // opens Settings right after, which takes the focus itself.
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}
