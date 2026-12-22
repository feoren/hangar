// The settings in a window that only reads them (file viewer, detached side panel): the main window
// writes them to localStorage, and the `storage` event brings every change over.

import { useEffect, useState } from "react";

import { detectLanguage, isLanguageLoaded } from "./i18n";
import { loadSettings, type Settings } from "./settings";
import { createSettingsUpdate } from "./settingsUpdate";

function readSettings(): Settings {
  return loadSettings(detectLanguage(navigator.language));
}

/**
 * The stored settings, kept current. A new language takes effect once its texts are loaded; if that
 * fails, the window stays with the language it shows and takes the other changes.
 */
export function useStoredSettings(): Settings {
  const [settings, setSettings] = useState(readSettings);
  const [updateSettings] = useState(() => createSettingsUpdate(setSettings));

  useEffect(() => {
    const refresh = () => {
      updateSettings(readSettings());
    };
    window.addEventListener("storage", refresh);
    // Changed in the main window while this one was still starting: no event told it.
    if (!isLanguageLoaded(readSettings().language)) refresh();
    return () => {
      window.removeEventListener("storage", refresh);
    };
  }, [updateSettings]);

  return settings;
}
