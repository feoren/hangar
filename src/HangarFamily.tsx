// The Hangar family in the settings, below Hangar's own version: one line per sibling desktop app
// with its logo, name, one line about it and exactly one button. "Open" while Hangar can start the
// app, otherwise "Learn more", which opens the app's product page in the browser. Hangar Backup
// has no desktop app Hangar could start (a background agent with a web interface on the person's
// own server), so its line only ever offers "Learn more". Hangar Server is not listed.

import { useEffect, useState } from "react";

import { api, errorText, type FamilyApp } from "./api";
import { AppLogo, logoShapes, type LogoShapes } from "./AppLogo";
import backupSvg from "./assets/hangar-backup/hangar-backup.svg?raw";
import driveSvg from "./assets/hangar-drive/hangar-drive.svg?raw";
import noteSvg from "./assets/hangar-note/hangar-note.svg?raw";
import { useT, type MessageKey } from "./i18n";
import { GENERAL_FOLDER } from "./notes";
import { parseNoteAppStatus } from "./notesMode";
import { SettingsGroup } from "./SettingsParts";

interface SiblingBase {
  /** A product name, the same in every language. */
  name: string;
  about: MessageKey;
  shapes: LogoShapes;
}

/** A desktop app Hangar can start; its page comes from the backend's fixed list (family.rs). */
interface DesktopSibling extends SiblingBase {
  kind: "desktop";
  app: FamilyApp;
}

/** An app without a desktop program to start: its line only opens its public page. */
interface WebSibling extends SiblingBase {
  kind: "web";
  id: string;
  /** A fixed https address, opened like a plain web link from the terminal. */
  page: string;
}

type Sibling = DesktopSibling | WebSibling;

/** Hangar Backup's page until the product site has one of its own. */
export const BACKUP_PAGE = "https://github.com/feoren/hangar-backup";

export const SIBLINGS: readonly Sibling[] = [
  {
    kind: "desktop",
    app: "note",
    name: "Hangar Note",
    about: "family.noteAbout",
    shapes: logoShapes(noteSvg),
  },
  {
    kind: "desktop",
    app: "drive",
    name: "Hangar Drive",
    about: "family.driveAbout",
    shapes: logoShapes(driveSvg),
  },
  {
    kind: "web",
    id: "backup",
    page: BACKUP_PAGE,
    name: "Hangar Backup",
    about: "family.backupAbout",
    shapes: logoShapes(backupSvg),
  },
];

const siblingKey = (sibling: Sibling): string =>
  sibling.kind === "desktop" ? sibling.app : sibling.id;

/** Whether Hangar can start each app; `null` while the backend has not answered. */
export type Installed = Readonly<Record<FamilyApp, boolean | null>>;

/** The one button of a line: none while unknown, so an installed app never offers its page. */
export function familyAction(installed: boolean | null): "open" | "learnMore" | null {
  if (installed === null) return null;
  return installed ? "open" : "learnMore";
}

async function canOpen(app: FamilyApp): Promise<boolean> {
  if (app === "note") return parseNoteAppStatus(await api.hangarNoteStatus()).installed;
  return (await api.hangarDriveCanOpen()) === true;
}

/** Opens the app; Hangar Note on its General area, as a start without a folder does (ADR 0026). */
function openApp(app: FamilyApp): Promise<null> {
  return app === "note" ? api.hangarNoteOpen(GENERAL_FOLDER, null) : api.hangarDriveOpen();
}

/**
 * Asked when the section opens and again whenever the window gets the focus, since an app may
 * have been installed or removed meanwhile (like the notes area's Hangar Note entry). `recheck`
 * asks again after an open that failed.
 */
function useInstalled(): [Installed, () => void] {
  const [installed, setInstalled] = useState<Installed>({ note: null, drive: null });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let alive = true;
    const look = () => {
      for (const sibling of SIBLINGS) {
        if (sibling.kind !== "desktop") continue;
        const { app } = sibling;
        void canOpen(app)
          .catch(() => false)
          .then((answer) => {
            if (alive) setInstalled((current) => ({ ...current, [app]: answer }));
          });
      }
    };
    look();
    window.addEventListener("focus", look);
    return () => {
      alive = false;
      window.removeEventListener("focus", look);
    };
  }, [round]);
  return [
    installed,
    () => {
      setRound((current) => current + 1);
    },
  ];
}

function FamilyRow({
  sibling,
  installed,
  onFailed,
}: {
  sibling: Sibling;
  installed: boolean | null;
  onFailed: () => void;
}) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const action = familyAction(installed);
  const run = () => {
    setError(null);
    const done =
      sibling.kind === "web"
        ? api.openWebUrl(sibling.page)
        : action === "open"
          ? openApp(sibling.app)
          : api.familyOpenPage(sibling.app);
    done.catch((e: unknown) => {
      setError(errorText(e));
      onFailed();
    });
  };
  return (
    <div className="setting">
      <div className="setting-line family-row">
        <AppLogo shapes={sibling.shapes} size={26} className="family-logo" />
        <span className="setting-text">
          <span className="setting-label">{sibling.name}</span>
          {/* A live region, so a failed start is read out where the line's text was. */}
          <span
            className={error === null ? "setting-help" : "setting-help error-text"}
            role="status"
          >
            {error ?? t(sibling.about)}
          </span>
        </span>
        {action !== null && (
          <span className="setting-control">
            <button
              type="button"
              className="secondary-button"
              aria-label={t(action === "open" ? "family.openApp" : "family.learnMoreAbout", {
                app: sibling.name,
              })}
              onClick={run}
            >
              {t(action === "open" ? "family.open" : "family.learnMore")}
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

/** The sibling apps of the Hangar family, one line each. */
export function HangarFamily() {
  const t = useT();
  const [installed, recheck] = useInstalled();
  return (
    <SettingsGroup setting="family" title={t("family.title")}>
      {SIBLINGS.map((sibling) => (
        <FamilyRow
          key={siblingKey(sibling)}
          sibling={sibling}
          // Nothing to start, so nothing to ask: its line offers its page right away.
          installed={sibling.kind === "desktop" ? installed[sibling.app] : false}
          onFailed={recheck}
        />
      ))}
    </SettingsGroup>
  );
}
