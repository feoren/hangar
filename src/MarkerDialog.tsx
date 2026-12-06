import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Dialog } from "./Dialog";
import { getCurrentLanguage, useT, type Translate } from "./i18n";
import { CloseIcon } from "./icons";
import {
  MARKER_HUE_NAMES,
  MARKER_PALETTE,
  MARKER_TONES,
  markerColorParts,
  NO_MARKER,
  normalizeMarkerColor,
  parseEmoji,
  type Marker,
  type MarkerTone,
} from "./marker";
import { emojiWords, searchEmoji } from "./markerEmoji";
import type { MarkerEmojiCategory } from "./markerEmojiData";
import { MARKER_ICON_IDS, MarkerIcon, markerIconMatches, markerIconName } from "./markerIcons";
import { loadRecent, samePick, saveRecent, withRecent, type MarkerPick } from "./markerRecent";

interface Props {
  title: string;
  marker: Marker | undefined;
  /** Every change applies at once, so the sidebar shows it while the dialog is open. */
  onChange: (marker: Marker) => void;
  onClose: () => void;
}

type Tab = "icons" | "emoji";

const CATEGORY_NAMES = {
  work: "marker.cat.work",
  tech: "marker.cat.tech",
  nature: "marker.cat.nature",
  animals: "marker.cat.animals",
  food: "marker.cat.food",
  faces: "marker.cat.faces",
  symbols: "marker.cat.symbols",
  travel: "marker.cat.travel",
  flags: "marker.cat.flags",
} as const satisfies Record<MarkerEmojiCategory["id"], string>;

/** The color's spoken name: its hue, with the tone for a light or vivid one. */
function colorName(color: string, t: Translate): string {
  const parts = markerColorParts(color);
  if (parts === null) return t("marker.custom");
  const hue = t(MARKER_HUE_NAMES[parts.hue]);
  if (parts.tone === "light") return t("marker.toneLight", { color: hue });
  if (parts.tone === "vivid") return t("marker.toneVivid", { color: hue });
  return hue;
}

/**
 * The next button of a picker for an arrow key, by where the buttons stand: left and right to the
 * neighbor, up and down to the button in the next row nearest to the same column, across the
 * headings between categories. Home and End go to the first and the last.
 */
function neighbor(
  buttons: readonly HTMLElement[],
  from: HTMLElement,
  key: string,
): HTMLElement | undefined {
  const index = buttons.indexOf(from);
  if (key === "ArrowLeft") return buttons[index - 1];
  if (key === "ArrowRight") return buttons[index + 1];
  if (key === "Home") return buttons[0];
  if (key === "End") return buttons[buttons.length - 1];
  const down = key === "ArrowDown";
  const here = from.getBoundingClientRect();
  const centre = here.left + here.width / 2;
  const rows = buttons
    .map((button) => ({ button, box: button.getBoundingClientRect() }))
    .filter(({ box }) => (down ? box.top > here.top + 2 : box.top < here.top - 2));
  if (rows.length === 0) return undefined;
  const nearest = down
    ? Math.min(...rows.map(({ box }) => box.top))
    : Math.max(...rows.map(({ box }) => box.top));
  return rows
    .filter(({ box }) => Math.abs(box.top - nearest) < 2)
    .sort(
      (a, b) =>
        Math.abs(a.box.left + a.box.width / 2 - centre) -
        Math.abs(b.box.left + b.box.width / 2 - centre),
    )[0]?.button;
}

/**
 * Color, icon and emoji of a session. A big palette (twelve hues, each light, medium and vivid) and
 * an own color; below it a search over line icons and emoji with the ones used last on top. Every
 * change applies at once. The pickers are grids the arrow keys move through.
 */
export function MarkerDialog({ title, marker, onChange, onClose }: Props) {
  const t = useT();
  const language = getCurrentLanguage();
  const current = marker ?? NO_MARKER;
  const [tab, setTab] = useState<Tab>(current.emoji !== null ? "emoji" : "icons");
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<MarkerPick[]>(loadRecent);
  const [emojiText, setEmojiText] = useState(current.emoji ?? "");
  const emojiValid = parseEmoji(emojiText) !== undefined;
  const picker = useRef<HTMLDivElement>(null);

  const apply = (next: Marker) => {
    const { icon, ...rest } = next;
    onChange(icon === null || icon === undefined ? rest : { ...rest, icon });
  };
  const setColor = (color: string | null) => {
    apply({ ...current, color });
  };
  const choose = (pick: MarkerPick) => {
    const on = pick.kind === "icon" ? current.icon === pick.value : current.emoji === pick.value;
    if (on) {
      apply({ ...current, icon: null, emoji: null });
      setEmojiText("");
      return;
    }
    const list = withRecent(recent, pick);
    setRecent(list);
    saveRecent(list);
    if (pick.kind === "icon") {
      apply({ ...current, icon: pick.value, emoji: null });
      setEmojiText("");
    } else {
      apply({ ...current, icon: null, emoji: pick.value });
      setEmojiText(pick.value);
    }
  };
  const typeEmoji = (text: string) => {
    setEmojiText(text);
    const emoji = parseEmoji(text);
    if (emoji !== undefined)
      apply({ ...current, emoji, icon: emoji === null ? current.icon : null });
  };

  const icons = useMemo(
    () => MARKER_ICON_IDS.filter((id) => markerIconMatches(id, query)),
    [query],
  );
  const emoji = useMemo(() => searchEmoji(query), [query]);
  const recents = useMemo(
    () =>
      recent.filter((pick) =>
        query.trim() === ""
          ? pick.kind === (tab === "icons" ? "icon" : "emoji")
          : pick.kind === "icon"
            ? markerIconMatches(pick.value, query)
            : (emojiWords(pick.value) ?? "").includes(query.trim().toLowerCase()),
      ),
    [recent, query, tab],
  );

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.classList.contains("marker-cell")) return;
    const buttons = [...(picker.current?.querySelectorAll<HTMLElement>(".marker-cell") ?? [])];
    const next = neighbor(buttons, target, event.key);
    event.preventDefault();
    next?.focus();
  };

  const isOn = (pick: MarkerPick) =>
    pick.kind === "icon" ? current.icon === pick.value : current.emoji === pick.value;
  /**
   * The cells in the order they are shown, each with a key unique across the grids. One of them is
   * the tab stop: the first chosen one shown, else the first, so the grid stays reachable when the
   * choice is on the other tab or filtered out, and a choice also among the last picks counts once.
   */
  const shown: { pick: MarkerPick; key: string }[] = [
    ...recents.map((pick) => ({ pick, key: `recent-${pick.kind}-${pick.value}` })),
    ...(tab === "icons"
      ? icons.map((id) => ({ pick: { kind: "icon", value: id } as const, key: `icon-${id}` }))
      : emoji.flatMap((category) =>
          category.entries.map((entry) => ({
            pick: { kind: "emoji", value: entry.emoji } as const,
            key: `emoji-${category.id}-${entry.emoji}`,
          })),
        )),
  ];
  const tabStop = (shown.find(({ pick }) => isOn(pick)) ?? shown[0])?.key;

  const cell = (pick: MarkerPick, key: string): ReactNode => {
    const on = isOn(pick);
    const label =
      pick.kind === "icon"
        ? markerIconName(pick.value, language)
        : (emojiWords(pick.value)?.split(" ").slice(0, 3).join(" ") ?? pick.value);
    return (
      <button
        key={key}
        type="button"
        className={on ? "marker-cell on" : "marker-cell"}
        aria-pressed={on}
        aria-label={label}
        title={label}
        // One cell is the tab stop (`tabStop`); the arrows move on from there.
        tabIndex={key === tabStop ? 0 : -1}
        onClick={() => {
          choose(pick);
        }}
      >
        {pick.kind === "icon" ? <MarkerIcon id={pick.value} size={18} /> : pick.value}
      </button>
    );
  };

  const empty = tab === "icons" ? icons.length === 0 : emoji.length === 0;

  return (
    <Dialog labelledBy="marker-title" className="marker-dialog" onClose={onClose}>
      <div className="dialog-header">
        <h2 id="marker-title">
          {t("marker.title")}
          <span className="marker-dialog-session">{title}</span>
        </h2>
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

      <fieldset className="settings-group marker-group">
        <legend>{t("marker.color")}</legend>
        <div className="marker-palette" role="radiogroup" aria-label={t("marker.color")}>
          <label className="swatch marker-none" title={t("marker.none")}>
            <input
              type="radio"
              name="marker-color"
              aria-label={t("marker.none")}
              checked={current.color === null}
              data-autofocus={current.color === null ? true : undefined}
              onChange={() => {
                setColor(null);
              }}
            />
            <span className="swatch-color" aria-hidden="true" />
          </label>
          <label
            className={
              current.color !== null && markerColorParts(current.color) === null
                ? "swatch custom selected"
                : "swatch custom"
            }
            title={t("marker.ownColor")}
          >
            <input
              type="color"
              aria-label={t("marker.ownColor")}
              value={current.color ?? "#4a8fe7"}
              onChange={(event) => {
                setColor(normalizeMarkerColor(event.currentTarget.value));
              }}
            />
          </label>
        </div>
        {/* Three rows (light, medium, vivid) of twelve hues, left to right by hue. */}
        <div className="marker-hues" role="radiogroup" aria-label={t("marker.color")}>
          {MARKER_TONES.map((tone: MarkerTone) =>
            MARKER_PALETTE.map((entry) => {
              const color = entry[tone];
              const name = colorName(color, t);
              return (
                <label key={color} className="swatch" title={name}>
                  <input
                    type="radio"
                    name="marker-color"
                    aria-label={name}
                    checked={current.color === color}
                    data-autofocus={current.color === color ? true : undefined}
                    onChange={() => {
                      setColor(color);
                    }}
                  />
                  <span className="swatch-color" style={{ background: color }} />
                </label>
              );
            }),
          )}
        </div>
      </fieldset>

      <fieldset className="settings-group marker-group">
        <legend>{t("marker.symbol")}</legend>
        <div className="marker-find">
          <input
            type="search"
            className="text-input marker-search"
            aria-label={t("marker.search")}
            placeholder={t("marker.search")}
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
          <div className="marker-tabs" role="tablist" aria-label={t("marker.symbol")}>
            {(["icons", "emoji"] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={tab === id ? "marker-tab on" : "marker-tab"}
                onClick={() => {
                  setTab(id);
                }}
              >
                {t(id === "icons" ? "marker.tabIcons" : "marker.tabEmoji")}
              </button>
            ))}
          </div>
        </div>

        <div
          className="marker-picker"
          ref={picker}
          onKeyDown={onGridKey}
          role="group"
          aria-label={t(tab === "icons" ? "marker.tabIcons" : "marker.tabEmoji")}
        >
          {recents.length > 0 && (
            <section className="marker-section">
              <h3>{t("marker.recent")}</h3>
              <div className="marker-grid">
                {recents.map((pick) => cell(pick, `recent-${pick.kind}-${pick.value}`))}
              </div>
            </section>
          )}
          {tab === "icons" && icons.length > 0 && (
            <div className="marker-grid">
              {icons.map((id) => cell({ kind: "icon", value: id }, `icon-${id}`))}
            </div>
          )}
          {tab === "emoji" &&
            emoji.map((category) => (
              <section key={category.id} className="marker-section">
                <h3>{t(CATEGORY_NAMES[category.id])}</h3>
                <div className="marker-grid">
                  {category.entries.map((entry) =>
                    cell(
                      { kind: "emoji", value: entry.emoji },
                      `emoji-${category.id}-${entry.emoji}`,
                    ),
                  )}
                </div>
              </section>
            ))}
          {empty && recents.length === 0 && (
            <p className="muted marker-empty">{t("marker.noMatch")}</p>
          )}
        </div>

        <div className="marker-emoji-row">
          <input
            aria-label={t("marker.emoji")}
            className="text-input marker-emoji-input"
            value={emojiText}
            placeholder={t("marker.emojiPlaceholder")}
            aria-invalid={!emojiValid}
            aria-describedby={emojiValid ? undefined : "marker-emoji-error"}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              typeEmoji(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onClose();
              }
            }}
          />
        </div>
        {!emojiValid && (
          <p id="marker-emoji-error" className="muted error-text" role="alert">
            {t("marker.emojiInvalid")}
          </p>
        )}
      </fieldset>

      <div className="dialog-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={
            current.color === null && current.emoji === null && (current.icon ?? null) === null
          }
          onClick={() => {
            setEmojiText("");
            onChange(NO_MARKER);
          }}
        >
          {t("marker.clear")}
        </button>
        <button type="button" className="primary-button" onClick={onClose}>
          {t("marker.done")}
        </button>
      </div>
    </Dialog>
  );
}

export { samePick };
