import {
  accentColors,
  ACCENTS,
  APPEARANCES,
  appearancesOfMode,
  surfaces,
  type Accent,
  type Appearance,
  type AppearanceSetting,
} from "./appearance";
import { ACCENT_NAMES, APPEARANCE_NAMES } from "./appearanceMenu";
import { useT } from "./i18n";
import { CheckIcon } from "./icons";
import type { Settings } from "./settings";
import { SettingRow, SettingScope, WideRow } from "./SettingsParts";
import { schemeColors } from "./terminalSchemes";

type AppearancePatch = Partial<
  Pick<Settings, "theme" | "lightAppearance" | "darkAppearance" | "accent">
>;

/**
 * Settings > Appearance, first group: one tile per appearance with a small preview drawn in its
 * own colors (sidebar, a session row, a few terminal lines), "System" first; while "System" is
 * chosen, which light and which dark appearance it shows; the accent as round dots below.
 */
export function AppearanceSettings(props: {
  settings: Settings;
  /** The appearance on screen ("System" resolved), for the accent dots. */
  appearance: Appearance;
  onChange: (patch: AppearancePatch) => void;
}) {
  const { settings, onChange } = props;
  const t = useT();
  const accent = settings.accent;
  const pair = { light: settings.lightAppearance, dark: settings.darkAppearance };
  return (
    <>
      <WideRow setting="theme" label={t("settings.theme")} help={t("settings.themeHelp")}>
        {({ labelId, helpId }) => (
          <div
            className="appearance-grid"
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={helpId}
          >
            <AppearanceTile
              setting="system"
              name={t(APPEARANCE_NAMES.system)}
              checked={settings.theme === "system"}
              onSelect={() => {
                onChange({ theme: "system" });
              }}
            >
              <span className="appearance-split">
                <Preview appearance={pair.light} accent={accent} />
                <Preview appearance={pair.dark} accent={accent} />
              </span>
            </AppearanceTile>
            {APPEARANCES.map((appearance) => (
              <AppearanceTile
                key={appearance}
                setting={appearance}
                name={t(APPEARANCE_NAMES[appearance])}
                checked={settings.theme === appearance}
                own={appearance}
                onSelect={() => {
                  onChange({ theme: appearance });
                }}
              >
                <Preview appearance={appearance} accent={accent} />
              </AppearanceTile>
            ))}
          </div>
        )}
      </WideRow>
      {settings.theme === "system" && (
        // What "System" shows belongs to the choice of "System", as the rows below a switch
        // belong to it: simple mode shows them with the appearance (ADR 0041).
        <SettingScope>
          <PairRow
            setting="lightAppearance"
            label={t("settings.systemLight")}
            mode="light"
            value={pair.light}
            onChange={(lightAppearance) => {
              onChange({ lightAppearance });
            }}
          />
          <PairRow
            setting="darkAppearance"
            label={t("settings.systemDark")}
            mode="dark"
            value={pair.dark}
            onChange={(darkAppearance) => {
              onChange({ darkAppearance });
            }}
          />
        </SettingScope>
      )}
      <SettingRow
        setting="accent"
        label={t("settings.accent")}
        help={t("settings.accentHelp")}
        control={({ labelId, helpId }) => (
          <span
            className="swatches accent-swatches"
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={helpId}
          >
            {ACCENTS.map((choice) => (
              <AccentDot
                key={choice}
                accent={choice}
                name={t(ACCENT_NAMES[choice])}
                color={accentColors(props.appearance, choice).accent}
                checked={accent === choice}
                onSelect={() => {
                  onChange({ accent: choice });
                }}
              />
            ))}
          </span>
        )}
      />
    </>
  );
}

/**
 * One radio tile. A fixed appearance draws its name strip in its own colors; "System" keeps the
 * dialog's, since it stands for two appearances.
 */
function AppearanceTile(props: {
  setting: AppearanceSetting;
  name: string;
  checked: boolean;
  own?: Appearance;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  const own = props.own === undefined ? null : surfaces(props.own);
  return (
    <label
      className="appearance-option"
      style={own === null ? undefined : { background: own.panelRaised, color: own.text }}
    >
      <input
        type="radio"
        name="appearance"
        value={props.setting}
        checked={props.checked}
        onChange={props.onSelect}
      />
      <span className="appearance-preview" aria-hidden="true">
        {props.children}
      </span>
      <span
        className="appearance-option-name"
        style={own === null ? undefined : { borderTopColor: own.border }}
      >
        {props.name}
      </span>
      <span className="appearance-option-check">
        <CheckIcon size={14} />
      </span>
    </label>
  );
}

/**
 * A small picture of the window in an appearance: the sidebar with the chosen session row (its
 * accent edge) and a quiet one, beside a terminal with a prompt, an answer and the cursor.
 * Decoration only; drawn from the same values the app uses.
 */
function Preview({ appearance, accent }: { appearance: Appearance; accent: Accent }) {
  const s = surfaces(appearance);
  const a = accentColors(appearance, accent);
  const terminal = schemeColors("hangar", appearance);
  return (
    <span className="appearance-window" style={{ background: s.bg, borderColor: s.border }}>
      <span className="appearance-side" style={{ background: s.panel, borderColor: s.border }}>
        <span className="appearance-row active" style={{ background: s.hover }}>
          <span className="appearance-edge" style={{ background: a.accent }} />
          <span className="appearance-line wide" style={{ background: s.text }} />
          <span className="appearance-line" style={{ background: s.muted }} />
        </span>
        <span className="appearance-row">
          <span className="appearance-line wide" style={{ background: s.muted }} />
          <span className="appearance-line short" style={{ background: s.muted }} />
        </span>
      </span>
      <span className="appearance-terminal" style={{ background: terminal.background }}>
        <span className="appearance-line wide" style={{ background: terminal.foreground }} />
        <span className="appearance-line" style={{ background: terminal.green }} />
        <span className="appearance-line short" style={{ background: terminal.blue }} />
        <span className="appearance-cursor" style={{ background: terminal.cursor }} />
      </span>
      {/* A button in the accent, as dialogs and forms show it. */}
      <span className="appearance-button" style={{ background: a.primary }} />
    </span>
  );
}

/** Which appearance "System" shows for one mode of the operating system. */
function PairRow(props: {
  setting: "lightAppearance" | "darkAppearance";
  label: string;
  mode: "light" | "dark";
  value: Appearance;
  onChange: (appearance: Appearance) => void;
}) {
  const t = useT();
  const choices = appearancesOfMode(props.mode);
  return (
    <SettingRow
      setting={props.setting}
      label={props.label}
      control={({ labelId }) => (
        <select
          className="select"
          value={props.value}
          aria-labelledby={labelId}
          onChange={(event) => {
            const value = event.currentTarget.value;
            const next = choices.find((choice) => choice === value);
            if (next !== undefined) props.onChange(next);
          }}
        >
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {t(APPEARANCE_NAMES[choice])}
            </option>
          ))}
        </select>
      )}
    />
  );
}

/** One round dot of the accent picker; its name for screen readers and as a tooltip. */
function AccentDot(props: {
  accent: Accent;
  name: string;
  color: string;
  checked: boolean;
  onSelect: () => void;
}) {
  return (
    <label className="swatch" title={props.name}>
      <input
        type="radio"
        name="accent"
        value={props.accent}
        aria-label={props.name}
        checked={props.checked}
        onChange={props.onSelect}
      />
      <span className="swatch-color" style={{ background: props.color }} />
    </label>
  );
}
