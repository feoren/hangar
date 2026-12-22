// Vitest setup (vite.config.ts): tests render without main.tsx, so every language is there already.
// A test of the loading itself starts from an empty i18n.ts with `vi.resetModules()`.
import { addLanguage, LANGUAGES } from "../i18n";
import { DICTIONARIES } from "./allLanguages";

for (const language of LANGUAGES) addLanguage(language, DICTIONARIES[language]);
