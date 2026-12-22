// Applying changed settings, in the main window (App.tsx) and in the windows that only read them
// (useStoredSettings.ts).

import { createLanguageSwitch } from "./i18n";
import type { Settings } from "./settings";

type SetSettings = (change: (current: Settings) => Settings) => void;

/**
 * Applies changed settings at once, except the language: that follows when its texts are loaded, so
 * the whole window changes in one frame. If they cannot be loaded, the shown language stays, in the
 * picker too. Of several quick language changes the last one counts; keep one per window for that.
 */
export function createSettingsUpdate(setSettings: SetSettings): (patch: Partial<Settings>) => void {
  const switchLanguage = createLanguageSwitch();
  return ({ language, ...rest }) => {
    setSettings((current) => ({ ...current, ...rest }));
    if (language === undefined) return;
    void switchLanguage(language).then((result) => {
      // Also when it is the stored language already: a window that started before its texts were
      // there shows a stand-in until this change renders it again.
      if (result === "ready") setSettings((current) => ({ ...current, language }));
    });
  };
}
