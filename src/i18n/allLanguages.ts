// All dictionaries at once, for tests only: the app would load every language with it (the lint
// rule no-restricted-imports in eslint.config.js keeps it out).
import type { Dictionary, Language } from "../i18n";
import { de } from "./de";
import { el } from "./el";
import { en } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { it } from "./it";
import { ja } from "./ja";
import { pl } from "./pl";
import { pt } from "./pt";
import { ru } from "./ru";
import { tr } from "./tr";
import { zh } from "./zh";

export const DICTIONARIES: Record<Language, Dictionary> = {
  de,
  en,
  el,
  es,
  fr,
  it,
  ja,
  pl,
  pt,
  ru,
  tr,
  zh,
};
