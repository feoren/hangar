import { Fragment, useId } from "react";

import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import { currentPlatform, type Platform } from "./platform";
import { plainText } from "./settingsCatalog";
import {
  DICTATION_SHORTCUT,
  dictationKeyName,
  SHORTCUT_GROUPS,
  shortcutKeys,
  type DictationKey,
  type Shortcut,
  type ShortcutGroup,
  type ShortcutLine,
} from "./shortcuts";

interface Props {
  /** The dictation key while dictation is on; `null` leaves its line out (only what works). */
  dictationKey: DictationKey | null;
  /** The platform to write the keys for; the window's own by default. */
  platform?: Platform;
  onClose: () => void;
}

/** The overview's groups, with the dictation key in the terminal group while dictation is on. */
export function overviewGroups(dictationKey: DictationKey | null): readonly ShortcutGroup[] {
  if (dictationKey === null) return SHORTCUT_GROUPS;
  const keys: readonly Shortcut[] =
    dictationKey === "ctrlShiftSpace"
      ? [DICTATION_SHORTCUT]
      : dictationKey === "controlRight"
        ? []
        : [{ mods: [], key: dictationKey.toUpperCase() }];
  const line: ShortcutLine = { id: "dictation", label: "shortcuts.dictation", keys };
  return SHORTCUT_GROUPS.map((group) =>
    group.id === "terminal" ? { ...group, lines: [...group.lines, line] } : group,
  );
}

/**
 * Every shortcut of shortcuts.ts on one page ("?", the Help menu or quick access), grouped by
 * what it is for, with the keys as the platform writes them (Ctrl on Windows and Linux, the Mac's
 * symbols on macOS). Read only: the keys are fixed, so there is nothing to change here.
 */
export function ShortcutsDialog({ dictationKey, platform = currentPlatform(), onClose }: Props) {
  const t = useT();
  const id = useId();
  const mac = platform === "mac";

  const keysOf = (line: ShortcutLine) => {
    // The right Ctrl key has a name of its own rather than a combination.
    if (line.id === "dictation" && dictationKey === "controlRight") {
      return <kbd>{dictationKeyName(dictationKey, t)}</kbd>;
    }
    const combos = mac && line.macKeys !== undefined ? line.macKeys : line.keys;
    return combos.map((combo, index) => (
      <Fragment key={index}>
        {index > 0 && <span className="shortcut-or"> / </span>}
        <span className="key-combo">
          {shortcutKeys(combo, t, platform).map((key, part) => (
            <Fragment key={part}>
              {/* The Mac writes combinations without a plus between the keys. */}
              {part > 0 && !mac && <span className="shortcut-plus">+</span>}
              <kbd>{key}</kbd>
            </Fragment>
          ))}
        </span>
      </Fragment>
    ));
  };

  return (
    <Dialog labelledBy={`${id}-title`} className="shortcuts-dialog" onClose={onClose}>
      <div className="dialog-header">
        <h2 id={`${id}-title`}>{t("shortcuts.title")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          data-autofocus
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <p className="muted shortcuts-intro">{t("shortcuts.intro")}</p>
      <div className="shortcut-groups">
        {overviewGroups(dictationKey).map((group) => (
          <section key={group.id} className="shortcut-group" aria-labelledby={`${id}-${group.id}`}>
            <h3 id={`${id}-${group.id}`} className="shortcut-group-title">
              {t(group.title)}
            </h3>
            <dl className="shortcut-list">
              {group.lines.map((line) => (
                <div key={line.id} className="shortcut-line">
                  <dt>{plainText(t(line.label))}</dt>
                  <dd>{keysOf(line)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
