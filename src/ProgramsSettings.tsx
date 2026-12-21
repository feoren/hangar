import { useEffect, useRef, useState } from "react";

import type { Profile } from "./api";
import { Badge } from "./Badge";
import { BADGE_COLORS, badgeColor, badgeText, DEFAULT_BADGE_COLOR } from "./format";
import { agentDescriptionKey, useT, type MessageKey, type Translate } from "./i18n";
import { IconFileError, fileToIcon } from "./iconImage";
import { ArrowDownIcon, ArrowUpIcon, CopyIcon, GripIcon, PlusIcon } from "./icons";
import { ProfileEditor } from "./ProfileEditor";
import {
  arrangedProfiles,
  DEFAULT_PROGRAM_PREFS,
  iconChoice,
  iconMode,
  isHidden,
  moveTo,
  normalizeLetters,
  withHidden,
  withIcon,
  type BadgeLook,
  type IconMode,
  type ProgramPrefs,
} from "./programPrefs";
import type { ProgramVersions } from "./programs";
import { ProgramUpdateOffer, type UpdateActions } from "./ProgramUpdateOffer";
import type { Settings } from "./settings";
import { SettingScope, SettingsGroup, Switch, SwitchRow, useSettingAnchor } from "./SettingsParts";
import type { ProgramUpdateState } from "./useProgramUpdates";
import { GalleryLink } from "./GalleryLink";

interface Props {
  settings: Settings;
  profiles: Profile[];
  versions: ProgramVersions;
  programUpdates: ProgramUpdateState;
  /** "Update" on a program row (one click, or a question while the program runs). */
  updateActions: UpdateActions;
  badgeFor: (profileId: string) => BadgeLook;
  onChange: (patch: Partial<Settings>) => void;
  /** The backend saved or deleted a profile: its new list replaces the current one. */
  onProfiles: (profiles: Profile[]) => void;
}

/** Color names of the letter palette, in the order of BADGE_COLORS. */
const BADGE_COLOR_NAMES: readonly MessageKey[] = [
  "color.blue",
  "color.violet",
  "color.teal",
  "color.orange",
  "color.pink",
  "color.green",
];

const ICON_MODES: readonly { mode: IconMode; label: MessageKey }[] = [
  { mode: "auto", label: "settings.iconAuto" },
  { mode: "letters", label: "settings.iconLetters" },
  { mode: "image", label: "settings.iconImage" },
];

type FocusTarget = { id: string; button: "up" | "down" };

/**
 * "Terminals & Agents" section, first part: order installed entries (drag by the handle, or the
 * arrow buttons that show on hover and focus), show or hide them, and customize one. Each row has
 * a single button: its form holds the icon as well as the program's own fields. Below the list,
 * the switches for versions and program icons. Catalog agents that are not installed yet come
 * from `AvailableList`, which the dialog places further down.
 */
export function ProgramsSettings(props: Props) {
  const { settings, profiles, versions, programUpdates, badgeFor, onChange } = props;
  const t = useT();
  const prefs = settings.programs;
  const arranged = arrangedProfiles(profiles, prefs);
  const shownIds = arranged.map((profile) => profile.id);
  const [announcement, setAnnouncement] = useState("");
  const [resetDone, setResetDone] = useState(false);
  const anchor = useSettingAnchor("programList");
  /** Counts resets, so an open icon choice starts over from the stored (default) icon. */
  const [resets, setResets] = useState(0);
  /** Profile form: an entry's id, "new" for a new program, or `null`. */
  const [openForm, setOpenForm] = useState<string | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const formButtons = useRef(new Map<string, HTMLButtonElement>());
  /** Set by the open editor: asks before unsaved secret values would be dropped. */
  const closeGuard = useRef<(() => boolean) | null>(null);
  /** Opens another form (or none) unless the open editor still holds unsaved secret values. */
  const switchForm = (next: string | null) => {
    if (closeGuard.current !== null && !closeGuard.current()) return;
    setOpenForm(next);
  };
  const [drag, setDrag] = useState<{ id: string; index: number } | null>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<FocusTarget | null>(null);
  const dragStart = useRef<{ mids: { id: string; mid: number }[] } | null>(null);

  const update = (next: ProgramPrefs) => {
    setResetDone(false);
    onChange({ programs: next });
  };

  // After moving via a button: focus the same button of the moved row, or the other one at the
  // edge. React moves the row in the DOM, and focus could otherwise get lost.
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const same = buttons.current.get(`${target.id}:${target.button}`);
    const other = buttons.current.get(`${target.id}:${target.button === "up" ? "down" : "up"}`);
    (same && !same.disabled ? same : other)?.focus();
  });

  const announceMove = (id: string, index: number) => {
    const profile = arranged.find((p) => p.id === id);
    if (!profile) return;
    setAnnouncement(
      t("settings.moved", { name: profile.name, position: index + 1, count: arranged.length }),
    );
  };

  const moveBy = (id: string, delta: -1 | 1) => {
    const index = shownIds.indexOf(id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= shownIds.length) return;
    pendingFocus.current = { id, button: delta < 0 ? "up" : "down" };
    update({ ...prefs, order: moveTo(shownIds, prefs.order, id, target) });
    announceMove(id, target);
  };

  /** Drop position while dragging: number of other rows whose middle lies above the pointer. */
  const dropIndex = (id: string, clientY: number) => {
    const mids = dragStart.current?.mids ?? [];
    return mids.filter((row) => row.id !== id && row.mid < clientY).length;
  };

  const onHandleDown = (event: React.PointerEvent<HTMLSpanElement>, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = {
      mids: shownIds.map((rowId) => {
        const rect = rows.current.get(rowId)?.getBoundingClientRect();
        return { id: rowId, mid: rect ? rect.top + rect.height / 2 : 0 };
      }),
    };
    setDrag({ id, index: shownIds.indexOf(id) });
  };

  const onHandleMove = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (!drag) return;
    const index = dropIndex(drag.id, event.clientY);
    if (index !== drag.index) setDrag({ id: drag.id, index });
  };

  const endDrag = (commit: boolean) => {
    if (drag && commit && drag.index !== shownIds.indexOf(drag.id)) {
      update({ ...prefs, order: moveTo(shownIds, prefs.order, drag.id, drag.index) });
      announceMove(drag.id, drag.index);
    }
    dragStart.current = null;
    setDrag(null);
  };

  // While dragging, the row already sits at its target position; it is saved on release.
  const shown = drag
    ? moveTo(shownIds, [], drag.id, drag.index).flatMap((id) => arranged.filter((p) => p.id === id))
    : arranged;
  /** The user's own entries whose program is not found: editable here, or they would vanish. */
  const missing = profiles.filter((profile) => profile.editable === true && !profile.installed);
  const takenIds = profiles.map((profile) => profile.id);
  /** Closing the form returns the focus to the button that opened it. */
  const closeForm = () => {
    const key = openForm;
    setOpenForm(null);
    requestAnimationFrame(() => {
      const button = key === "new" ? newButton.current : formButtons.current.get(key ?? "");
      (button ?? newButton.current)?.focus();
    });
  };
  const formButton = (profile: Profile) => {
    const formOpen = openForm === profile.id;
    const label =
      profile.editable === true
        ? t("profile.editFor", { name: profile.name })
        : t("profile.customizeFor", { name: profile.name });
    return (
      <button
        type="button"
        className={formOpen ? "chip-button open" : "chip-button"}
        ref={(element) => {
          if (element) formButtons.current.set(profile.id, element);
          else formButtons.current.delete(profile.id);
        }}
        aria-expanded={formOpen}
        aria-label={label}
        title={label}
        onClick={() => {
          switchForm(formOpen ? null : profile.id);
        }}
      >
        {profile.editable === true ? t("profile.edit") : t("profile.customize")}
      </button>
    );
  };
  /** The form of an entry; installed entries choose their icon at its top. */
  const formFor = (profile: Profile, withIconChoice: boolean) =>
    openForm === profile.id && (
      <ProfileEditor
        key={profile.id}
        profile={profile}
        takenIds={takenIds}
        onProfiles={props.onProfiles}
        onClose={closeForm}
        closeGuardRef={closeGuard}
        icon={
          withIconChoice ? (
            <IconEditor
              key={resets}
              id={`icon-editor-${profile.id}`}
              profile={profile}
              prefs={prefs}
              onChange={update}
            />
          ) : undefined
        }
      />
    );

  return (
    <>
      <GalleryLink kind="profile" />
      {anchor.shown && (
        <section
          className={anchor.flash ? "setting-group setting-flash" : "setting-group"}
          data-setting="programList"
          aria-labelledby="programs-installed"
        >
          <SettingScope>
            <h4 id="programs-installed" className="setting-group-title">
              {t("settings.installedPrograms")}
            </h4>
            {arranged.length === 0 ? (
              <p className="muted setting-group-desc">{t("settings.noInstalled")}</p>
            ) : (
              <>
                <p id="programs-installed-help" className="muted setting-group-desc">
                  {t("settings.installedHelp")}
                </p>
                {/* Column header for the switches; each switch carries the text itself too (aria-label). */}
                <div className="program-list-head" aria-hidden="true">
                  <span className="program-list-head-label">{t("settings.showInSidebar")}</span>
                </div>
                <ul
                  className={drag ? "program-list dragging-active" : "program-list"}
                  aria-labelledby="programs-installed"
                  aria-describedby="programs-installed-help"
                >
                  {shown.map((profile, index) => {
                    const hidden = isHidden(prefs, profile.id);
                    const version = versions.get(profile.id);
                    const programUpdate = programUpdates.updates.get(profile.id);
                    const className = [
                      "program-item",
                      drag?.id === profile.id ? "dragging" : "",
                      hidden ? "is-hidden" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <li
                        key={profile.id}
                        className={className}
                        ref={(element) => {
                          if (element) rows.current.set(profile.id, element);
                          else rows.current.delete(profile.id);
                        }}
                      >
                        <div className="program-row">
                          {/* Mouse only; by keyboard, the arrow buttons move the row. */}
                          <span
                            className="drag-handle"
                            aria-hidden="true"
                            title={t("settings.dragHandle", { name: profile.name })}
                            onPointerDown={(event) => {
                              onHandleDown(event, profile.id);
                            }}
                            onPointerMove={onHandleMove}
                            onPointerUp={() => {
                              endDrag(true);
                            }}
                            onPointerCancel={() => {
                              endDrag(false);
                            }}
                          >
                            <GripIcon />
                          </span>
                          <Badge look={badgeFor(profile.id)} />
                          <span className="program-name">
                            <span className="program-title-line">
                              <span className="program-title" title={profile.name}>
                                {profile.name}
                              </span>
                              {hidden && (
                                <span className="program-tag">{t("settings.hidden")}</span>
                              )}
                            </span>
                            {version && <span className="program-version">{version}</span>}
                          </span>
                          <span className="program-actions">
                            {/* Shown on hover and while the focus is in the row; Tab always reaches them. */}
                            <span className="program-move">
                              <button
                                type="button"
                                className="icon-button"
                                ref={(element) => {
                                  const key = `${profile.id}:up`;
                                  if (element) buttons.current.set(key, element);
                                  else buttons.current.delete(key);
                                }}
                                aria-label={t("settings.moveUp", { name: profile.name })}
                                title={t("settings.moveUp", { name: profile.name })}
                                disabled={index === 0}
                                onClick={() => {
                                  moveBy(profile.id, -1);
                                }}
                              >
                                <ArrowUpIcon />
                              </button>
                              <button
                                type="button"
                                className="icon-button"
                                ref={(element) => {
                                  const key = `${profile.id}:down`;
                                  if (element) buttons.current.set(key, element);
                                  else buttons.current.delete(key);
                                }}
                                aria-label={t("settings.moveDown", { name: profile.name })}
                                title={t("settings.moveDown", { name: profile.name })}
                                disabled={index === shown.length - 1}
                                onClick={() => {
                                  moveBy(profile.id, 1);
                                }}
                              >
                                <ArrowDownIcon />
                              </button>
                            </span>
                            {formButton(profile)}
                          </span>
                          <span className="program-visible">
                            <Switch
                              checked={!hidden}
                              label={`${t("settings.showInSidebar")}: ${profile.name}`}
                              onChange={(visible) => {
                                update(withHidden(prefs, profile.id, !visible));
                              }}
                            />
                          </span>
                        </div>
                        {programUpdate?.updateAvailable && (
                          <ProgramUpdateOffer
                            className="in-settings"
                            details
                            name={profile.name}
                            update={programUpdate}
                            updating={props.updateActions.updating.has(profile.id)}
                            confirming={props.updateActions.confirming === profile.id}
                            onRequest={() => {
                              props.updateActions.request(profile.id);
                            }}
                            onConfirm={() => {
                              props.updateActions.confirm(profile.id);
                            }}
                            onCancel={props.updateActions.cancel}
                          />
                        )}
                        {formFor(profile, true)}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            <div className="sr-only" role="status">
              {announcement}
            </div>
            {missing.length > 0 && (
              <>
                <h5 className="settings-minor">{t("profile.missingTitle")}</h5>
                <ul className="program-list">
                  {missing.map((profile) => (
                    <li key={profile.id} className="program-item is-hidden">
                      <div className="program-row">
                        <Badge look={badgeFor(profile.id)} />
                        <span className="program-name">
                          <span className="program-title-line">
                            <span className="program-title" title={profile.name}>
                              {profile.name}
                            </span>
                            <span className="program-tag">{t("profile.notFound")}</span>
                          </span>
                          <span className="program-version mono" title={profile.command}>
                            {profile.command}
                          </span>
                        </span>
                        <span className="program-actions">{formButton(profile)}</span>
                      </div>
                      {formFor(profile, false)}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="settings-row">
              <button
                ref={newButton}
                type="button"
                className="secondary-button with-icon"
                aria-expanded={openForm === "new"}
                onClick={() => {
                  switchForm(openForm === "new" ? null : "new");
                }}
              >
                <PlusIcon size={12} />
                {t("profile.new")}
              </button>
            </div>
            {openForm === "new" && (
              <div className="program-new">
                <ProfileEditor
                  profile={null}
                  takenIds={takenIds}
                  onProfiles={props.onProfiles}
                  onClose={closeForm}
                  closeGuardRef={closeGuard}
                />
              </div>
            )}
            <p className="setting-footer">
              <button
                type="button"
                className="link-button"
                aria-describedby="reset-programs-help"
                onClick={() => {
                  onChange({ programs: DEFAULT_PROGRAM_PREFS });
                  setResets((count) => count + 1);
                  setResetDone(true);
                }}
              >
                {t("settings.resetPrograms")}
              </button>
              <span id="reset-programs-help" className="muted" role="status">
                {resetDone ? t("settings.programsResetDone") : t("settings.resetProgramsHelp")}
              </span>
            </p>
          </SettingScope>
        </section>
      )}

      <SettingsGroup title={t("settings.display")}>
        <SwitchRow
          setting="showVersions"
          label={t("settings.showVersions")}
          help={t("settings.showVersionsHelp")}
          checked={settings.showVersions}
          onChange={(showVersions) => {
            onChange({ showVersions });
          }}
        />
        <SwitchRow
          setting="showIcons"
          label={t("settings.showIcons")}
          checked={settings.showIcons}
          onChange={(showIcons) => {
            onChange({ showIcons });
          }}
        />
      </SettingsGroup>
    </>
  );
}

/** Automatic, letters or a custom image for an entry. */
function IconEditor({
  id,
  profile,
  prefs,
  onChange,
}: {
  id: string;
  profile: Profile;
  prefs: ProgramPrefs;
  onChange: (next: ProgramPrefs) => void;
}) {
  const t = useT();
  const stored = iconChoice(prefs, profile.id);
  // "Custom image" without an image is only saved after the file is picked; until then it is chosen only here.
  const [mode, setMode] = useState<IconMode>(iconMode(prefs, profile.id));
  const [letters, setLetters] = useState(
    stored?.kind === "letters" ? stored.text : badgeText(profile, profile.id),
  );
  const [imageError, setImageError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const color =
    stored?.kind === "letters"
      ? stored.color
      : (badgeColorInPalette(profile.id) ?? DEFAULT_BADGE_COLOR);

  const setLettersChoice = (text: string, nextColor: string) => {
    const clean = normalizeLetters(text);
    if (clean)
      onChange(withIcon(prefs, profile.id, { kind: "letters", text: clean, color: nextColor }));
  };

  const chooseMode = (next: IconMode) => {
    setMode(next);
    setImageError(null);
    if (next === "auto") onChange(withIcon(prefs, profile.id, null));
    if (next === "letters") setLettersChoice(letters, color);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const src = await fileToIcon(file);
      setImageError(null);
      onChange(withIcon(prefs, profile.id, { kind: "image", src }));
    } catch (error) {
      setImageError(imageErrorText(error, t));
    }
  };

  return (
    <div id={id} className="icon-editor">
      <div
        className="segmented"
        role="radiogroup"
        aria-label={t("settings.iconFor", { name: profile.name })}
      >
        {ICON_MODES.map(({ mode: option, label }) => (
          <label key={option} className="segment">
            <input
              type="radio"
              name={`icon-mode-${profile.id}`}
              value={option}
              checked={mode === option}
              onChange={() => {
                chooseMode(option);
              }}
            />
            <span>{t(label)}</span>
          </label>
        ))}
      </div>

      {mode === "auto" && <p className="muted">{t("settings.iconAutoHelp")}</p>}

      {mode === "letters" && (
        <div className="icon-letters">
          <label className="icon-letters-field">
            <span>{t("settings.letters")}</span>
            <input
              className="text-input letters-input"
              value={letters}
              maxLength={8}
              aria-describedby={`${id}-letters-help`}
              onChange={(event) => {
                const text = normalizeLetters(event.currentTarget.value);
                setLetters(text);
                setLettersChoice(text, color);
              }}
            />
          </label>
          <span id={`${id}-letters-help`} className="muted">
            {t("settings.lettersHelp")}
          </span>
          <fieldset className="settings-group">
            <legend>{t("settings.badgeColor")}</legend>
            <div className="swatches">
              {BADGE_COLORS.map((swatch, index) => {
                const name = t(BADGE_COLOR_NAMES[index] ?? "color.blue");
                return (
                  <label key={swatch} className="swatch" title={name}>
                    <input
                      type="radio"
                      name={`icon-color-${profile.id}`}
                      value={swatch}
                      aria-label={name}
                      checked={color === swatch}
                      onChange={() => {
                        setLettersChoice(letters, swatch);
                      }}
                    />
                    <span className="swatch-color letter-swatch" style={{ background: swatch }}>
                      {normalizeLetters(letters).slice(0, 1)}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>
      )}

      {mode === "image" && (
        <div className="icon-image">
          <div className="settings-row">
            {stored?.kind === "image" && <Badge look={stored} />}
            <button
              type="button"
              className="secondary-button"
              aria-describedby={`${id}-image-help`}
              onClick={() => fileInput.current?.click()}
            >
              {t("settings.chooseImage")}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/svg+xml"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                const input = event.currentTarget;
                void onFile(input.files?.[0]).finally(() => {
                  // Picking the same file again should fire an event again.
                  input.value = "";
                });
              }}
            />
          </div>
          <p id={`${id}-image-help`} className="muted" role="status">
            {imageError ?? t("settings.imageHelp")}
          </p>
        </div>
      )}
    </div>
  );
}

/** Catalog agents that are not installed, with project page and install command. */
export function AvailableList({
  profiles,
  installing,
  onInstall,
}: {
  profiles: Profile[];
  /** Programs whose install or update session is running right now. */
  installing: ReadonlySet<string>;
  /** Starts the install in a visible session (`api.createInstallSession`). */
  onInstall: (profileId: string) => void;
}) {
  const t = useT();
  const [feedback, setFeedback] = useState<{ id: string; ok: boolean } | null>(null);
  const anchor = useSettingAnchor("availablePrograms");

  const copy = (profile: Profile, command: string) => {
    navigator.clipboard
      .writeText(command)
      .then(() => {
        setFeedback({ id: profile.id, ok: true });
      })
      .catch(() => {
        setFeedback({ id: profile.id, ok: false });
      });
  };

  if (!anchor.shown) return null;
  return (
    <section
      className={anchor.flash ? "setting-group setting-flash" : "setting-group"}
      data-setting="availablePrograms"
      aria-labelledby="programs-available"
    >
      <h4 id="programs-available" className="setting-group-title">
        {t("settings.available")}
      </h4>
      {profiles.length === 0 ? (
        <p className="muted setting-group-desc">{t("settings.noAvailable")}</p>
      ) : (
        <>
          <p className="muted setting-group-desc">{t("settings.availableHelp")}</p>
          {profiles.some((profile) => profile.installable === true) && (
            <p className="muted setting-group-desc">{t("install.help")}</p>
          )}
          <ul className="available-list">
            {profiles.map((profile) => {
              const command = profile.installHint;
              const state = feedback?.id === profile.id ? feedback : null;
              const descriptionKey = agentDescriptionKey(profile.id);
              return (
                <li key={profile.id} className="available-item">
                  <div className="available-head">
                    <span className="program-title">{profile.name}</span>
                    {profile.installable === true && (
                      <button
                        type="button"
                        className="secondary-button install-button"
                        disabled={installing.has(profile.id)}
                        aria-label={t("install.buttonFor", { name: profile.name })}
                        onClick={() => {
                          onInstall(profile.id);
                        }}
                      >
                        {installing.has(profile.id) ? t("install.running") : t("install.button")}
                      </button>
                    )}
                    {command && (
                      <button
                        type="button"
                        className="secondary-button copy-button"
                        onClick={() => {
                          copy(profile, command);
                        }}
                      >
                        <CopyIcon />
                        {t("settings.copyInstall")}
                      </button>
                    )}
                  </div>
                  {descriptionKey && (
                    <p className="muted available-description">{t(descriptionKey)}</p>
                  )}
                  {profile.homepage && (
                    <p className="available-line">
                      <span className="muted">{t("settings.homepage")}: </span>
                      <span className="selectable available-url">{profile.homepage}</span>
                    </p>
                  )}
                  {command ? (
                    <code className="selectable install-command">{command}</code>
                  ) : (
                    <p className="muted">{t("settings.noInstallHint")}</p>
                  )}
                  <p
                    className={
                      state && !state.ok ? "copy-feedback error-text selectable" : "copy-feedback"
                    }
                    role="status"
                  >
                    {state
                      ? state.ok
                        ? t("settings.copied")
                        : t("settings.copyFailed", { command: command ?? "" })
                      : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function badgeColorInPalette(id: string): string | undefined {
  const color = badgeColor(id);
  return BADGE_COLORS.find((swatch) => swatch === color);
}

function imageErrorText(error: unknown, t: Translate): string {
  if (error instanceof IconFileError) {
    if (error.problem === "type") return t("settings.imageType");
    if (error.problem === "size") return t("settings.imageSize");
  }
  return t("settings.imageFailed");
}
