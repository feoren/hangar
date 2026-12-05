import { useT } from "./i18n";
import type { Settings } from "./settings";
import { SettingRow, SwitchRow } from "./SettingsParts";
import { pickVoice, voicesFor, type SpeechPrefs } from "./speakQuestions";
import { useSpeechVoices, webSpeaker } from "./speech";

interface Props {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
}

/**
 * "Read aloud who is waiting" in the notifications (ADR 0031): the switch and, while it is on,
 * the voice with a preview, whether only in the background, and whether to say session names.
 * Shown only where the webview speaks and has a voice; elsewhere it does not exist.
 */
export function SpeechSettings({ settings, onChange }: Props) {
  const t = useT();
  const voices = useSpeechVoices();
  if (voices.length === 0) return null;
  const prefs = settings.speech;
  const change = (patch: Partial<SpeechPrefs>) => {
    onChange({ speech: { ...prefs, ...patch } });
  };
  const offered = voicesFor(voices, settings.language);
  const chosen = pickVoice(voices, settings.language, prefs.voice);
  // A voice chosen for another interface language stays selectable instead of vanishing.
  const options = chosen !== null && !offered.includes(chosen) ? [chosen, ...offered] : offered;
  const preview = () => {
    const speaker = webSpeaker(() => ({ language: settings.language, voice: prefs.voice }));
    speaker.cancel();
    speaker.speak(t("speech.waiting", { name: t("speech.sampleName") }));
  };
  return (
    <SwitchRow
      setting="speech"
      label={t("speech.enabled")}
      help={t("speech.enabledHelp")}
      checked={prefs.enabled}
      onChange={(enabled) => {
        change({ enabled });
      }}
    >
      <SettingRow
        label={t("speech.voice")}
        control={({ labelId }) => (
          <>
            <select
              id="speech-voice"
              className="select"
              value={chosen?.voiceURI ?? ""}
              aria-labelledby={labelId}
              onChange={(event) => {
                change({ voice: event.currentTarget.value });
              }}
            >
              {options.map((voice) => (
                <option key={voice.voiceURI} value={voice.voiceURI}>
                  {voice.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="secondary-button"
              aria-describedby={labelId}
              onClick={preview}
            >
              {t("settings.chimePreview")}
            </button>
          </>
        )}
      />
      <SwitchRow
        label={t("speech.onlyInBackground")}
        help={t("speech.onlyInBackgroundHelp")}
        checked={prefs.onlyInBackground}
        onChange={(onlyInBackground) => {
          change({ onlyInBackground });
        }}
      />
      <SwitchRow
        label={t("speech.sayName")}
        help={t("speech.sayNameHelp")}
        checked={prefs.sayName}
        onChange={(sayName) => {
          change({ sayName });
        }}
      />
    </SwitchRow>
  );
}
