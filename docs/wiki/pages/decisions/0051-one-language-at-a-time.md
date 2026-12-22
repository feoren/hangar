---
title: "0051: One file per language, only the chosen one loaded"
type: decision
status: accepted
tags: [i18n, startup, bundle, windows]
sources: []
created: 2026-12-22
updated: 2026-12-22
---

# 0051: One file per language, only the chosen one loaded

Status: accepted (2026-12-22).

## Context

`src/i18n.ts` held all 12 dictionaries (3344 texts each, 2.79 MB of source). Every window parsed
all of them before its first frame, although it shows one.

## Options

- **A JSON file per language:** no type error for a missing key without an extra step.
- **A chunk per language plus English in the start bundle:** always a stand-in at hand, but every
  window that shows another language parses two.
- **A chunk per language, a stand-in loaded only on failure:** chosen.

## Decision

- `src/i18n/<language>.ts` holds the texts; `de.ts` is the source of `MessageKey`, the others are
  typed as `Dictionary`, so a missing or extra key stays a type error. The rest of the
  code imports `src/i18n.ts`, never a language file (lint rule `no-restricted-imports`); the one
  exception is `src/i18n/everyLanguage.ts`, used by `src/NotesPanel.tsx` and `src/snippets.ts`.
- **Start:** `main.tsx` reads the settings, then loads the chosen language and the window's own
  code side by side. The view renders only when both are there (`src/windowStart.ts`); until then
  the window shows its themed background, as before.
- **Change while running:** the main window loads the texts first and changes the setting then, so
  everything switches in one frame. Saving it reaches the other windows through the `storage`
  event (`src/useStoredSettings.ts`), and they do the same with the same code
  (`src/settingsUpdate.ts`). Other settings apply at once. Of several quick changes the last wins.
- **Failure at the start:** English, then any language that can be read. English is what Hangar
  already uses for a system language it does not offer (`detectLanguage`). The stored choice stays,
  so the next start tries it again. English is not bundled: the window's own code is a chunk from
  the same place, so a window that can start at all can load a stand-in.
- **Failure of a change:** the shown language stays, in the picker too.
- `src/i18n/everyLanguage.ts` holds the four texts needed in every language at any time: the
  title of an untitled note and the three first snippets, which are read before any language is
  loaded. The language files spread their row, so no text exists twice.
- Tests get all languages from `src/i18n/testSetup.ts`.

## Consequences

- A new text goes into 12 files instead of 12 places in one.
- Code must not translate while a module loads: there are no texts yet, and the key would stay.

## Evidence

`vite build`, 2026-12-22, Windows 11, minified (gzip):

| Start bundle | Before | After |
| --- | --- | --- |
| `index-*.js` | 3,004 kB (871 kB) | 409 kB (131 kB) |
| language file | | 185 kB (`zh`) to 300 kB (`el`), German 203 kB (61 kB) |
| together, German | 3,004 kB (871 kB) | 611 kB (193 kB) |

Time to the first text in the main window, production build with the mocked backend of
`tools/readme-shots` in headless Chromium, median of 12 starts: German 420 ms before, 371 ms
after; French 416 ms before, 369 ms after.

> [!question] Unverified
> The gain inside the installed app (WebView2, WKWebView, WebKitGTK) was not measured.
