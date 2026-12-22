// UI texts: the entry. The texts themselves live in one file per language (i18n/<language>.ts), and
// a window loads only the one it shows (loadStartLanguage before its first frame, createLanguageSwitch
// for a change while it runs). The German dictionary is the source; every other one is typed as
// `Dictionary`, so missing or extra keys are type errors.
// Placeholders: `{name}`, identical in all languages (checked by i18n.test.ts).
//
// Form of address: informal "you" per project rule wherever software in that language uses it
// (en, es, fr, el, it, pl, pt, ru, tr), otherwise a neutral imperative. Greek uses the second person
// singular ("Επίλεξε", "σου"), Russian uses "ты" ("Выбери", "твой"). Japanese and Chinese stay
// neutrally polite and avoid direct address where possible.
//
// Portuguese means Brazilian Portuguese (pt-BR): it has by far the most speakers, most developer
// tools (VS Code, GitHub) only offer pt-BR, and readers from Portugal understand it well.
// Wording is kept as neutral as possible.
//
// Texts with {count}: where a language needs one form for 2 to 4 and another from 5 up (pl, ru),
// the sentence works with any number ("…: {count}.").

import { createContext, useContext } from "react";

import type { de } from "./i18n/de";

export type Language =
  "de" | "en" | "el" | "es" | "fr" | "it" | "ja" | "pl" | "pt" | "ru" | "tr" | "zh";

/**
 * Order of the picker: German and English first (source and fallback language), then by
 * language code. Codes sort independently of the script; sorting by native names would have to
 * order Latin, Greek, Cyrillic and CJK scripts against each other and would look random.
 */
export const LANGUAGES: readonly Language[] = [
  "de",
  "en",
  "el",
  "es",
  "fr",
  "it",
  "ja",
  "pl",
  "pt",
  "ru",
  "tr",
  "zh",
];

export type MessageKey = keyof typeof de;
export type Dictionary = Readonly<Record<MessageKey, string>>;

/** One chunk per language, fetched when it is first needed. */
const LOADERS: Record<Language, () => Promise<Dictionary>> = {
  de: async () => (await import("./i18n/de")).de,
  en: async () => (await import("./i18n/en")).en,
  el: async () => (await import("./i18n/el")).el,
  es: async () => (await import("./i18n/es")).es,
  fr: async () => (await import("./i18n/fr")).fr,
  it: async () => (await import("./i18n/it")).it,
  ja: async () => (await import("./i18n/ja")).ja,
  pl: async () => (await import("./i18n/pl")).pl,
  pt: async () => (await import("./i18n/pt")).pt,
  ru: async () => (await import("./i18n/ru")).ru,
  tr: async () => (await import("./i18n/tr")).tr,
  zh: async () => (await import("./i18n/zh")).zh,
};

/**
 * Shown when a language's file cannot be read: English, which Hangar already uses for every
 * system language it does not offer (detectLanguage).
 */
const FALLBACK_LANGUAGE: Language = "en";

const loaded = new Map<Language, Dictionary>();

/** Makes a dictionary available without loading; tests use it for all languages at once. */
export function addLanguage(language: Language, dictionary: Dictionary): void {
  loaded.set(language, dictionary);
}

export function isLanguageLoaded(language: Language): boolean {
  return loaded.has(language);
}

/** Loads a language's texts once. `false` if that failed; the next call tries again. */
export async function loadLanguage(language: Language): Promise<boolean> {
  if (loaded.has(language)) return true;
  try {
    addLanguage(language, await LOADERS[language]());
    return true;
  } catch (error) {
    console.error(`Could not load the texts for "${language}"`, error);
    return false;
  }
}

/**
 * The texts for a window's first frame: the chosen language or, if its file cannot be read, the
 * first one that can, English first. Never rejects, so a window always starts.
 */
export async function loadStartLanguage(language: Language): Promise<void> {
  for (const candidate of [language, FALLBACK_LANGUAGE, ...LANGUAGES]) {
    if (await loadLanguage(candidate)) return;
  }
}

/**
 * - `ready`: the texts are there, show the language now
 * - `failed`: they could not be loaded, stay with the current language
 * - `superseded`: another language was chosen meanwhile, do nothing
 */
export type LanguageSwitchResult = "ready" | "failed" | "superseded";

/** Loads the texts for a language change. Of several quick changes only the last one counts. */
export function createLanguageSwitch(): (language: Language) => Promise<LanguageSwitchResult> {
  let latest = 0;
  return async (language) => {
    latest += 1;
    const request = latest;
    const ready = await loadLanguage(language);
    if (request !== latest) return "superseded";
    return ready ? "ready" : "failed";
  };
}

/**
 * The language whose texts are shown for `language`: itself once loaded, otherwise the stand-in
 * from loadStartLanguage.
 */
export function textLanguage(language: Language): Language {
  if (loaded.has(language)) return language;
  if (loaded.has(FALLBACK_LANGUAGE)) return FALLBACK_LANGUAGE;
  return LANGUAGES.find((candidate) => loaded.has(candidate)) ?? language;
}

/**
 * Native names of the languages, each in its own language and the same in every UI (so you can
 * find your own language). The picker in Settings works only through LANGUAGES and these names.
 */
export const LANGUAGE_NAMES: Record<Language, string> = {
  de: "Deutsch",
  en: "English",
  el: "Ελληνικά",
  es: "Español",
  fr: "Français",
  it: "Italiano",
  ja: "日本語",
  pl: "Polski",
  pt: "Português",
  ru: "Русский",
  tr: "Türkçe",
  zh: "简体中文",
};

export type Params = Readonly<Record<string, string | number>>;
export type Translate = (key: MessageKey, params?: Params) => string;

export function translate(language: Language, key: MessageKey, params?: Params): string {
  // The key itself appears only if no language could be loaded at all.
  const text = loaded.get(textLanguage(language))?.[key] ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Key of a catalog agent's short description (`agent.<id>.description`), or
 * `undefined` if there is none (custom profiles, new catalog entries without text).
 */
export function agentDescriptionKey(id: string): MessageKey | undefined {
  const key = `agent.${id}.description`;
  return isMessageKey(key) ? key : undefined;
}

/** Every dictionary has the same keys, so any loaded one can answer. */
function isMessageKey(value: string): value is MessageKey {
  const dictionary = loaded.values().next().value;
  return dictionary !== undefined && Object.hasOwn(dictionary, value);
}

export function createTranslator(language: Language): Translate {
  return (key, params) => translate(language, key, params);
}

/**
 * Language from a BCP 47 tag such as `de-AT`, `pt-BR` or `zh-Hant-TW`: only the primary
 * subtag before `-` or `_` matters. Chinese in any variant maps to Simplified Chinese because
 * there is no Traditional translation; unknown languages map to English.
 */
export function detectLanguage(tag: string | undefined): Language {
  const primary = tag?.trim().toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.find((language) => language === primary) ?? "en";
}

export function isLanguage(value: unknown): value is Language {
  return LANGUAGES.some((language) => language === value);
}

/** Placeholder names of a text, sorted (for the completeness check). */
export function placeholders(text: string): string[] {
  return Array.from(text.matchAll(/\{(\w+)\}/g), (m) => m[1] ?? "").sort();
}

// For code outside React (terminal messages, error texts). React uses the context.
let currentLanguage: Language = detectLanguage(
  typeof navigator === "undefined" ? undefined : navigator.language,
);

export function setCurrentLanguage(language: Language): void {
  currentLanguage = language;
}

/** The language set for code outside React; the marker's icon names follow it. */
export function getCurrentLanguage(): Language {
  return currentLanguage;
}

export function t(key: MessageKey, params?: Params): string {
  return translate(currentLanguage, key, params);
}

export const I18nContext = createContext<Translate>(createTranslator(currentLanguage));

export function useT(): Translate {
  return useContext(I18nContext);
}
