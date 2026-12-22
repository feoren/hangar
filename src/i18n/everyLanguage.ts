// The few texts Hangar needs in every language at any time, whichever one it shows. They stay in
// the start bundle; each language file takes its own row, so no text exists twice. Keep it small:
// - notes.untitled: a note titled in another language still counts as untitled (NotesPanel.tsx).
// - snippets.default*: the first snippets come in the language of the first start (snippets.ts),
//   read while the settings load, before any language file has.
import type { Language } from "../i18n";

export const EVERY_LANGUAGE = {
  de: {
    "notes.untitled": "Notiz",
    "snippets.defaultReview": "Prüfe die Änderungen",
    "snippets.defaultTests": "Schreib Tests dafür",
    "snippets.defaultExplain": "Erklär diesen Code",
  },
  en: {
    "notes.untitled": "Note",
    "snippets.defaultReview": "Review the changes",
    "snippets.defaultTests": "Write tests for this",
    "snippets.defaultExplain": "Explain this code",
  },
  el: {
    "notes.untitled": "Σημείωση",
    "snippets.defaultReview": "Έλεγξε τις αλλαγές",
    "snippets.defaultTests": "Γράψε τεστ γι' αυτό",
    "snippets.defaultExplain": "Εξήγησε αυτόν τον κώδικα",
  },
  es: {
    "notes.untitled": "Nota",
    "snippets.defaultReview": "Revisa los cambios",
    "snippets.defaultTests": "Escribe pruebas para esto",
    "snippets.defaultExplain": "Explica este código",
  },
  fr: {
    "notes.untitled": "Note",
    "snippets.defaultReview": "Relis les modifications",
    "snippets.defaultTests": "Écris des tests pour ça",
    "snippets.defaultExplain": "Explique ce code",
  },
  it: {
    "notes.untitled": "Nota",
    "snippets.defaultReview": "Rivedi le modifiche",
    "snippets.defaultTests": "Scrivi i test per questo",
    "snippets.defaultExplain": "Spiega questo codice",
  },
  ja: {
    "notes.untitled": "メモ",
    "snippets.defaultReview": "変更をレビューして",
    "snippets.defaultTests": "これのテストを書いて",
    "snippets.defaultExplain": "このコードを説明して",
  },
  pl: {
    "notes.untitled": "Notatka",
    "snippets.defaultReview": "Przejrzyj zmiany",
    "snippets.defaultTests": "Napisz do tego testy",
    "snippets.defaultExplain": "Wyjaśnij ten kod",
  },
  pt: {
    "notes.untitled": "Nota",
    "snippets.defaultReview": "Revise as alterações",
    "snippets.defaultTests": "Escreva testes para isto",
    "snippets.defaultExplain": "Explique este código",
  },
  ru: {
    "notes.untitled": "Заметка",
    "snippets.defaultReview": "Проверь изменения",
    "snippets.defaultTests": "Напиши для этого тесты",
    "snippets.defaultExplain": "Объясни этот код",
  },
  tr: {
    "notes.untitled": "Not",
    "snippets.defaultReview": "Değişiklikleri incele",
    "snippets.defaultTests": "Bunun için test yaz",
    "snippets.defaultExplain": "Bu kodu açıkla",
  },
  zh: {
    "notes.untitled": "笔记",
    "snippets.defaultReview": "审查这些更改",
    "snippets.defaultTests": "为此编写测试",
    "snippets.defaultExplain": "解释这段代码",
  },
} as const satisfies Record<Language, Record<string, string>>;
